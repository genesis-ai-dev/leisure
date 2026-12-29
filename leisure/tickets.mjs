// Native Leisure ticket CRUD and query helpers (AQU-### naming).
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { lanes, normalizeStatusName } from "./page.mjs"
import { syncClusters } from "./clusters.mjs"

export const STATUSES = lanes
export const PRIORITY_NAMES = ["None", "Urgent", "High", "Medium", "Low"]
const MAX_TITLE = 200
const MAX_DESCRIPTION = 32000
// Room for a full drain-todo patch (up to 20,000 characters) and its summary in one comment.
const MAX_COMMENT = 32000
const MAX_FIELD = 100
const MAX_URL = 2048
const MAX_ATTACHMENTS = 50
// A write retries when another writer changed the ticket between its read and its write.
const WRITE_ATTEMPTS = 4
const CLAIM_ATTEMPTS = 5
// eslint-disable-next-line no-control-regex -- Strip control chars from single-line fields.
const LINE_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/gu
// eslint-disable-next-line no-control-regex -- Strip control chars while preserving tabs/newlines in Markdown.
const BLOCK_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu

function ticketError(message, status = 400) {
  const err = new Error(message)
  err.status = status
  return err
}

function adapter(db) {
  if (typeof db.batch === "function") {
    return {
      all: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        const res = await (args.length ? stmt.bind(...args) : stmt).all()
        return res.results ?? []
      },
      first: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        return (await (args.length ? stmt.bind(...args) : stmt).first()) ?? null
      },
      run: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        return await (args.length ? stmt.bind(...args) : stmt).run()
      },
    }
  }
  return {
    all: async (sql, ...args) => db.prepare(sql).all(...args),
    first: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    run: async (sql, ...args) => db.prepare(sql).run(...args),
  }
}

async function safeAll(io, sql, ...args) {
  try {
    return await io.all(sql, ...args)
  } catch (err) {
    if (/no such table/i.test(err?.message ?? "")) return []
    throw err
  }
}

async function safeFirst(io, sql, ...args) {
  try {
    return await io.first(sql, ...args)
  } catch (err) {
    if (/no such table/i.test(err?.message ?? "")) return null
    throw err
  }
}

function cleanLine(value, max, label, required = false) {
  if (value == null) {
    if (required) throw ticketError(`${label} is required`)
    return null
  }
  if (typeof value !== "string") throw ticketError(`Invalid ${label.toLowerCase()}`)
  const text = value.replace(LINE_CONTROL_RE, " ").trim()
  if (required && !text) throw ticketError(`${label} is required`)
  if (!text) return null
  if (text.length > max) throw ticketError(`${label} must be at most ${max} characters`)
  return text
}

function cleanMarkdown(value, max, label, required = false) {
  if (value == null) {
    if (required) throw ticketError(`${label} is required`)
    return ""
  }
  if (typeof value !== "string") throw ticketError(`Invalid ${label.toLowerCase()}`)
  const text = value.replace(/\r\n?/g, "\n").replace(BLOCK_CONTROL_RE, "").trimEnd()
  if (required && !text.trim()) throw ticketError(`${label} is required`)
  if (text.length > max) throw ticketError(`${label} must be at most ${max} characters`)
  return text
}

export function cleanStatus(value, fallback = "Todo", allowed = STATUSES) {
  if (value == null || value === "") return fallback
  if (typeof value !== "string") throw ticketError("Invalid status")
  const trimmed = value.trim()
  const list = Array.isArray(allowed) && allowed.length ? allowed : STATUSES
  const exact = list.find(s => s.toLowerCase() === trimmed.toLowerCase())
    ?? (trimmed.toLowerCase() === "canceled"
      ? list.find(s => s.toLowerCase() === "cancelled")
      : undefined)
  if (!exact) {
    throw ticketError(`Status must be one of: ${list.join(", ")}`)
  }
  return exact
}

async function activeStatusNames(io) {
  const rows = await safeAll(io,
    "SELECT name FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC")
  return rows.length ? rows.map(r => r.name) : STATUSES
}

async function resolveCanonicalAssignee(io, value) {
  const cleaned = cleanLine(value, MAX_FIELD, "Assignee", false)
  if (!cleaned) return null
  const stripped = cleaned.startsWith("@") && cleaned.length > 1 ? cleaned.slice(1).trim() : cleaned
  const match = await safeFirst(io,
    `SELECT username FROM people
     WHERE username=? COLLATE NOCASE OR (email <> '' AND email=? COLLATE NOCASE)
     LIMIT 1`,
    stripped, cleaned,
  )
  return match?.username ?? cleaned
}

export function cleanPriority(value, fallback = 0) {
  if (value == null || value === "") {
    return { value: fallback, name: PRIORITY_NAMES[fallback] }
  }
  if (typeof value === "object" && value !== null && "value" in value) {
    return cleanPriority(value.value, fallback)
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return { value: fallback, name: PRIORITY_NAMES[fallback] }
    const byName = PRIORITY_NAMES.findIndex(n => n.toLowerCase() === trimmed.toLowerCase())
    if (byName >= 0) return { value: byName, name: PRIORITY_NAMES[byName] }
    const num = Number(trimmed)
    if (Number.isInteger(num) && num >= 0 && num < PRIORITY_NAMES.length) {
      return { value: num, name: PRIORITY_NAMES[num] }
    }
    throw ticketError("Priority must be 0–4 (None, Urgent, High, Medium, Low)")
  }
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < PRIORITY_NAMES.length) {
    return { value, name: PRIORITY_NAMES[value] }
  }
  throw ticketError("Priority must be 0–4 (None, Urgent, High, Medium, Low)")
}

function cleanTagInputName(value) {
  if (typeof value !== "string") throw ticketError("Tag name is required")
  const text = value.replace(LINE_CONTROL_RE, " ").replace(/\s+/gu, " ").trim()
  if (!text) throw ticketError("Tag name is required")
  if (text.length > 48) throw ticketError("Tag name must be at most 48 characters")
  return text
}

function cleanTagsInput(raw) {
  if (raw == null || raw === "") return []
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : null
  if (!list) throw ticketError("Tags must be an array or comma-separated string")
  const seen = new Set()
  const cleaned = []
  for (const item of list) {
    if (typeof item !== "string" || !item.trim()) continue
    const name = cleanTagInputName(item)
    const key = name.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      cleaned.push(name)
    }
  }
  if (cleaned.length > 20) throw ticketError("At most 20 tags per ticket")
  return cleaned
}

function cleanRelationList(raw, label) {
  if (raw == null) return undefined
  if (!Array.isArray(raw)) throw ticketError(`${label} must be an array of ticket IDs`)
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const rawId = typeof item === "string" ? item : item && typeof item === "object" ? item.id : null
    if (typeof rawId !== "string" || !rawId.trim()) continue
    const m = /^(?:AQU-)?([1-9]\d{0,9})$/i.exec(rawId.trim())
    if (!m) throw ticketError(`Invalid ticket ID in ${label}: ${rawId}`)
    const id = `AQU-${Number(m[1])}`
    if (!seen.has(id)) {
      seen.add(id)
      const title = item && typeof item === "object" && typeof item.title === "string"
        ? cleanLine(item.title, MAX_TITLE, "Relation title", false) : null
      out.push(title ? { id, title } : { id })
    }
  }
  return out
}

function mergeRelations(existing, input) {
  const base = {
    blockedBy: Array.isArray(existing?.blockedBy) ? [...existing.blockedBy] : [],
    blocks: Array.isArray(existing?.blocks) ? [...existing.blocks] : [],
    relatedTo: Array.isArray(existing?.relatedTo) ? [...existing.relatedTo] : [],
  }
  const rel = input?.relations && typeof input.relations === "object" ? input.relations : {}
  const blockedBy = cleanRelationList(input?.blockedBy ?? rel.blockedBy, "blockedBy")
  const blocks = cleanRelationList(input?.blocks ?? rel.blocks, "blocks")
  const relatedTo = cleanRelationList(input?.relatedTo ?? rel.relatedTo, "relatedTo")
  if (blockedBy !== undefined) base.blockedBy = blockedBy
  if (blocks !== undefined) base.blocks = blocks
  if (relatedTo !== undefined) base.relatedTo = relatedTo
  return base
}

// Links are append-only: a link is added once and never removed through the API.
function cleanLinks(raw) {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw ticketError("Links must be an array")
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const rawUrl = typeof item === "string" ? item : item && typeof item === "object" ? item.url : null
    if (typeof rawUrl !== "string" || !rawUrl.trim()) throw ticketError("Each link needs a url")
    if (rawUrl.length > MAX_URL) throw ticketError(`Link URL must be at most ${MAX_URL} characters`)
    let parsed
    try {
      parsed = new URL(rawUrl.trim())
    } catch {
      throw ticketError("Invalid link URL")
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw ticketError("Link URL must be an https address without credentials")
    }
    if (seen.has(parsed.href)) continue
    seen.add(parsed.href)
    const title = item && typeof item === "object"
      ? cleanLine(item.title, MAX_TITLE, "Link title", false) : null
    out.push({ url: parsed.href, title })
  }
  return out
}

function mergeLinks(existing, links, iso) {
  const list = Array.isArray(existing) ? [...existing] : []
  const known = new Set(list.map(a => a?.url).filter(url => typeof url === "string"))
  let added = 0
  for (const link of links) {
    if (known.has(link.url)) continue
    known.add(link.url)
    list.push({
      id: globalThis.crypto.randomUUID(), title: link.title || link.url, url: link.url, createdAt: iso,
    })
    added++
  }
  if (added && list.length > MAX_ATTACHMENTS) {
    throw ticketError(`At most ${MAX_ATTACHMENTS} attachments per ticket`)
  }
  return list
}

// Compared without regard to case. Not limited to STATUSES: a ticket mirrored from Linear
// can still carry a status Leisure no longer offers, such as "In Progress".
function cleanExpectedStatus(value) {
  if (value == null || value === "") return null
  const list = Array.isArray(value) ? value : [value]
  if (!list.length) return null
  return list.map(item => {
    if (typeof item !== "string" || !item.trim() || item.length > MAX_FIELD) {
      throw ticketError("Invalid expected status")
    }
    return item.trim()
  })
}

// D1 reports changed rows in meta.changes and node:sqlite in changes.
function rowsChanged(result) {
  const count = result?.meta?.changes ?? result?.changes
  return typeof count === "number" || typeof count === "bigint" ? Number(count) : null
}

function parseTicketRef(ref) {
  if (typeof ref !== "string" || !ref.trim()) return { number: null, uuid: null }
  const raw = ref.trim()
  const link = /^https:\/\/linear\.app\/[^/]+\/issue\/(AQU-\d+)(?:[/?#]|$)/i.exec(raw)
  const target = link ? link[1] : raw
  const number = /^(?:AQU-)?([1-9]\d{0,9})$/i.exec(target)?.[1]
  return number ? { number: Number(number), uuid: null } : { number: null, uuid: target.toLowerCase() }
}

export function branchSlugForTicket(ticket) {
  const id = String(ticket?.id ?? "").toLowerCase()
  const slug = String(ticket?.title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "")
  return slug ? `${id}-${slug}` : id
}

async function nextTicketNumber(io) {
  const linearRow = await safeFirst(io, "SELECT COALESCE(MAX(number), 0) AS n FROM tickets")
  const localRow = await safeFirst(io, "SELECT COALESCE(MAX(number), 0) AS n FROM local_tickets")
  return Math.max(Number(linearRow?.n ?? 0), Number(localRow?.n ?? 0)) + 1
}

async function attachTags(io, uuid, tags, iso) {
  for (const tag of tags) {
    const existing = await safeFirst(io, "SELECT name FROM tags WHERE name=? COLLATE NOCASE", tag)
    const canonical = existing?.name ?? tag
    if (!existing) {
      await io.run("INSERT OR IGNORE INTO tags (name, color, created_at) VALUES (?,?,?)",
        canonical, "slate", iso)
    }
    await io.run(
      "INSERT OR IGNORE INTO ticket_tags (uuid, tag, assigned_at) VALUES (?,?,?)",
      uuid, canonical, iso,
    )
  }
}

export async function getLocalTicket(db, ref) {
  const { number, uuid } = parseTicketRef(ref)
  if (number == null && !uuid) return null
  const io = adapter(db)
  const row = number != null
    ? await safeFirst(io, "SELECT payload FROM local_tickets WHERE number=?", number)
    : await safeFirst(io, "SELECT payload FROM local_tickets WHERE uuid=?", uuid)
  if (!row) return null
  const parsed = JSON.parse(row.payload)
  return { ...parsed, source: "leisure" }
}

export async function getAnyTicket(db, ref) {
  const local = await getLocalTicket(db, ref)
  if (local) return local
  const { number, uuid } = parseTicketRef(ref)
  if (number == null && !uuid) return null
  const io = adapter(db)
  const row = number != null
    ? await safeFirst(io,
      "SELECT payload FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND number=?",
      number)
    : await safeFirst(io,
      "SELECT payload FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND uuid=?",
      uuid)
  if (!row) return null
  return JSON.parse(row.payload)
}

async function finishClusterSync(db, now, scheduleClusterSync) {
  if (typeof scheduleClusterSync === "function") {
    scheduleClusterSync(() => syncClusters(db, { now }))
    return
  }
  await syncClusters(db, { now })
}

export async function createLocalTicket(db, input, now = Date.now(), { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const allowedStatuses = await activeStatusNames(io)
  const defaultStatus = allowedStatuses.includes("Todo") ? "Todo" : allowedStatuses[0]
  const title = cleanLine(input?.title, MAX_TITLE, "Title", true)
  const description = cleanMarkdown(input?.description, MAX_DESCRIPTION, "Description", false)
  const status = cleanStatus(input?.status ?? input?.state, defaultStatus, allowedStatuses)
  const priority = cleanPriority(input?.priority, 0)
  const assignee = await resolveCanonicalAssignee(io, input?.assignee)
  const project = cleanLine(input?.project, MAX_FIELD, "Project", false)
  const cycleId = cleanLine(input?.cycleId, 64, "Cycle ID", false)
  const folderId = cleanLine(input?.folderId, 64, "Folder ID", false)
  const tags = cleanTagsInput([
    ...cleanTagsInput(input?.tags),
    ...cleanTagsInput(input?.labels),
  ])
  const relations = mergeRelations(null, input)
  const links = cleanLinks(input?.links)

  if (cycleId) {
    const cycle = await io.first("SELECT id FROM cycles WHERE id=?", cycleId)
    if (!cycle) throw ticketError("Cycle not found", 404)
  }
  if (folderId) {
    const folder = await io.first("SELECT id FROM folders WHERE id=?", folderId)
    if (!folder) throw ticketError("Folder not found", 404)
  }

  const uuid = globalThis.crypto.randomUUID()
  const iso = new Date(now).toISOString()

  let number, ticket
  for (let attempt = 0; attempt < 5; attempt++) {
    number = await nextTicketNumber(io)
    ticket = {
      id: `AQU-${number}`,
      uuid,
      source: "leisure",
      title,
      description,
      status,
      priority,
      assignee,
      project,
      labels: [],
      comments: [],
      documents: [],
      attachments: mergeLinks([], links, iso),
      relations,
      stateHistory: [{ state: status, startedAt: iso }],
      createdAt: iso,
      updatedAt: iso,
      archivedAt: null,
    }
    try {
      await io.run(
        `INSERT INTO local_tickets (uuid, number, status, archived, payload, created_at, updated_at)
         VALUES (?,?,?,0,?,?,?)`,
        uuid, number, status, JSON.stringify(ticket), iso, iso,
      )
      break
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(err?.message ?? "") && attempt < 4) continue
      throw err
    }
  }

  if (cycleId) {
    await io.run(
      "INSERT OR REPLACE INTO ticket_cycles (uuid, cycle_id, assigned_at) VALUES (?,?,?)",
      uuid, cycleId, iso,
    )
  }
  if (folderId) {
    await io.run(
      "INSERT OR REPLACE INTO ticket_folders (uuid, folder_id, assigned_at) VALUES (?,?,?)",
      uuid, folderId, iso,
    )
  }
  if (tags.length) {
    await attachTags(io, uuid, tags, iso)
  }

  await finishClusterSync(db, now, scheduleClusterSync)
  return ticket
}

async function readLocalRow(io, { number, uuid }) {
  return number != null
    ? await safeFirst(io,
      "SELECT uuid, number, status, updated_at, payload FROM local_tickets WHERE number=?", number)
    : await safeFirst(io,
      "SELECT uuid, number, status, updated_at, payload FROM local_tickets WHERE uuid=?", uuid)
}

function writableRow(row) {
  return {
    uuid: row.uuid,
    number: row.number,
    status: row.status,
    updatedAt: row.updated_at,
    ticket: { ...JSON.parse(row.payload), source: "leisure" },
  }
}

async function ensureWritableTicket(io, ref, now = Date.now()) {
  const target = parseTicketRef(ref)
  const { number, uuid } = target
  if (number == null && !uuid) throw ticketError("Ticket ID is required")
  const row = await readLocalRow(io, target)
  if (row) return writableRow(row)

  // Promote mirrored snapshot ticket into local_tickets on first write so all tickets are live in Leisure.
  const mirrored = number != null
    ? await safeFirst(io,
      "SELECT uuid, number, status, archived, payload FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND number=?",
      number)
    : await safeFirst(io,
      "SELECT uuid, number, status, archived, payload FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND uuid=?",
      uuid)
  if (!mirrored) throw ticketError("Ticket not found", 404)

  const taken = await safeFirst(io, "SELECT uuid FROM local_tickets WHERE number=?", mirrored.number)
  if (taken && taken.uuid !== mirrored.uuid) {
    throw ticketError(`AQU-${mirrored.number} is already a different Leisure ticket`, 409)
  }

  const parsed = JSON.parse(mirrored.payload)
  const allowedStatuses = await activeStatusNames(io)
  const promotedStatus = normalizeStatusName(mirrored.status, allowedStatuses)
  const iso = new Date(now).toISOString()
  const existingLabels = cleanTagsInput(parsed.labels)
  const promoted = {
    ...parsed,
    id: parsed.id || `AQU-${mirrored.number}`,
    uuid: mirrored.uuid,
    source: "leisure",
    status: promotedStatus,
    labels: [],
    comments: Array.isArray(parsed.comments) ? parsed.comments : [],
    documents: Array.isArray(parsed.documents) ? parsed.documents : [],
    attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
    relations: mergeRelations(parsed.relations, null),
    stateHistory: Array.isArray(parsed.stateHistory) && parsed.stateHistory.length
      ? parsed.stateHistory
      : [{ state: promotedStatus, startedAt: parsed.createdAt || iso }],
    createdAt: parsed.createdAt || iso,
    updatedAt: parsed.updatedAt || iso,
    archivedAt: parsed.archivedAt ?? null,
  }
  // Tags go first: the promoted row drops its labels, so a writer that finds the row
  // must already find the HITL tag that keeps the ticket out of the pickup queue.
  if (existingLabels.length) {
    await attachTags(io, mirrored.uuid, existingLabels, iso)
  }
  // OR IGNORE, never OR REPLACE: when two writers promote the same ticket at once, the
  // second must not put the mirrored copy back over the first writer's change.
  await io.run(
    `INSERT OR IGNORE INTO local_tickets (uuid, number, status, archived, payload, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?)`,
    mirrored.uuid,
    mirrored.number,
    promotedStatus,
    mirrored.archived ? 1 : 0,
    JSON.stringify(promoted),
    promoted.createdAt,
    promoted.updatedAt,
  )
  const stored = await readLocalRow(io, { number: null, uuid: mirrored.uuid })
  if (!stored) throw ticketError("Ticket could not be made writable", 409)
  return writableRow(stored)
}

// Reads a ticket, builds its next state and writes it only if no other writer changed the
// ticket in between. `build(ticket, iso, uuid)` returns the next payload and may throw.
async function mutateTicket(io, ref, now, build, initialRow = null) {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const row = attempt === 0 && initialRow ? initialRow : await ensureWritableTicket(io, ref, now)
    // updated_at is the ticket's version, so every write must change it: two writes in
    // the same millisecond would otherwise look like no write at all to a third writer.
    const previous = Date.parse(row.updatedAt)
    const stamp = Number.isFinite(previous) && previous >= Number(now) ? previous + 1 : Number(now)
    const iso = new Date(stamp).toISOString()
    const next = await build(row.ticket, iso, row.uuid)
    const payload = JSON.stringify(next)
    const result = await io.run(
      `UPDATE local_tickets SET status=?, archived=?, payload=?, updated_at=?
       WHERE uuid=? AND status=? AND updated_at=?`,
      next.status, next.archivedAt ? 1 : 0, payload, iso, row.uuid, row.status, row.updatedAt,
    )
    let written = rowsChanged(result)
    if (written == null) {
      // The driver did not say how many rows changed: read the row back instead.
      const check = await safeFirst(io, "SELECT payload FROM local_tickets WHERE uuid=?", row.uuid)
      written = check?.payload === payload ? 1 : 0
    }
    if (written > 0) return { uuid: row.uuid, ticket: next, iso }
  }
  throw ticketError("Ticket changed while it was being updated. Retry.", 409)
}

export async function updateLocalTicket(db, input, now = Date.now(), { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const ref = input?.uuid || input?.id
  const expected = cleanExpectedStatus(input?.expectedStatus)
  const links = input?.links !== undefined ? cleanLinks(input.links) : []
  const commentBody = input?.comment != null && input.comment !== ""
    ? cleanMarkdown(input.comment, MAX_COMMENT, "Comment", true) : ""
  const commentAuthor = cleanLine(input?.commentAuthor, MAX_FIELD, "Author", false) || "Leisure user"

  const needsStatus = input?.status !== undefined || input?.state !== undefined
  let nextCycleId
  if (input?.cycleId !== undefined) {
    nextCycleId = cleanLine(input.cycleId, 64, "Cycle ID", false)
  }
  let nextFolderId
  if (input?.folderId !== undefined) {
    nextFolderId = cleanLine(input.folderId, 64, "Folder ID", false)
  }

  const parsedTarget = parseTicketRef(ref)
  const [allowedStatuses, resolvedAssignee, cycleExists, folderExists, existingLocal] = await Promise.all([
    needsStatus ? activeStatusNames(io) : Promise.resolve(STATUSES),
    input?.assignee !== undefined ? resolveCanonicalAssignee(io, input.assignee) : Promise.resolve(undefined),
    nextCycleId ? io.first("SELECT id FROM cycles WHERE id=?", nextCycleId) : Promise.resolve(null),
    nextFolderId ? io.first("SELECT id FROM folders WHERE id=?", nextFolderId) : Promise.resolve(null),
    parsedTarget.number != null || parsedTarget.uuid ? readLocalRow(io, parsedTarget) : Promise.resolve(null),
  ])
  if (nextCycleId && !cycleExists) throw ticketError("Cycle not found", 404)
  if (nextFolderId && !folderExists) throw ticketError("Folder not found", 404)

  const initialRow = existingLocal ? writableRow(existingLocal) : null
  const { uuid, ticket: updated, iso } = await mutateTicket(io, ref, now, (ticket, iso) => {
    const current = String(ticket.status ?? "").toLowerCase()
    if (expected && !expected.some(status => status.toLowerCase() === current)) {
      throw ticketError(`${ticket.id} is ${ticket.status}, not ${expected.join(" or ")}`, 409)
    }
    const nextTitle = input?.title !== undefined
      ? cleanLine(input.title, MAX_TITLE, "Title", true) : ticket.title
    const nextDesc = input?.description !== undefined
      ? cleanMarkdown(input.description, MAX_DESCRIPTION, "Description", false) : ticket.description
    const statusInput = input?.status !== undefined ? input.status : input?.state
    const nextStatus = statusInput !== undefined
      ? cleanStatus(statusInput, ticket.status, allowedStatuses) : ticket.status
    const nextPriority = input?.priority !== undefined
      ? cleanPriority(input.priority, ticket.priority?.value ?? 0) : ticket.priority
    const nextAssignee = resolvedAssignee !== undefined
      ? resolvedAssignee : ticket.assignee
    const nextProject = input?.project !== undefined
      ? cleanLine(input.project, MAX_FIELD, "Project", false) : ticket.project
    const nextRelations = mergeRelations(ticket.relations, input)

    let nextArchivedAt = ticket.archivedAt ?? null
    if (input?.archived !== undefined) {
      if (typeof input.archived !== "boolean") throw ticketError("Archived must be true or false")
      nextArchivedAt = input.archived ? (nextArchivedAt || iso) : null
    }

    const history = Array.isArray(ticket.stateHistory) ? ticket.stateHistory.map(e => ({ ...e })) : []
    if (nextStatus !== ticket.status) {
      if (history.length && !history.at(-1).endedAt) history.at(-1).endedAt = iso
      history.push({ state: nextStatus, startedAt: iso })
    }

    return {
      ...ticket,
      source: "leisure",
      title: nextTitle,
      description: nextDesc,
      status: nextStatus,
      priority: nextPriority,
      assignee: nextAssignee,
      project: nextProject,
      relations: nextRelations,
      archivedAt: nextArchivedAt,
      stateHistory: history,
      ...(links.length ? { attachments: mergeLinks(ticket.attachments, links, iso) } : {}),
      ...(commentBody ? {
        comments: [...(ticket.comments ?? []), {
          id: globalThis.crypto.randomUUID(), author: commentAuthor, body: commentBody, createdAt: iso,
        }],
      } : {}),
      updatedAt: iso,
    }
  }, initialRow)

  if (nextCycleId !== undefined) {
    if (nextCycleId) {
      await io.run(
        "INSERT OR REPLACE INTO ticket_cycles (uuid, cycle_id, assigned_at) VALUES (?,?,?)",
        uuid, nextCycleId, iso,
      )
    } else {
      await io.run("DELETE FROM ticket_cycles WHERE uuid=?", uuid)
    }
  }
  if (nextFolderId !== undefined) {
    if (nextFolderId) {
      await io.run(
        "INSERT OR REPLACE INTO ticket_folders (uuid, folder_id, assigned_at) VALUES (?,?,?)",
        uuid, nextFolderId, iso,
      )
    } else {
      await io.run("DELETE FROM ticket_folders WHERE uuid=?", uuid)
    }
  }

  const replaceTagsInput = input?.tags !== undefined ? input.tags : input?.labels
  if (replaceTagsInput !== undefined) {
    const nextTags = cleanTagsInput(replaceTagsInput)
    await io.run("DELETE FROM ticket_tags WHERE uuid=?", uuid)
    if (nextTags.length) await attachTags(io, uuid, nextTags, iso)
  }
  const addTagsInput = input?.addTags !== undefined ? input.addTags : input?.addLabels
  if (addTagsInput !== undefined) {
    const toAdd = cleanTagsInput(addTagsInput)
    if (toAdd.length) await attachTags(io, uuid, toAdd, iso)
  }
  const removeTagsInput = input?.removeTags !== undefined ? input.removeTags : input?.removeLabels
  if (removeTagsInput !== undefined) {
    const toRemove = cleanTagsInput(removeTagsInput)
    for (const tag of toRemove) {
      await io.run("DELETE FROM ticket_tags WHERE uuid=? AND tag=? COLLATE NOCASE", uuid, tag)
    }
  }

  const affectsClusters = input?.title !== undefined
    || input?.description !== undefined
    || input?.project !== undefined
    || input?.archived !== undefined
    || input?.relations !== undefined
    || input?.blockedBy !== undefined
    || input?.blocks !== undefined
    || input?.relatedTo !== undefined
    || replaceTagsInput !== undefined
    || addTagsInput !== undefined
    || removeTagsInput !== undefined
    || Boolean(commentBody)
  if (affectsClusters) {
    await finishClusterSync(db, now, scheduleClusterSync)
  }
  return updated
}

export async function addLocalComment(db, input, now = Date.now(), { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const ref = input?.uuid || input?.id
  const body = cleanMarkdown(input?.body, MAX_COMMENT, "Comment", true)
  const author = cleanLine(input?.author, MAX_FIELD, "Author", false) || "Leisure user"
  let comment
  const { uuid, ticket: updated } = await mutateTicket(io, ref, now, (ticket, iso) => {
    comment = { id: globalThis.crypto.randomUUID(), author, body, createdAt: iso }
    return { ...ticket, source: "leisure", comments: [...(ticket.comments ?? []), comment], updatedAt: iso }
  })
  await finishClusterSync(db, now, scheduleClusterSync)
  return { id: updated.id, uuid, comment, ticket: updated }
}

export async function deleteLocalTicket(db, ref, { store = null, scheduleClusterSync } = {}) {
  const { number, uuid: parsedUuid } = parseTicketRef(ref)
  if (number == null && !parsedUuid) throw ticketError("Ticket ID is required")
  const io = adapter(db)
  const row = number != null
    ? await safeFirst(io, "SELECT uuid, number, payload FROM local_tickets WHERE number=?", number)
    : await safeFirst(io, "SELECT uuid, number, payload FROM local_tickets WHERE uuid=?", parsedUuid)
  const mirrored = number != null
    ? await safeFirst(io,
      "SELECT uuid FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND number=?",
      number)
    : await safeFirst(io,
      "SELECT uuid FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND uuid=?",
      parsedUuid)
  if (mirrored) {
    throw ticketError("Archived snapshot tickets cannot be deleted. Archive or set status to Cancelled instead.", 403)
  }
  if (!row) throw ticketError("Ticket not found", 404)
  const ticket = JSON.parse(row.payload)
  const attachmentRows = await safeAll(io,
    "SELECT id, storage, storage_key FROM ticket_attachments WHERE ticket_uuid=?",
    row.uuid,
  )
  await io.run("DELETE FROM ticket_cycles WHERE uuid=?", row.uuid)
  await io.run("DELETE FROM ticket_folders WHERE uuid=?", row.uuid)
  await io.run("DELETE FROM ticket_tags WHERE uuid=?", row.uuid)
  if (attachmentRows.length) {
    await io.run("DELETE FROM ticket_attachments WHERE ticket_uuid=?", row.uuid)
    if (store && typeof store.delete === "function") {
      for (const att of attachmentRows) {
        if (att.storage !== "inline" && att.storage_key) {
          try {
            await store.delete(att.storage_key)
          } catch { /* ignore storage cleanup errors */ }
        }
      }
    }
  }
  await io.run("DELETE FROM local_tickets WHERE uuid=?", row.uuid)
  await finishClusterSync(db, Date.now(), scheduleClusterSync)
  return { id: ticket.id, uuid: row.uuid, deleted: true }
}

export async function localIndexRows(db) {
  const io = adapter(db)
  const rows = await safeAll(io,
    `SELECT number, uuid, status, archived,
       json_extract(payload,'$.assignee') AS assignee,
       COALESCE(json_extract(payload,'$.labels'), '[]') AS labels,
       COALESCE(json_extract(payload,'$.priority.value'), json_extract(payload,'$.priority'), 0) AS priority,
       COALESCE(json_extract(payload,'$.createdAt'), created_at) AS createdAt,
       json_extract(payload,'$.updatedAt') AS updatedAt
     FROM local_tickets ORDER BY number DESC`)
  return rows.map(r => ({
    number: r.number,
    uuid: r.uuid,
    status: r.status,
    archived: r.archived,
    assignee: r.assignee ?? null,
    labels: r.labels ?? "[]",
    priority: r.priority ?? 0,
    createdAt: r.createdAt ?? null,
    updatedAt: r.updatedAt ?? null,
    source: "leisure",
  }))
}

export async function searchLocalIndexRows(db, query) {
  const io = adapter(db)
  const trimmed = String(query ?? "").trim()
  if (!trimmed) return await localIndexRows(db)

  const exactNum = /^AQU-([1-9]\d{0,9})$/i.exec(trimmed)?.[1]
  if (exactNum) {
    const rows = await safeAll(io,
      `SELECT number, uuid, status, archived,
         json_extract(payload,'$.assignee') AS assignee,
         COALESCE(json_extract(payload,'$.labels'), '[]') AS labels,
         COALESCE(json_extract(payload,'$.priority.value'), json_extract(payload,'$.priority'), 0) AS priority,
         COALESCE(json_extract(payload,'$.createdAt'), created_at) AS createdAt,
         json_extract(payload,'$.updatedAt') AS updatedAt
       FROM local_tickets WHERE number=?`,
      Number(exactNum))
    return rows.map(r => ({
      number: r.number,
      uuid: r.uuid,
      status: r.status,
      archived: r.archived,
      assignee: r.assignee ?? null,
      labels: r.labels ?? "[]",
      priority: r.priority ?? 0,
      createdAt: r.createdAt ?? null,
      updatedAt: r.updatedAt ?? null,
      source: "leisure",
    }))
  }

  const terms = [...new Set((trimmed.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []))]
  if (!terms.length) return []

  const rows = await safeAll(io,
    "SELECT number, uuid, status, archived, created_at, payload FROM local_tickets ORDER BY number DESC")
  if (!rows.length) return []

  const tagRows = await safeAll(io, "SELECT uuid, tag FROM ticket_tags")
  const tagsByUuid = new Map()
  for (const tr of tagRows) {
    let list = tagsByUuid.get(tr.uuid)
    if (!list) {
      list = []
      tagsByUuid.set(tr.uuid, list)
    }
    list.push(tr.tag)
  }

  const matched = []
  for (const row of rows) {
    const p = JSON.parse(row.payload)
    const haystack = [
      p.id,
      p.title,
      p.description,
      p.assignee,
      p.project,
      ...(p.labels ?? []),
      ...(p.comments ?? []).map(c => c.body),
      ...(p.documents ?? []).map(d => d.content),
      ...(tagsByUuid.get(row.uuid) ?? []),
    ].filter(Boolean).join("\n").toLowerCase()
    if (terms.every(term => haystack.includes(term))) {
      matched.push({
        number: row.number,
        uuid: row.uuid,
        status: row.status,
        archived: row.archived,
        assignee: p.assignee ?? null,
        labels: JSON.stringify(p.labels ?? []),
        priority: p.priority?.value ?? p.priority ?? 0,
        createdAt: p.createdAt ?? row.created_at ?? null,
        updatedAt: p.updatedAt ?? null,
        source: "leisure",
      })
    }
  }
  return matched
}

export async function fetchLocalSummariesByUuids(db, uuids) {
  const byUuid = new Map()
  if (!uuids.length) return byUuid
  const io = adapter(db)
  const rows = await safeAll(io,
    `SELECT 'AQU-'||number AS id, uuid, status,
       json_extract(payload,'$.title') AS title,
       json_extract(payload,'$.archivedAt') AS archivedAt,
       COALESCE(json_extract(payload,'$.createdAt'), created_at) AS createdAt,
       json_extract(payload,'$.updatedAt') AS updatedAt,
       json_extract(payload,'$.assignee') AS assignee,
       COALESCE(json_extract(payload,'$.labels'), '[]') AS labels
     FROM local_tickets
     WHERE uuid IN (SELECT value FROM json_each(?))`,
    JSON.stringify(uuids),
  )
  for (const row of rows) {
    let labels = []
    try {
      const parsed = JSON.parse(row.labels)
      if (Array.isArray(parsed)) labels = parsed
    } catch { /* ignore */ }
    byUuid.set(row.uuid, { ...row, labels, source: "leisure" })
  }
  return byUuid
}

export function mergeIndexRows(linearRows, localRows) {
  if (!localRows.length) return linearRows
  if (!linearRows.length) return localRows.map(r => ({ ...r, source: "leisure" }))
  const localNumbers = new Set(localRows.map(r => r.number))
  const localUuids = new Set(localRows.map(r => r.uuid))
  const merged = [
    ...localRows.map(r => ({ ...r, source: "leisure" })),
    ...linearRows
      .filter(r => !localNumbers.has(r.number) && !localUuids.has(r.uuid))
      .map(r => ({ ...r, source: r.source ?? "linear" })),
  ]
  merged.sort((a, b) =>
    b.number - a.number || (a.source === b.source ? 0 : a.source === "leisure" ? -1 : 1))
  return merged
}

export async function listUnifiedIndex(db, query = "") {
  const io = adapter(db)
  const trimmed = String(query ?? "").trim()
  const exactNum = /^AQU-([1-9]\d{0,9})$/i.exec(trimmed)?.[1]
  const published = "snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)"
  let linearRows = []
  if (exactNum) {
    linearRows = await safeAll(io,
      `SELECT number, uuid, status, archived,
         json_extract(payload,'$.assignee') AS assignee,
         COALESCE(json_extract(payload,'$.labels'), '[]') AS labels,
         COALESCE(json_extract(payload,'$.priority.value'), json_extract(payload,'$.priority'), 0) AS priority,
         json_extract(payload,'$.createdAt') AS createdAt,
         json_extract(payload,'$.updatedAt') AS updatedAt
       FROM tickets WHERE ${published} AND number=?`,
      Number(exactNum),
    )
  } else if (trimmed) {
    const terms = [...new Set((trimmed.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []))]
    if (terms.length > 40) throw ticketError("Use 1 to 40 search terms")
    if (terms.length) {
      const unique = terms.sort((a, b) => b.length - a.length)
      linearRows = await safeAll(io,
        `SELECT number, uuid, status, archived,
           json_extract(payload,'$.assignee') AS assignee,
           COALESCE(json_extract(payload,'$.labels'), '[]') AS labels,
           COALESCE(json_extract(payload,'$.priority.value'), json_extract(payload,'$.priority'), 0) AS priority,
           json_extract(payload,'$.createdAt') AS createdAt,
           json_extract(payload,'$.updatedAt') AS updatedAt
         FROM tickets WHERE ${published}
           AND NOT EXISTS (
             SELECT 1 FROM json_each(?) AS term
             WHERE instr(lower(json_extract(payload, '$.id', '$.title', '$.description',
               '$.comments', '$.labels', '$.documents', '$.project', '$.assignee')), term.value)=0
           ) ORDER BY number DESC`,
        JSON.stringify(unique),
      )
    }
  } else {
    linearRows = await safeAll(io,
      `SELECT number, uuid, status, archived,
         json_extract(payload,'$.assignee') AS assignee,
         COALESCE(json_extract(payload,'$.labels'), '[]') AS labels,
         COALESCE(json_extract(payload,'$.priority.value'), json_extract(payload,'$.priority'), 0) AS priority,
         json_extract(payload,'$.createdAt') AS createdAt,
         json_extract(payload,'$.updatedAt') AS updatedAt
       FROM tickets WHERE ${published} ORDER BY number DESC`,
    )
  }
  const localRows = trimmed ? await searchLocalIndexRows(db, trimmed) : await localIndexRows(db)
  return mergeIndexRows(linearRows, localRows)
}

export async function fetchTicketsByIndex(db, items) {
  if (!items.length) return []
  const io = adapter(db)
  const linearNums = items.filter(i => i.source !== "leisure").map(i => i.number)
  const localUuids = items.filter(i => i.source === "leisure").map(i => i.uuid)
  const linearByNum = new Map()
  if (linearNums.length) {
    const rows = await safeAll(io,
      `SELECT number, payload FROM tickets
       WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)
         AND number IN (SELECT value FROM json_each(?))`,
      JSON.stringify(linearNums),
    )
    for (const r of rows) linearByNum.set(r.number, JSON.parse(r.payload))
  }
  const localByUuid = new Map()
  if (localUuids.length) {
    const rows = await safeAll(io,
      `SELECT uuid, payload FROM local_tickets
       WHERE uuid IN (SELECT value FROM json_each(?))`,
      JSON.stringify(localUuids),
    )
    for (const r of rows) localByUuid.set(r.uuid, { ...JSON.parse(r.payload), source: "leisure" })
  }
  return items.map(item =>
    item.source === "leisure" ? localByUuid.get(item.uuid) : linearByNum.get(item.number),
  ).filter(Boolean)
}

const ATTEMPTED_STATES = new Set(["dispatched", "in progress", "fixed", "ready for qa"])

export function hasBeenAttempted(record) {
  const history = Array.isArray(record?.stateHistory) ? record.stateHistory : []
  return history.some(entry => {
    const name = typeof entry?.state === "string" ? entry.state : entry?.state?.name
    return ATTEMPTED_STATES.has(String(name ?? "").trim().toLowerCase())
  })
}

// Why a Todo ticket is not agent work, or null when it is eligible. `tags` are the
// ticket's Leisure tags; a mirrored ticket carries its labels in the payload instead.
// HITL tickets in Todo get one initial agent attempt; once previously attempted (i.e.
// entered Dispatched / In Progress / Fixed / Ready for QA), HITL holds them for a human.
// Walk-failure tickets ([qa-walk-failure:pr-N]) are always held for the PR author.
export function pickupHold(record, tags = []) {
  if (/\[qa-walk-failure:pr-\d+\]/i.test((record.title ?? "") + "\n" + (record.description ?? ""))) {
    return "HITL"
  }
  const allLabels = [...(record.labels ?? []), ...tags]
  const hitl = allLabels.some(l => String(l).trim().toUpperCase() === "HITL")
    || /^\s*\[HITL\]/i.test(record.title ?? "")
  if (hitl && hasBeenAttempted(record)) return "HITL"
  return (record.relations?.blockedBy?.length ?? 0) > 0 ? "blocked" : null
}

export async function livePickup(db, org) {
  const all = await listUnifiedIndex(db)
  const todoItems = all.filter(i => !i.archived && i.status === "Todo")
  const records = await fetchTicketsByIndex(db, todoItems)
  const held = [], candidates = []
  for (const record of records) {
    const reason = pickupHold(record, org?.ticketTags?.get(record.uuid) ?? [])
    if (reason) {
      held.push({ id: record.id, reason })
    } else {
      candidates.push(record)
    }
  }
  const rank = i => Number(i.priority?.value ?? i.priority) || 99
  const numOf = i => Number(String(i.id ?? "").replace(/^AQU-/i, "")) || 0
  candidates.sort((a, b) => rank(a) - rank(b) || numOf(a) - numOf(b))
  return {
    next: candidates[0]?.id ?? null,
    eligible: candidates.length,
    held,
    candidates: candidates.slice(0, 20).map(c => ({
      id: c.id,
      title: c.title,
      priority: c.priority,
      project: c.project,
      assignee: c.assignee,
    })),
  }
}

/**
 * Takes one eligible Todo ticket: Todo -> Dispatched in a single guarded write, so two
 * claimants can never both win the same ticket. With `id` it claims that ticket or fails
 * with 409; without it, it claims the head of the pickup queue and moves to the next
 * candidate when another claimant got there first.
 *
 * The existing assignee is kept. `assignee` is used only when the ticket has none.
 * `comment` is stored in the same write as the status change.
 */
export async function claimLocalTicket(db, input = {}, org, now = Date.now(), { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const requested = typeof input?.id === "string" && input.id.trim() ? input.id.trim() : null
  const claimant = cleanLine(input?.assignee, MAX_FIELD, "Assignee", false)
  const commentBody = input?.comment != null && input.comment !== ""
    ? cleanMarkdown(input.comment, MAX_COMMENT, "Comment", true) : ""
  const author = cleanLine(input?.author, MAX_FIELD, "Author", false) || claimant || "Leisure user"

  const claim = ref => mutateTicket(io, ref, now, async (ticket, iso, uuid) => {
    if (ticket.archivedAt) throw ticketError(`${ticket.id} is archived`, 409)
    if (ticket.status !== "Todo") throw ticketError(`${ticket.id} is ${ticket.status}, not Todo`, 409)
    // Read the tags now, not from `org`: a ticket promoted by this write has only just got them.
    const tags = (await safeAll(io, "SELECT tag FROM ticket_tags WHERE uuid=?", uuid)).map(r => r.tag)
    const hold = pickupHold(ticket, tags)
    if (hold) throw ticketError(`${ticket.id} is held (${hold}) and is not agent work`, 409)
    const history = Array.isArray(ticket.stateHistory) ? ticket.stateHistory.map(e => ({ ...e })) : []
    if (history.length && !history.at(-1).endedAt) history.at(-1).endedAt = iso
    history.push({ state: "Dispatched", startedAt: iso })
    return {
      ...ticket,
      source: "leisure",
      status: "Dispatched",
      assignee: ticket.assignee ?? claimant ?? null,
      stateHistory: history,
      ...(commentBody ? {
        comments: [...(ticket.comments ?? []), {
          id: globalThis.crypto.randomUUID(), author, body: commentBody, createdAt: iso,
        }],
      } : {}),
      updatedAt: iso,
    }
  })

  if (requested) {
    const res = await claim(requested)
    if (commentBody) await finishClusterSync(db, now, scheduleClusterSync)
    return { claimed: true, ticket: res.ticket }
  }

  const tried = new Set()
  let queue = { eligible: 0, held: [] }
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
    queue = await livePickup(db, org)
    const candidate = queue.candidates.find(c => !tried.has(c.id))
    if (!candidate) {
      const reason = tried.size ? "contended"
        : queue.held.length ? "only_held_issues_in_todo" : "todo_queue_empty"
      return { claimed: false, reason, eligible: queue.eligible, held: queue.held }
    }
    tried.add(candidate.id)
    try {
      const res = await claim(candidate.id)
      if (commentBody) await finishClusterSync(db, now, scheduleClusterSync)
      return { claimed: true, ticket: res.ticket }
    } catch (err) {
      // Lost the race for this ticket: try the next candidate.
      if (err?.status !== 409) throw err
    }
  }
  return { claimed: false, reason: "contended", eligible: queue.eligible, held: queue.held }
}

export async function listProjects(db) {
  const io = adapter(db)
  const localRows = await safeAll(io,
    "SELECT number, uuid, archived, json_extract(payload,'$.project') AS project FROM local_tickets")
  const linearRows = await safeAll(io,
    `SELECT number, uuid, archived, json_extract(payload,'$.project') AS project
     FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)`)
  const localUuids = new Set(localRows.map(r => r.uuid))
  const localNums = new Set(localRows.map(r => r.number))
  const combined = [
    ...localRows,
    ...linearRows.filter(r => !localUuids.has(r.uuid) && !localNums.has(r.number)),
  ]
  const counts = new Map()
  for (const row of combined) {
    const name = typeof row.project === "string" ? row.project.trim() : ""
    if (!name) continue
    const entry = counts.get(name) ?? { name, total: 0, active: 0 }
    entry.total++
    if (!row.archived) entry.active++
    counts.set(name, entry)
  }
  return [...counts.values()].sort((a, b) => b.active - a.active || a.name.localeCompare(b.name))
}
