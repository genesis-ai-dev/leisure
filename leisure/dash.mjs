import { site } from "./web/site.mjs"
import { dashboardAuth as identity } from "./deployment.mjs"
import {
  buildAttachmentResponse, createTicketAttachment, extractMultipartUpload,
  r2AttachmentStore, readTicketAttachment,
} from "./attachments.mjs"
import { ensureClustersFresh } from "./clusters.mjs"
import {
  enrichTicket, filterAndPage, findPersonUsername, handleOrgAction,
  hasPotentialExpiredRollover, loadOrgState, parseLabels,
  resolvePerson, rolloverExpiredCycles, summarizeRow,
} from "./organize.mjs"
import {
  fetchLocalSummariesByUuids, getLocalTicket, localIndexRows, mergeIndexRows, searchLocalIndexRows,
} from "./tickets.mjs"

const assets = new Set(["/", "/app.mjs", "/views.mjs", "/markdown.mjs", "/site.mjs", "/style.css"])
const ticketRoute = /^\/AQU-[1-9]\d{0,9}$/i
const reads = new Set(["/list", "/brief"])
const writes = new Set(["/cycles", "/folders", "/tags", "/statuses", "/people", "/clusters", "/ticket", "/attachments"])
const headers = {
  // Keep the zone's automatic analytics script out of the dashboard.
  "Cache-Control": "private, no-store, no-transform",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; " +
    "img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
}
const SESSION_MAX_AGE = 1800
const KEEP_SIGNED_IN_MAX_AGE = 30 * 24 * 60 * 60
const KEEP_PREFIX = "keep."

const reply = (status, data = {}, extra = {}) =>
  Response.json(data, { status, headers: { ...headers, ...extra } })
const cookie = (token = "", keepSignedIn = false) => ({
  "Set-Cookie": "__Host-leisure=" + (token ? (keepSignedIn ? KEEP_PREFIX + token : token) : "") +
    "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" +
    (token ? (keepSignedIn ? KEEP_SIGNED_IN_MAX_AGE : SESSION_MAX_AGE) : 0),
})

function readSession(request) {
  const raw = /(?:^|;\s*)__Host-leisure=([^;]+)/.exec(request.headers.get("Cookie") ?? "")?.[1] ?? ""
  if (raw.startsWith(KEEP_PREFIX)) return { token: raw.slice(KEEP_PREFIX.length), keepSignedIn: true }
  return { token: raw, keepSignedIn: false }
}

async function input(request) {
  const parts = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.byteLength
    if (size > 131072) return null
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
  if (!validShape(token)) return { status: 401, email: "", username: "" }
  const me = await auth(env, "me", { headers: { Authorization: "Bearer " + token } })
  if (!me.ok) return { status: [401, 403].includes(me.status) ? 401 : 503, email: "", username: "" }
  const user = await me.json()
  return user?.id && typeof user.email === "string" && user.email.trim()
    ? {
      status: 200,
      email: user.email.trim(),
      username: typeof user.username === "string" ? user.username.trim() : "",
    }
    : { status: 503, email: "", username: "" }
}

async function login(request, env, { username, password, keepSignedIn = false }) {
  if (typeof username !== "string" || !username.trim() || username.length > 320 ||
      typeof password !== "string" || !password || password.length > 1024 ||
      typeof keepSignedIn !== "boolean") return reply(400)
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
  const { status } = await access(env, token)
  return status === 200
    ? reply(200, keepSignedIn ? { keepSignedIn: true } : {}, cookie(token, keepSignedIn))
    : reply(status)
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
  const [row, localRecord, org] = await Promise.all([
    db.prepare(
      "SELECT digest,(SELECT payload FROM tickets WHERE snapshot=digest AND number=?) AS payload " +
      "FROM current_snapshot WHERE singleton=1"
    ).bind(Number(id.slice(4))).first(),
    getLocalTicket(db, id),
    loadOrgState(db),
  ])
  if (!row) return reply(503)
  if (row.digest !== digest) return reply(409)
  const record = localRecord ?? (row.payload ? JSON.parse(row.payload) : null)
  if (!record) return reply(400)
  return reply(200, {
    ...enrichTicket(record, org),
    decisions: links[id] ?? [],
  })
}

async function list(db, {
  query = "", lane = "All tickets", hideDone = false, cycleId = "", folderId = "", clusterId = "", assignee = "",
  priority = "", sort = "newest", tags = [], tagMode = "all", offset = 0, limit = 50, digest,
  includeFirstTicket = true,
}, { keepSignedIn = false, token = "", email = "", username = "" } = {}, links = {}, ctx = null) {
  if (typeof query !== "string" || query.length > 512 || typeof lane !== "string" ||
      typeof hideDone !== "boolean" ||
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 500 ||
      (offset > 0 && !digest)) return reply(400)
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  if ((query.trim() && !terms.length) || terms.length > 40) return reply(400)
  // Read the manifest and matching numbers together. Only the selected page
  // needs title/assignee fields. Exact ticket IDs go directly to the primary key.
  const number = /^AQU-([1-9]\d{0,9})$/i.exec(query.trim())?.[1]
  const index = "SELECT number,uuid,status,archived,json_extract(payload,'$.assignee') AS assignee," +
    "json_extract(payload,'$.labels') AS labels," +
    "COALESCE(json_extract(payload,'$.priority.value'),json_extract(payload,'$.priority'),0) AS priority," +
    "json_extract(payload,'$.createdAt') AS createdAt," +
    "json_extract(payload,'$.updatedAt') AS updatedAt FROM tickets WHERE " + published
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
  const [[meta, hits], localHits, initialOrg] = await Promise.all([
    db.batch([db.prepare(current), lookup]),
    query.trim() ? searchLocalIndexRows(db, query) : localIndexRows(db),
    loadOrgState(db),
  ])
  const snapshot = meta.results[0]
  if (!snapshot) return reply(503)
  if (digest && digest !== snapshot.digest) return reply(409)

  // Only hit D1 for expired cycle rollover when an expired cycle actually has assigned tickets.
  const needsRollover = hasPotentialExpiredRollover(initialOrg)
  // Only build clusters synchronously on initial bootstrap; subsequent snapshot drift refreshes in background.
  const needsInitialClusters = !initialOrg.clusterMeta?.updatedAt
  if (!needsInitialClusters && typeof ctx?.waitUntil === "function" &&
      !String(initialOrg.clusterMeta.fingerprint ?? "").includes(`snap:${snapshot.digest}:`)) {
    ctx.waitUntil(ensureClustersFresh(db).catch(() => {}))
  }
  const [rolled, clustersUpdated] = await Promise.all([
    needsRollover ? rolloverExpiredCycles(db) : Promise.resolve({ moved: 0, rollovers: [] }),
    needsInitialClusters ? ensureClustersFresh(db) : Promise.resolve(false),
  ])

  const combined = mergeIndexRows(hits.results, localHits)
  const org = (rolled.moved || clustersUpdated) ? await loadOrgState(db) : initialOrg
  let page, items
  try {
    ({ items, ...page } = filterAndPage(combined, org, {
      lane, hideDone, cycleId, folderId, clusterId, assignee, priority, sort, tags, tagMode, offset, limit,
    }))
    delete page.numbers
  } catch (err) {
    return reply(err.status ?? 400, { error: err.message })
  }
  const linearNumbers = items.filter(i => i.source !== "leisure").map(i => i.number)
  const localUuids = items.filter(i => i.source === "leisure").map(i => i.uuid)
  const firstItem = includeFirstTicket !== false && offset === 0 ? items[0] ?? null : null
  const [linearRes, localByUuid, firstRaw] = await Promise.all([
    linearNumbers.length ? db.prepare(`
      SELECT 'AQU-'||number AS id, uuid, status, json_extract(payload,'$.title') AS title,
        json_extract(payload,'$.archivedAt') AS archivedAt,
        json_extract(payload,'$.createdAt') AS createdAt,
        json_extract(payload,'$.updatedAt') AS updatedAt,
        json_extract(payload,'$.assignee') AS assignee,
        json_extract(payload,'$.labels') AS labels
      FROM tickets WHERE snapshot=? AND ${published}
        AND number IN (SELECT value FROM json_each(?)) ORDER BY number DESC
    `).bind(snapshot.digest, JSON.stringify(linearNumbers)).all() : Promise.resolve(null),
    fetchLocalSummariesByUuids(db, localUuids),
    !firstItem ? Promise.resolve(null)
      : firstItem.source === "leisure"
        ? getLocalTicket(db, "AQU-" + firstItem.number)
        : db.prepare("SELECT payload FROM tickets WHERE snapshot=? AND number=?")
          .bind(snapshot.digest, firstItem.number).first(),
  ])
  const firstRecord = !firstItem ? null
    : firstItem.source === "leisure"
      ? firstRaw
      : (firstRaw?.payload ? JSON.parse(firstRaw.payload) : null)
  const linearByNumber = new Map()
  if (linearRes) {
    if (linearRes.results.length !== linearNumbers.length) return reply(409)
    for (const row of linearRes.results) {
      linearByNumber.set(Number(row.id.slice(4)), { ...row, labels: parseLabels(row.labels) })
    }
  }
  const rows = items.map(item => {
    const raw = item.source === "leisure"
      ? localByUuid.get(item.uuid)
      : linearByNumber.get(item.number)
    return raw ? summarizeRow(raw, org) : null
  }).filter(Boolean)
  const firstTicket = firstRecord ? {
    ...enrichTicket(firstRecord, org),
    decisions: links[firstRecord.id] ?? [],
  } : null
  const currentUser = (email || username)
    ? ((resolvePerson(org, email) ?? resolvePerson(org, username))?.username || username || email)
    : ""
  return reply(200, {
    ...page, rows, snapshot, account: true, editable: true,
    ...(currentUser ? { currentUser } : {}),
    ...(firstTicket ? { firstTicket } : {}),
    ...(keepSignedIn ? { keepSignedIn: true } : {}),
    ...(rolled.moved ? { rollovers: rolled.rollovers } : {}),
  }, keepSignedIn && token ? cookie(token, true) : {})
}

export async function dashboard(request, env, links = {}, ctx = null) {
  const { origin, pathname, search } = new URL(request.url)
  if (origin !== site || search) return reply(404)
  try {
    if ((assets.has(pathname) || ticketRoute.test(pathname)) && ["GET", "HEAD"].includes(request.method)) {
      const assetPath = assets.has(pathname) ? pathname : "/"
      const asset = await env.ASSETS.fetch(new Request(site + assetPath, { method: request.method }))
      if (asset.status !== 200) return reply(404)
      const type = assetPath.endsWith(".mjs") ? "text/javascript" :
        assetPath === "/" ? "text/html" : "text/css"
      return new Response(asset.body, { headers: { ...headers, "Content-Type": type + "; charset=utf-8" } })
    }
    const attachmentMatch =
      /^\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/download)?$/i.exec(pathname)
    if (attachmentMatch) {
      if (request.method !== "GET") return reply(405)
      if (!["same-origin", "none"].includes(request.headers.get("Sec-Fetch-Site") ?? "same-origin") ||
          request.headers.has("Authorization")) return reply(403)
      const { token } = readSession(request)
      const { status } = await access(env, token)
      if (status !== 200) return reply(status)
      try {
        const loaded = await readTicketAttachment(env.DB, attachmentMatch[1], {
          store: r2AttachmentStore(env.FILES),
        })
        return buildAttachmentResponse(loaded, { download: Boolean(attachmentMatch[2]) })
      } catch (err) {
        if (err?.status) return reply(err.status, { error: err.message })
        throw err
      }
    }
    if (pathname === "/attachments/upload") {
      if (request.method !== "POST") return reply(405)
      const contentType = request.headers.get("Content-Type") ?? ""
      if (request.headers.get("Origin") !== site ||
          !contentType.toLowerCase().startsWith("multipart/form-data") ||
          request.headers.has("Authorization") ||
          (request.headers.get("Sec-Fetch-Site") ?? "same-origin") !== "same-origin") return reply(403)
      const { token } = readSession(request)
      const { status, email, username } = await access(env, token)
      if (status !== 200) return reply(status)
      try {
        const store = r2AttachmentStore(env.FILES)
        const upload = await extractMultipartUpload(request)
        if (!upload.ticketId) return reply(400, { error: "Ticket ID is required" })
        let uploadedBy = username || email || ""
        if (username || email) {
          const matched = await findPersonUsername(env.DB, email, username)
          uploadedBy = matched || username || email
        }
        const saved = await createTicketAttachment(env.DB, {
          ticketRef: upload.ticketId,
          filename: upload.filename,
          contentType: upload.contentType,
          bytes: upload.bytes,
          uploadedBy,
          store,
        })
        return reply(201, saved)
      } catch (err) {
        if (err?.status) return reply(err.status, { error: err.message })
        throw err
      }
    }
    if (!reads.has(pathname) && !writes.has(pathname) &&
        !["/login", "/logout"].includes(pathname)) return reply(404)
    if (request.method !== "POST") return reply(405)
    if (request.headers.get("Origin") !== site ||
        request.headers.get("Content-Type") !== "application/json" ||
        request.headers.has("Authorization") ||
        (request.headers.get("Sec-Fetch-Site") ?? "same-origin") !== "same-origin") return reply(403)
    const { token, keepSignedIn } = readSession(request)
    if (pathname === "/logout") return await logout(env, token)
    const data = await input(request)
    if (!data) return reply(400)
    if (pathname === "/login") return await login(request, env, data)
    const { status, email, username } = await access(env, token)
    if (status !== 200) return reply(status)
    if (writes.has(pathname)) {
      try {
        let payload = data
        if (pathname === "/ticket" && data.action === "comment" && !data.author && (username || email)) {
          const matched = await findPersonUsername(env.DB, email, username)
          payload = { ...data, author: matched || username || email }
        }
        const scheduleClusterSync = task => {
          if (typeof ctx?.waitUntil === "function") {
            ctx.waitUntil(Promise.resolve().then(task).catch(() => {}))
          }
        }
        return reply(200, await handleOrgAction(env.DB, pathname, payload, {
          store: r2AttachmentStore(env.FILES),
          scheduleClusterSync,
        }))
      } catch (err) {
        if (err?.status) return reply(err.status, { error: err.message })
        throw err
      }
    }
    return pathname === "/list"
      ? await list(env.DB, data, { keepSignedIn, token, email, username }, links, ctx)
      : await brief(env.DB, data, links)
  } catch (err) {
    console.error(JSON.stringify({
      event: "leisure-unavailable", path: pathname, error: err?.message,
    }))
    return reply(503)
  }
}
