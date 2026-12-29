import { auth } from "./deployment.mjs"
import { decisionsBase } from "./web/site.mjs"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { createServer } from "node:http"
import { once } from "node:events"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { comparison, read } from "./client.mjs"
import { localAttachmentStore } from "./attachment-store.mjs"
import {
  attachmentResponseHeaders, createTicketAttachment, extractMultipartUpload,
  MAX_ATTACHMENT_BYTES, readTicketAttachment,
} from "./attachments.mjs"
import { ensureClustersFresh, needsClusterRefresh, recomputeClusters } from "./clusters.mjs"
import {
  download, home, indexRows, install, matches, memoryReplica, openLedger, origin,
} from "./local.mjs"
import {
  enrichTicket, filterAndPage, handleOrgAction, loadOrgState,
  planExpiredRollover, rolloverExpiredCycles, summarizeRow,
} from "./organize.mjs"
import {
  fetchLocalSummariesByUuids, getLocalTicket, localIndexRows, mergeIndexRows, searchLocalIndexRows,
} from "./tickets.mjs"

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/site.mjs", ["site.mjs", "text/javascript"]],
  ["/app.mjs", ["app.mjs", "text/javascript"]],
  ["/views.mjs", ["views.mjs", "text/javascript"]],
  ["/markdown.mjs", ["markdown.mjs", "text/javascript"]],
])

export function decisions() {
  const index = new Map()
  const dir = process.env.LEISURE_DECISIONS_DIR ||
    fileURLToPath(new URL("../docs/decisions", import.meta.url))
  if (!process.env.LEISURE_DECISIONS_DIR && !existsSync(dir)) return index
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (!file.isFile() || !/^\d{4}-[a-z0-9-]+\.md$/.test(file.name)) continue
    const adr = readFileSync(join(dir, file.name), "utf8")
    const title = adr.split("\n", 1)[0].replace(/^#\s*/, "")
    const url = decisionsBase + file.name
    for (const id of new Set(adr.match(/\bAQU-\d+\b/g))) {
      if (!index.has(id)) index.set(id, [])
      index.get(id).push({ title, url })
    }
  }
  return index
}

async function browse(db, {
  query = "", lane = "All tickets", hideDone = false, cycleId = "", folderId = "", clusterId = "", assignee = "",
  priority = "", sort = "newest", tags = [], tagMode = "all", offset = 0, limit = 50,
}) {
  if (typeof query !== "string" || query.length > 512 || typeof lane !== "string" ||
      typeof hideDone !== "boolean" ||
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Invalid search")
  const linearFound = query.trim() ? matches(db, query) : indexRows(db)
  const localFound = query.trim() ? await searchLocalIndexRows(db, query) : await localIndexRows(db)
  const found = mergeIndexRows(linearFound, localFound)
  const org = await loadOrgState(db)
  const { items, ...page } = filterAndPage(found, org, {
    lane, hideDone, cycleId, folderId, clusterId, assignee, priority, sort, tags, tagMode, offset, limit,
  })
  delete page.numbers
  const localUuids = items.filter(i => i.source === "leisure").map(i => i.uuid)
  const localByUuid = await fetchLocalSummariesByUuids(db, localUuids)
  const rows = items.map(item => {
    const raw = item.source === "leisure"
      ? localByUuid.get(item.uuid)
      : read(db, "brief", String(item.number)).result
    return raw ? summarizeRow(raw, org) : null
  }).filter(Boolean)
  return { ...page, rows }
}

// A single browser launch is either the owner's offline device or an
// account session. Account mode never opens the device database or token.
function accountSession(request) {
  let session, generation = 0
  async function revoke(token) {
    if (!token) return
    try {
      await request(auth + "logout", {
        method: "POST", headers: { Authorization: "Bearer " + token },
        redirect: "error", signal: AbortSignal.timeout(5000),
      })
    } catch { /* Local sign-out still clears the session when offline. */ }
  }
  function clear() {
    generation++
    const previous = session
    session = undefined
    previous?.db.close()
    return revoke(previous?.token)
  }
  async function login({ username, password, keepSignedIn = false }) {
    if (session || !username || !password ||
        typeof username !== "string" || typeof password !== "string" ||
        typeof keepSignedIn !== "boolean") return false
    const attempt = ++generation
    let token, db
    try {
      const response = await request(auth + "token", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, migration_handshake: true }),
        redirect: "error", signal: AbortSignal.timeout(20000),
      })
      if (!response.ok) return false
      const { access_token } = await response.json()
      if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(access_token)) return false
      token = access_token
      const data = await download(token, request)
      if (attempt !== generation) throw new Error("Cancelled")
      db = memoryReplica()
      install(db, data)
      await recomputeClusters(db, { force: true })
      db.exec("PRAGMA query_only=ON")
      session = { db, token, keepSignedIn }
      return true
    } catch {
      db?.close()
      await revoke(token)
      return false
    }
  }
  async function authorize(refresh) {
    const current = session
    if (!current) return
    try {
      const response = await request(origin + "/v1/snapshot", {
        headers: { Authorization: "Bearer " + current.token },
        redirect: "error", signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw new Error("Denied")
      const { digest } = await response.json()
      if (current !== session) return
      const changed = digest !== read(current.db, "status").snapshot.digest
      if (changed && refresh) {
        const data = await download(current.token, request)
        if (current !== session) return
        const next = memoryReplica()
        try {
          install(next, data)
          await recomputeClusters(next, { force: true })
          next.exec("PRAGMA query_only=ON")
        } catch (err) {
          next.close()
          throw err
        }
        current.db.close()
        current.db = next
      }
      return { db: current.db, changed: changed && !refresh }
    } catch {
      if (current === session) await clear()
    }
  }
  const isPersistent = () => Boolean(session?.keepSignedIn)
  return { login, authorize, clear, isPersistent }
}

async function input(req) {
  let bytes = 0, body = ""
  req.setEncoding("utf8")
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > 131072) throw new Error("Request too large")
    body += chunk
  }
  return JSON.parse(body)
}

async function rawBody(req, maxBytes) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > maxBytes) {
      const err = new Error("Upload payload too large")
      err.status = 413
      throw err
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function maybeRolloverExpired(dir, db) {
  const plan = await planExpiredRollover(db)
  if (!plan.moves.length) return { moved: 0, rollovers: [] }
  const writer = openLedger(dir, true)
  try {
    writer.exec("BEGIN IMMEDIATE")
    const result = await rolloverExpiredCycles(writer)
    writer.exec("COMMIT")
    return result
  } catch (err) {
    if (writer.isTransaction) writer.exec("ROLLBACK")
    throw err
  } finally {
    writer.close()
  }
}

async function maybeRefreshClusters(dir, db) {
  if (!(await needsClusterRefresh(db))) return
  const writer = openLedger(dir, true)
  try {
    writer.exec("BEGIN IMMEDIATE")
    await ensureClustersFresh(writer)
    writer.exec("COMMIT")
  } catch (err) {
    if (writer.isTransaction) writer.exec("ROLLBACK")
    throw err
  } finally {
    writer.close()
  }
}

export async function explorer({ dir = home, account = false, request = fetch } = {}) {
  if (!account) {
    openLedger(dir).close()
    const initDb = openLedger(dir, true)
    try {
      initDb.exec("BEGIN IMMEDIATE")
      await rolloverExpiredCycles(initDb)
      await ensureClustersFresh(initDb)
      initDb.exec("COMMIT")
    } catch (err) {
      if (initDb.isTransaction) initDb.exec("ROLLBACK")
      throw err
    } finally {
      initDb.close()
    }
  }
  const session = account ? accountSession(request) : null
  const store = account ? null : localAttachmentStore(dir)
  const key = randomBytes(32).toString("hex")
  const adrs = decisions()
  let host, timer
  function expire() {
    clearTimeout(timer)
    if (session?.isPersistent()) return
    timer = setTimeout(() => server.close(), 30 * 60000)
    timer.unref()
  }
  const server = createServer(async (req, res) => {
    const reply = (status, data = {}) => {
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(JSON.stringify(data))
    }
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; " +
      "style-src 'self'; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    try {
      if (req.headers.host !== host || (req.headers.origin &&
          req.headers.origin !== "http://" + host)) return reply(403)
      const asset = assets.get(req.url)
      if (req.method === "GET" && asset) {
        const body = readFileSync(new URL("./web/" + asset[0], import.meta.url))
        res.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" })
        return res.end(body)
      }
      const attachmentMatch =
        /^\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/download)?$/i.exec(req.url ?? "")
      if (req.method === "GET" && attachmentMatch) {
        if (req.headers.authorization !== "Bearer " + key ||
            !["same-origin", "none", undefined].includes(req.headers["sec-fetch-site"])) {
          return reply(403)
        }
        expire()
        const granted = await session?.authorize(false)
        if (session && !granted) return reply(401, { account: true })
        const db = session ? granted.db : openLedger(dir)
        try {
          const loaded = await readTicketAttachment(db, attachmentMatch[1], { store })
          res.writeHead(200, attachmentResponseHeaders(loaded, { download: Boolean(attachmentMatch[2]) }))
          return res.end(Buffer.from(loaded.body))
        } catch (err) {
          return reply(err?.status ?? 404, { error: err?.message || "Attachment not found" })
        } finally {
          if (!session) db.close()
        }
      }
      if (req.method === "POST" && req.url === "/attachments/upload") {
        const contentType = String(req.headers["content-type"] ?? "")
        if (req.headers.authorization !== "Bearer " + key ||
            !contentType.toLowerCase().startsWith("multipart/form-data") ||
            !["same-origin", "none", undefined].includes(req.headers["sec-fetch-site"])) {
          return reply(403)
        }
        expire()
        if (session) return reply(403, { error: "Read-only account session" })
        const buf = await rawBody(req, MAX_ATTACHMENT_BYTES + 65536)
        const upload = await extractMultipartUpload(
          new Response(buf, { headers: { "content-type": contentType } }),
        )
        if (!upload.ticketId) return reply(400, { error: "Ticket ID is required" })
        const db = openLedger(dir, true)
        try {
          db.exec("BEGIN IMMEDIATE")
          const saved = await createTicketAttachment(db, {
            ticketRef: upload.ticketId,
            filename: upload.filename,
            contentType: upload.contentType,
            bytes: upload.bytes,
            store,
          })
          db.exec("COMMIT")
          return reply(201, saved)
        } catch (err) {
          if (db.isTransaction) db.exec("ROLLBACK")
          return reply(err?.status ?? 400, { error: err?.message })
        } finally {
          db.close()
        }
      }
      if (req.method !== "POST" || req.headers.authorization !== "Bearer " + key ||
          req.headers["content-type"] !== "application/json" ||
          !["same-origin", "none", undefined].includes(req.headers["sec-fetch-site"])) {
        return reply(403)
      }
      const data = await input(req)
      expire()
      if (session && req.url === "/login") {
        const ok = await session.login(data)
        expire()
        return reply(ok ? 200 : 401, ok && session.isPersistent() ? { keepSignedIn: true } : {})
      }
      if (session && req.url === "/logout") {
        await session.clear()
        expire()
        return reply(200)
      }
      const orgRoutes = [
        "/cycles", "/folders", "/tags", "/statuses", "/people", "/clusters", "/ticket", "/attachments",
      ]
      if (!["/list", "/brief", ...orgRoutes].includes(req.url)) return reply(404)
      if (orgRoutes.includes(req.url)) {
        if (session) return reply(403, { error: "Read-only account session" })
        const db = openLedger(dir, true)
        try {
          db.exec("BEGIN IMMEDIATE")
          const result = await handleOrgAction(db, req.url, data, { store })
          db.exec("COMMIT")
          return reply(200, result)
        } catch (err) {
          if (db.isTransaction) db.exec("ROLLBACK")
          return reply(err.status ?? 400, { error: err.message })
        } finally {
          db.close()
        }
      }
      const granted = await session?.authorize(data.refresh === true)
      if (session && !granted) return reply(401, { account: true })
      const db = session ? granted.db : openLedger(dir)
      try {
        const rolled = session ? { moved: 0, rollovers: [] } : await maybeRolloverExpired(dir, db)
        if (!session) await maybeRefreshClusters(dir, db)
        db.exec("BEGIN")
        const { snapshot } = read(db, "status")
        if (data.digest && data.digest !== snapshot.digest) return reply(409)
        if (req.url === "/brief") {
          let record = await getLocalTicket(db, data.id)
          if (!record) {
            try {
              record = read(db, "brief", data.id).result
            } catch { /* missing */ }
          }
          if (!record) return reply(400, { error: "No such ticket" })
          const org = await loadOrgState(db)
          return reply(200, {
            ...enrichTicket(record, org),
            decisions: adrs.get(record.id) ?? [],
          })
        }
        let check
        if (!session) {
          try {
            const { checked, stale, flags } = comparison(snapshot, dir)
            check = { checked, stale, flags: flags.length }
          } catch { /* A reader without a monitor has only a capture time. */ }
        }
        return reply(200, {
          ...await browse(db, data), snapshot, check, account,
          editable: !session, changed: granted?.changed,
          ...(session?.isPersistent() ? { keepSignedIn: true } : {}),
          ...(rolled.moved ? { rollovers: rolled.rollovers } : {}),
        })
      } finally {
        if (db.isTransaction) db.exec("ROLLBACK")
        if (!session) db.close()
      }
    } catch (err) {
      reply(err?.status ?? 400, { error: err?.message })
    }
  })
  server.on("close", () => {
    clearTimeout(timer)
    void session?.clear()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  host = "127.0.0.1:" + server.address().port
  expire()
  return { server, url: "http://" + host + "/#" + key }
}
