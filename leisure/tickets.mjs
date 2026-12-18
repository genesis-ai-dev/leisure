// Native Leisure ticket CRUD and query helpers (AQU-### naming).
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { lanes } from "./page.mjs"

export const STATUSES = lanes
export const PRIORITY_NAMES = ["None", "Urgent", "High", "Medium", "Low"]
const STATUS_SET = new Set(STATUSES)
const MAX_TITLE = 200
const MAX_DESCRIPTION = 32000
const MAX_COMMENT = 16000
const MAX_FIELD = 100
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

export function cleanStatus(value, fallback = "Todo") {
  if (value == null || value === "") return fallback
  if (typeof value !== "string") throw ticketError("Invalid status")
  const trimmed = value.trim()
  const exact = STATUSES.find(s => s.toLowerCase() === trimmed.toLowerCase())
  if (!exact || !STATUS_SET.has(exact)) {
    throw ticketError(`Status must be one of: ${STATUSES.join(", ")}`)
  }
  return exact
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

async function nextTicketNumber(io) {
  const linearRow = await safeFirst(io, "SELECT COALESCE(MAX(number), 0) AS n FROM tickets")
  const localRow = await safeFirst(io, "SELECT COALESCE(MAX(number), 0) AS n FROM local_tickets")
  return Math.max(Number(linearRow?.n ?? 0), Number(localRow?.n ?? 0)) + 1
}

export async function getLocalTicket(db, ref) {
  if (typeof ref !== "string" || !ref.trim()) return null
  const io = adapter(db)
  const raw = ref.trim()
  const number = /^(?:AQU-)?([1-9]\d{0,9})$/i.exec(raw)?.[1]
  const row = number
    ? await safeFirst(io, "SELECT payload FROM local_tickets WHERE number=?", Number(number))
    : await safeFirst(io, "SELECT payload FROM local_tickets WHERE uuid=?", raw.toLowerCase())
  if (!row) return null
  const parsed = JSON.parse(row.payload)
  return { ...parsed, source: "leisure" }
}

export async function createLocalTicket(db, input, now = Date.now()) {
  const io = adapter(db)
  const title = cleanLine(input?.title, MAX_TITLE, "Title", true)
  const description = cleanMarkdown(input?.description, MAX_DESCRIPTION, "Description", false)
  const status = cleanStatus(input?.status, "Todo")
  const priority = cleanPriority(input?.priority, 0)
  const assignee = cleanLine(input?.assignee, MAX_FIELD, "Assignee", false)
  const project = cleanLine(input?.project, MAX_FIELD, "Project", false)
  const cycleId = cleanLine(input?.cycleId, 64, "Cycle ID", false)
  const folderId = cleanLine(input?.folderId, 64, "Folder ID", false)
  const tags = cleanTagsInput(input?.tags)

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
      attachments: [],
      relations: { blockedBy: [], blocks: [], relatedTo: [] },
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
  for (const tag of tags) {
    const existing = await io.first("SELECT name FROM tags WHERE name=? COLLATE NOCASE", tag)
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

  return ticket
}

async function requireLocalTicket(io, ref) {
  if (typeof ref !== "string" || !ref.trim()) throw ticketError("Ticket ID is required")
  const raw = ref.trim()
  const number = /^(?:AQU-)?([1-9]\d{0,9})$/i.exec(raw)?.[1]
  const row = number
    ? await safeFirst(io, "SELECT uuid, number, payload FROM local_tickets WHERE number=?", Number(number))
    : await safeFirst(io, "SELECT uuid, number, payload FROM local_tickets WHERE uuid=?", raw.toLowerCase())
  if (row) return { ...row, ticket: { ...JSON.parse(row.payload), source: "leisure" } }

  // Differentiate read-only mirrored Linear tickets from missing tickets.
  const linear = number
    ? await safeFirst(io,
      "SELECT uuid FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND number=?",
      Number(number))
    : await safeFirst(io,
      "SELECT uuid FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND uuid=?",
      raw.toLowerCase())
  if (linear) throw ticketError("Mirrored Linear tickets are read-only. Edit them in Linear.", 403)
  throw ticketError("Ticket not found", 404)
}

export async function updateLocalTicket(db, input, now = Date.now()) {
  const io = adapter(db)
  const ref = input?.uuid || input?.id
  const { uuid, ticket } = await requireLocalTicket(io, ref)
  const iso = new Date(now).toISOString()

  const nextTitle = input?.title !== undefined
    ? cleanLine(input.title, MAX_TITLE, "Title", true) : ticket.title
  const nextDesc = input?.description !== undefined
    ? cleanMarkdown(input.description, MAX_DESCRIPTION, "Description", false) : ticket.description
  const nextStatus = input?.status !== undefined
    ? cleanStatus(input.status, ticket.status) : ticket.status
  const nextPriority = input?.priority !== undefined
    ? cleanPriority(input.priority, ticket.priority?.value ?? 0) : ticket.priority
  const nextAssignee = input?.assignee !== undefined
    ? cleanLine(input.assignee, MAX_FIELD, "Assignee", false) : ticket.assignee
  const nextProject = input?.project !== undefined
    ? cleanLine(input.project, MAX_FIELD, "Project", false) : ticket.project

  let nextArchivedAt = ticket.archivedAt ?? null
  if (input?.archived !== undefined) {
    if (typeof input.archived !== "boolean") throw ticketError("Archived must be true or false")
    nextArchivedAt = input.archived ? (nextArchivedAt || iso) : null
  }

  let nextCycleId
  if (input?.cycleId !== undefined) {
    nextCycleId = cleanLine(input.cycleId, 64, "Cycle ID", false)
    if (nextCycleId) {
      const exists = await io.first("SELECT id FROM cycles WHERE id=?", nextCycleId)
      if (!exists) throw ticketError("Cycle not found", 404)
    }
  }
  let nextFolderId
  if (input?.folderId !== undefined) {
    nextFolderId = cleanLine(input.folderId, 64, "Folder ID", false)
    if (nextFolderId) {
      const exists = await io.first("SELECT id FROM folders WHERE id=?", nextFolderId)
      if (!exists) throw ticketError("Folder not found", 404)
    }
  }

  const history = Array.isArray(ticket.stateHistory) ? ticket.stateHistory.map(e => ({ ...e })) : []
  if (nextStatus !== ticket.status) {
    if (history.length && !history.at(-1).endedAt) history.at(-1).endedAt = iso
    history.push({ state: nextStatus, startedAt: iso })
  }

  const updated = {
    ...ticket,
    source: "leisure",
    title: nextTitle,
    description: nextDesc,
    status: nextStatus,
    priority: nextPriority,
    assignee: nextAssignee,
    project: nextProject,
    archivedAt: nextArchivedAt,
    stateHistory: history,
    updatedAt: iso,
  }

  await io.run(
    "UPDATE local_tickets SET status=?, archived=?, payload=?, updated_at=? WHERE uuid=?",
    nextStatus, nextArchivedAt ? 1 : 0, JSON.stringify(updated), iso, uuid,
  )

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

  return updated
}

export async function addLocalComment(db, input, now = Date.now()) {
  const io = adapter(db)
  const ref = input?.uuid || input?.id
  const { uuid, ticket } = await requireLocalTicket(io, ref)
  const body = cleanMarkdown(input?.body, MAX_COMMENT, "Comment", true)
  const author = cleanLine(input?.author, MAX_FIELD, "Author", false) || "Leisure user"
  const iso = new Date(now).toISOString()
  const comment = { id: globalThis.crypto.randomUUID(), author, body, createdAt: iso }
  const comments = [...(ticket.comments ?? []), comment]
  const updated = { ...ticket, source: "leisure", comments, updatedAt: iso }
  await io.run(
    "UPDATE local_tickets SET payload=?, updated_at=? WHERE uuid=?",
    JSON.stringify(updated), iso, uuid,
  )
  return { id: updated.id, uuid, comment, ticket: updated }
}

export async function deleteLocalTicket(db, ref) {
  const io = adapter(db)
  const { uuid, ticket } = await requireLocalTicket(io, ref)
  await io.run("DELETE FROM ticket_cycles WHERE uuid=?", uuid)
  await io.run("DELETE FROM ticket_folders WHERE uuid=?", uuid)
  await io.run("DELETE FROM ticket_tags WHERE uuid=?", uuid)
  await io.run("DELETE FROM local_tickets WHERE uuid=?", uuid)
  return { id: ticket.id, uuid, deleted: true }
}

export async function localIndexRows(db) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT number, uuid, status, archived FROM local_tickets ORDER BY number DESC")
  return rows.map(r => ({
    number: r.number,
    uuid: r.uuid,
    status: r.status,
    archived: r.archived,
    labels: "[]",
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
      "SELECT number, uuid, status, archived FROM local_tickets WHERE number=?", Number(exactNum))
    return rows.map(r => ({
      number: r.number,
      uuid: r.uuid,
      status: r.status,
      archived: r.archived,
      labels: "[]",
      source: "leisure",
    }))
  }

  const terms = [...new Set((trimmed.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []))]
  if (!terms.length) return []

  const rows = await safeAll(io,
    "SELECT number, uuid, status, archived, payload FROM local_tickets ORDER BY number DESC")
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
        labels: "[]",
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
       json_extract(payload,'$.updatedAt') AS updatedAt,
       json_extract(payload,'$.assignee') AS assignee
     FROM local_tickets
     WHERE uuid IN (SELECT value FROM json_each(?))`,
    JSON.stringify(uuids),
  )
  for (const row of rows) {
    byUuid.set(row.uuid, { ...row, labels: [], source: "leisure" })
  }
  return byUuid
}

export function mergeIndexRows(linearRows, localRows) {
  if (!localRows.length) return linearRows
  if (!linearRows.length) return localRows
  const merged = [
    ...localRows.map(r => ({ ...r, source: "leisure" })),
    ...linearRows.map(r => ({ ...r, source: r.source ?? "linear" })),
  ]
  merged.sort((a, b) =>
    b.number - a.number || (a.source === b.source ? 0 : a.source === "leisure" ? -1 : 1))
  return merged
}
