import { site } from "./web/site.mjs"
import { dashboardAuth as identity } from "./deployment.mjs"
import {
  enrichTicket, filterAndPage, handleOrgAction, loadOrgState, parseLabels,
  rolloverExpiredCycles, summarizeRow,
} from "./organize.mjs"

const assets = new Set(["/", "/app.mjs", "/views.mjs", "/markdown.mjs", "/site.mjs", "/style.css"])
const reads = new Set(["/list", "/brief"])
const writes = new Set(["/cycles", "/folders", "/tags", "/ticket"])
const headers = {
  // Keep the zone's automatic analytics script out of the dashboard.
  "Cache-Control": "private, no-store, no-transform",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
}
const reply = (status, data = {}, extra = {}) =>
  Response.json(data, { status, headers: { ...headers, ...extra } })
const cookie = (token = "") => ({
  "Set-Cookie": "__Host-leisure=" + token + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" +
    (token ? 1800 : 0),
})

async function input(request) {
  const parts = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.byteLength
    if (size > 8192) return null
    parts.push(part)
  }
  try {
    const data = await new Response(new Blob(parts)).json()
    return data && typeof data === "object" && !Array.isArray(data) ? data : null
  } catch {
    return null
  }
}

// The dev identity service owns the allowlist, admin exception, token
// verification and revocation. No API keys, device grants or local bypasses.
async function auth(env, path, init) {
  return env.DEV_IDENTITY.fetch(identity + path, {
    redirect: "manual", signal: AbortSignal.timeout(20000), ...init,
  })
}

function validShape(token) {
  return typeof token === "string" && token.length < 3800 &&
    /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
}

async function access(env, token) {
  if (!validShape(token)) return 401
  const me = await auth(env, "me", { headers: { Authorization: "Bearer " + token } })
  if (!me.ok) return [401, 403].includes(me.status) ? 401 : 503
  const user = await me.json()
  return user?.id && typeof user.email === "string" && user.email.trim() ? 200 : 503
}

async function login(request, env, { username, password }) {
  if (typeof username !== "string" || !username.trim() || username.length > 320 ||
      typeof password !== "string" || !password || password.length > 1024) return reply(400)
  const forwarded = new Headers({ "Content-Type": "application/json" })
  const ip = request.headers.get("CF-Connecting-IP")
  if (ip) forwarded.set("CF-Connecting-IP", ip)
  const result = await auth(env, "token", {
    method: "POST", headers: forwarded,
    body: JSON.stringify({ username, password, migration_handshake: true }),
  })
  if (result.status === 429) return reply(429)
  if (!result.ok) return reply(result.status >= 500 ? 503 : 401)
  const { access_token: token } = await result.json()
  const status = await access(env, token)
  return status === 200 ? reply(200, {}, cookie(token)) : reply(status)
}

async function logout(env, token) {
  try {
    if (validShape(token)) {
      const response = await auth(env, "logout", {
        method: "POST", headers: { Authorization: "Bearer " + token },
      })
      if (!response.ok && response.status !== 401) return reply(503, {}, cookie())
    }
    return reply(200, {}, cookie())
  } catch {
    return reply(503, {}, cookie())
  }
}

const current = "SELECT digest,captured,total FROM current_snapshot WHERE singleton=1"
const published = "snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)"

async function brief(db, { id, digest }, links) {
  if (typeof id !== "string" || !/^AQU-[1-9]\d{0,9}$/.test(id)) return reply(400)
  const row = await db.prepare(
    "SELECT digest,(SELECT payload FROM tickets WHERE snapshot=digest AND number=?) AS payload " +
    "FROM current_snapshot WHERE singleton=1"
  ).bind(Number(id.slice(4))).first()
  if (!row) return reply(503)
  if (row.digest !== digest) return reply(409)
  if (!row.payload) return reply(400)
  await rolloverExpiredCycles(db)
  const org = await loadOrgState(db)
  return reply(200, {
    ...enrichTicket(JSON.parse(row.payload), org),
    decisions: links[id] ?? [],
  })
}

async function list(db, {
  query = "", lane = "All tickets", cycleId = "", folderId = "",
  tags = [], tagMode = "all", offset = 0, digest,
}) {
  if (typeof query !== "string" || query.length > 512 || typeof lane !== "string" ||
      !Number.isSafeInteger(offset) || offset < 0 || (offset > 0 && !digest)) return reply(400)
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  if ((query.trim() && !terms.length) || terms.length > 40) return reply(400)
  // Read the manifest and matching numbers together. Only the selected page
  // needs title/assignee fields. Exact ticket IDs go directly to the primary key.
  const number = /^AQU-([1-9]\d{0,9})$/i.exec(query.trim())?.[1]
  const index = "SELECT number,uuid,status,archived,json_extract(payload,'$.labels') AS labels " +
    "FROM tickets WHERE " + published
  let lookup
  if (number) {
    lookup = db.prepare(index + " AND number=?").bind(Number(number))
  } else if (terms.length) {
    // Try the most selective terms first and stop at the first miss.
    const unique = [...new Set(terms)].sort((a, b) => b.length - a.length)
    lookup = db.prepare(index + `
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?) AS term
        WHERE instr(lower(json_extract(payload, '$.id', '$.title', '$.description',
          '$.comments', '$.labels', '$.documents', '$.project', '$.assignee')),term.value)=0
      ) ORDER BY number DESC`).bind(JSON.stringify(unique))
  } else {
    lookup = db.prepare(index + " ORDER BY number DESC")
  }
  const [meta, hits] = await db.batch([db.prepare(current), lookup])
  const snapshot = meta.results[0]
  if (!snapshot) return reply(503)
  if (digest && digest !== snapshot.digest) return reply(409)
  const rolled = await rolloverExpiredCycles(db)
  const org = await loadOrgState(db)
  let page, numbers
  try {
    ({ numbers, ...page } = filterAndPage(hits.results, org, {
      lane, cycleId, folderId, tags, tagMode, offset,
    }))
  } catch (err) {
    return reply(err.status ?? 400, { error: err.message })
  }
  let rows = []
  if (numbers.length) {
    const result = await db.prepare(`
      SELECT 'AQU-'||number AS id, uuid, status, json_extract(payload,'$.title') AS title,
        json_extract(payload,'$.archivedAt') AS archivedAt,
        json_extract(payload,'$.updatedAt') AS updatedAt,
        json_extract(payload,'$.assignee') AS assignee,
        json_extract(payload,'$.labels') AS labels
      FROM tickets WHERE snapshot=? AND ${published}
        AND number IN (SELECT value FROM json_each(?)) ORDER BY number DESC
    `).bind(snapshot.digest, JSON.stringify(numbers)).all()
    if (result.results.length !== numbers.length) return reply(409)
    rows = result.results.map(row =>
      summarizeRow({ ...row, labels: parseLabels(row.labels) }, org))
  }
  return reply(200, {
    ...page, rows, snapshot, account: true, editable: true,
    ...(rolled.moved ? { rollovers: rolled.rollovers } : {}),
  })
}

export async function dashboard(request, env, links = {}) {
  const { origin, pathname, search } = new URL(request.url)
  if (origin !== site || search) return reply(404)
  try {
    if (assets.has(pathname) && ["GET", "HEAD"].includes(request.method)) {
      const asset = await env.ASSETS.fetch(new Request(site + pathname, { method: request.method }))
      if (asset.status !== 200) return reply(404)
      const type = pathname.endsWith(".mjs") ? "text/javascript" :
        pathname === "/" ? "text/html" : "text/css"
      return new Response(asset.body, { headers: { ...headers, "Content-Type": type + "; charset=utf-8" } })
    }
    if (!reads.has(pathname) && !writes.has(pathname) &&
        !["/login", "/logout"].includes(pathname)) return reply(404)
    if (request.method !== "POST") return reply(405)
    if (request.headers.get("Origin") !== site ||
        request.headers.get("Content-Type") !== "application/json" ||
        request.headers.has("Authorization") ||
        (request.headers.get("Sec-Fetch-Site") ?? "same-origin") !== "same-origin") return reply(403)
    const token = /(?:^|;\s*)__Host-leisure=([^;]+)/.exec(request.headers.get("Cookie") ?? "")?.[1]
    if (pathname === "/logout") return await logout(env, token)
    const data = await input(request)
    if (!data) return reply(400)
    if (pathname === "/login") return await login(request, env, data)
    const status = await access(env, token)
    if (status !== 200) return reply(status)
    if (writes.has(pathname)) {
      try {
        return reply(200, await handleOrgAction(env.DB, pathname, data))
      } catch (err) {
        if (err?.status) return reply(err.status, { error: err.message })
        throw err
      }
    }
    return pathname === "/list" ? await list(env.DB, data) : await brief(env.DB, data, links)
  } catch (err) {
    console.error(JSON.stringify({
      event: "leisure-unavailable", path: pathname, error: err?.message,
    }))
    return reply(503)
  }
}
