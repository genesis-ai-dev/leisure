// Shared organization logic for Cycles, Folders and unified Tags.
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { pageOf } from "./page.mjs"
import {
  addLocalComment, createLocalTicket, deleteLocalTicket, updateLocalTicket,
} from "./tickets.mjs"

export const COLORS = ["pine", "teal", "amber", "indigo", "coral", "plum", "sage", "slate"]
const DONE_STATUSES = new Set(["Deployed", "Done"])
const IN_PROGRESS_STATUSES = new Set([
  "Dispatched", "Fixed", "Ready for QA", "Awaiting Deployment",
])
const TERMINAL_STATUSES = new Set(["Deployed", "Done", "Canceled", "Duplicate"])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// eslint-disable-next-line no-control-regex -- Strip control characters from user input.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/gu

function orgError(message, status = 400) {
  const err = new Error(message)
  err.status = status
  return err
}

function cleanText(value, max, label, required = false) {
  if (value == null) {
    if (required) throw orgError(`${label} is required`)
    return ""
  }
  if (typeof value !== "string") throw orgError(`Invalid ${label.toLowerCase()}`)
  const text = value.replace(CONTROL_RE, " ").trim()
  if (required && !text) throw orgError(`${label} is required`)
  if (text.length > max) throw orgError(`${label} must be at most ${max} characters`)
  return text
}

function cleanDate(value, label) {
  if (typeof value !== "string" || !DATE_RE.test(value.trim())) {
    throw orgError(`${label} must use YYYY-MM-DD format`)
  }
  const date = value.trim()
  const parsed = Date.parse(date + "T00:00:00Z")
  if (!Number.isFinite(parsed) || !new Date(parsed).toISOString().startsWith(date)) {
    throw orgError(`Invalid ${label.toLowerCase()}`)
  }
  return date
}

function cleanColor(value, fallback) {
  if (value == null || value === "") return fallback
  if (typeof value !== "string" || !COLORS.includes(value)) {
    throw orgError(`Color must be one of: ${COLORS.join(", ")}`)
  }
  return value
}

export function cleanTagName(value) {
  if (typeof value !== "string") throw orgError("Tag name is required")
  const text = value.replace(CONTROL_RE, " ").replace(/\s+/gu, " ").trim()
  if (!text) throw orgError("Tag name is required")
  if (text.length > 48) throw orgError("Tag name must be at most 48 characters")
  return text
}

export function todayISO(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10)
}

export function cycleStatus(cycle, today = todayISO()) {
  if (today < cycle.startsAt) return "upcoming"
  if (today > cycle.endsAt) return "completed"
  return "active"
}

function formatCycleRow(row, today = todayISO()) {
  const cycle = {
    id: row.id,
    number: row.number,
    name: row.name,
    description: row.description ?? "",
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdAt: row.created_at,
  }
  return { ...cycle, status: cycleStatus(cycle, today) }
}

function formatFolderRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    color: row.color || "pine",
    createdAt: row.created_at,
  }
}

function formatTagRow(row) {
  return {
    name: row.name,
    color: row.color || "slate",
    createdAt: row.created_at,
  }
}

function adapter(db) {
  if (typeof db.batch === "function") {
    return {
      isD1: true,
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
      batchAll: async queries => {
        const results = await db.batch(queries.map(sql => db.prepare(sql)))
        return results.map(res => res.results ?? [])
      },
    }
  }
  return {
    isD1: false,
    all: async (sql, ...args) => db.prepare(sql).all(...args),
    first: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    run: async (sql, ...args) => db.prepare(sql).run(...args),
    batchAll: async queries => queries.map(sql => db.prepare(sql).all()),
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

function sortCycles(cycles) {
  const rank = { active: 0, upcoming: 1, completed: 2 }
  return [...cycles].sort((a, b) => {
    const diff = rank[a.status] - rank[b.status]
    if (diff !== 0) return diff
    if (a.status === "upcoming") {
      return a.startsAt.localeCompare(b.startsAt) || a.number - b.number
    }
    return b.startsAt.localeCompare(a.startsAt) || b.number - a.number
  })
}

export async function listCycles(db, today = todayISO()) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT id,number,name,description,starts_at,ends_at,created_at FROM cycles")
  return sortCycles(rows.map(row => formatCycleRow(row, today)))
}

export function nextCycleFor(cycles, expiredCycle, today = todayISO()) {
  const eligible = cycles.filter(c => c.id !== expiredCycle.id && c.endsAt >= today)
  if (!eligible.length) return null
  const chrono = (a, b) =>
    a.startsAt.localeCompare(b.startsAt) ||
    a.endsAt.localeCompare(b.endsAt) ||
    a.number - b.number
  const active = eligible.filter(c => c.status === "active").sort(chrono)
  const upcoming = eligible.filter(c => c.status === "upcoming").sort(chrono)
  return active.find(c => c.startsAt >= expiredCycle.endsAt)
    ?? active.find(c => c.startsAt > expiredCycle.startsAt)
    ?? active[0]
    ?? upcoming.find(c => c.startsAt >= expiredCycle.endsAt)
    ?? upcoming[0]
    ?? null
}

export async function planExpiredRollover(db, now = Date.now()) {
  const io = adapter(db)
  const today = todayISO(now)
  const rows = await safeAll(io,
    "SELECT id,number,name,description,starts_at,ends_at,created_at FROM cycles")
  if (!rows.length) return { moves: [], rollovers: [] }
  const cycles = rows.map(row => formatCycleRow(row, today))
  const expired = cycles
    .filter(c => c.status === "completed")
    .sort((a, b) => a.endsAt.localeCompare(b.endsAt) || a.number - b.number)
  const targetBySource = new Map()
  for (const cycle of expired) {
    const target = nextCycleFor(cycles, cycle, today)
    if (target) targetBySource.set(cycle.id, { from: cycle, to: target })
  }
  if (!targetBySource.size) return { moves: [], rollovers: [] }
  const linearAssigned = await safeAll(io,
    `SELECT tc.uuid, tc.cycle_id, t.status, t.archived
     FROM ticket_cycles tc
     JOIN tickets t ON t.uuid = tc.uuid
     WHERE t.snapshot = (SELECT digest FROM current_snapshot WHERE singleton = 1)`)
  const localAssigned = await safeAll(io,
    `SELECT tc.uuid, tc.cycle_id, lt.status, lt.archived
     FROM ticket_cycles tc
     JOIN local_tickets lt ON lt.uuid = tc.uuid`)
  const localUuids = new Set(localAssigned.map(r => r.uuid))
  const assigned = [
    ...localAssigned,
    ...linearAssigned.filter(r => !localUuids.has(r.uuid)),
  ]
  const moves = []
  const summary = new Map()
  for (const row of assigned) {
    const pair = targetBySource.get(row.cycle_id)
    if (!pair || row.archived || TERMINAL_STATUSES.has(row.status)) continue
    moves.push({ uuid: row.uuid, fromId: pair.from.id, toId: pair.to.id })
    let entry = summary.get(pair.from.id)
    if (!entry) {
      entry = {
        fromId: pair.from.id,
        fromNumber: pair.from.number,
        fromName: pair.from.name,
        toId: pair.to.id,
        toNumber: pair.to.number,
        toName: pair.to.name,
        moved: 0,
      }
      summary.set(pair.from.id, entry)
    }
    entry.moved++
  }
  return { moves, rollovers: [...summary.values()] }
}

export async function rolloverExpiredCycles(db, now = Date.now()) {
  const plan = await planExpiredRollover(db, now)
  if (!plan.moves.length) return { moved: 0, rollovers: [] }
  const io = adapter(db)
  const assignedAt = new Date(now).toISOString()
  for (const move of plan.moves) {
    await io.run(
      "INSERT OR REPLACE INTO ticket_cycles (uuid, cycle_id, assigned_at) VALUES (?,?,?)",
      move.uuid, move.toId, assignedAt,
    )
  }
  return { moved: plan.moves.length, rollovers: plan.rollovers }
}

export async function createCycle(db, input, now = Date.now()) {
  const io = adapter(db)
  const startsAt = cleanDate(input?.startsAt, "Start date")
  const endsAt = cleanDate(input?.endsAt, "End date")
  if (endsAt < startsAt) throw orgError("End date must be on or after start date")
  const description = cleanText(input?.description, 500, "Description", false)
  const next = await io.first("SELECT COALESCE(MAX(number),0)+1 AS n FROM cycles")
  const number = Number(next?.n ?? 1)
  const name = cleanText(input?.name, 80, "Cycle name", false) || `Cycle ${number}`
  const id = globalThis.crypto.randomUUID()
  const createdAt = new Date(now).toISOString()
  await io.run(
    "INSERT INTO cycles (id,number,name,description,starts_at,ends_at,created_at) VALUES (?,?,?,?,?,?,?)",
    id, number, name, description, startsAt, endsAt, createdAt,
  )
  const rollover = await rolloverExpiredCycles(db, now)
  const cycle = formatCycleRow(
    { id, number, name, description, starts_at: startsAt, ends_at: endsAt, created_at: createdAt },
    todayISO(now),
  )
  return rollover.moved ? { ...cycle, rolledOver: rollover.moved, rollovers: rollover.rollovers } : cycle
}

export async function updateCycle(db, input, now = Date.now()) {
  const io = adapter(db)
  const id = cleanText(input?.id, 64, "Cycle ID", true)
  const existing = await io.first(
    "SELECT id,number,name,description,starts_at,ends_at,created_at FROM cycles WHERE id=?", id)
  if (!existing) throw orgError("Cycle not found", 404)
  const name = input?.name !== undefined
    ? cleanText(input.name, 80, "Cycle name", true) : existing.name
  const description = input?.description !== undefined
    ? cleanText(input.description, 500, "Description", false) : existing.description
  const startsAt = input?.startsAt !== undefined
    ? cleanDate(input.startsAt, "Start date") : existing.starts_at
  const endsAt = input?.endsAt !== undefined
    ? cleanDate(input.endsAt, "End date") : existing.ends_at
  if (endsAt < startsAt) throw orgError("End date must be on or after start date")
  await io.run(
    "UPDATE cycles SET name=?, description=?, starts_at=?, ends_at=? WHERE id=?",
    name, description, startsAt, endsAt, id,
  )
  const rollover = await rolloverExpiredCycles(db, now)
  const cycle = formatCycleRow(
    { ...existing, name, description, starts_at: startsAt, ends_at: endsAt },
    todayISO(now),
  )
  return rollover.moved ? { ...cycle, rolledOver: rollover.moved, rollovers: rollover.rollovers } : cycle
}

export async function deleteCycle(db, id) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Cycle ID", true)
  const existing = await io.first("SELECT id FROM cycles WHERE id=?", cleanId)
  if (!existing) throw orgError("Cycle not found", 404)
  await io.run("DELETE FROM ticket_cycles WHERE cycle_id=?", cleanId)
  await io.run("DELETE FROM cycles WHERE id=?", cleanId)
  return { id: cleanId, deleted: true }
}

export async function rolloverCycle(db, { fromId, toId }, now = Date.now()) {
  const io = adapter(db)
  const sourceId = cleanText(fromId, 64, "Source cycle", true)
  const targetId = cleanText(toId, 64, "Target cycle", true)
  if (sourceId === targetId) throw orgError("Choose a different target cycle")
  const [source, target] = await Promise.all([
    io.first("SELECT id FROM cycles WHERE id=?", sourceId),
    io.first("SELECT id FROM cycles WHERE id=?", targetId),
  ])
  if (!source) throw orgError("Source cycle not found", 404)
  if (!target) throw orgError("Target cycle not found", 404)
  const linearRows = await safeAll(io,
    `SELECT tc.uuid, t.status, t.archived
     FROM ticket_cycles tc
     JOIN tickets t ON t.uuid = tc.uuid
     WHERE tc.cycle_id = ?
       AND t.snapshot = (SELECT digest FROM current_snapshot WHERE singleton = 1)`,
    sourceId,
  )
  const localRows = await safeAll(io,
    `SELECT tc.uuid, lt.status, lt.archived
     FROM ticket_cycles tc
     JOIN local_tickets lt ON lt.uuid = tc.uuid
     WHERE tc.cycle_id = ?`,
    sourceId,
  )
  const rows = [...linearRows, ...localRows]
  const incomplete = rows.filter(row => !row.archived && !TERMINAL_STATUSES.has(row.status))
  const assignedAt = new Date(now).toISOString()
  for (const row of incomplete) {
    await io.run(
      "INSERT OR REPLACE INTO ticket_cycles (uuid, cycle_id, assigned_at) VALUES (?,?,?)",
      row.uuid, targetId, assignedAt,
    )
  }
  return { fromId: sourceId, toId: targetId, moved: incomplete.length }
}

export async function listFolders(db) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT id,name,description,color,created_at FROM folders ORDER BY name COLLATE NOCASE ASC")
  return rows.map(formatFolderRow)
}

export async function createFolder(db, input, now = Date.now()) {
  const io = adapter(db)
  const name = cleanText(input?.name, 80, "Folder name", true)
  const description = cleanText(input?.description, 500, "Description", false)
  const color = cleanColor(input?.color, "pine")
  const clash = await io.first("SELECT id FROM folders WHERE name=? COLLATE NOCASE", name)
  if (clash) throw orgError("A folder with that name already exists", 409)
  const id = globalThis.crypto.randomUUID()
  const createdAt = new Date(now).toISOString()
  await io.run(
    "INSERT INTO folders (id,name,description,color,created_at) VALUES (?,?,?,?,?)",
    id, name, description, color, createdAt,
  )
  return formatFolderRow({ id, name, description, color, created_at: createdAt })
}

export async function updateFolder(db, input) {
  const io = adapter(db)
  const id = cleanText(input?.id, 64, "Folder ID", true)
  const existing = await io.first(
    "SELECT id,name,description,color,created_at FROM folders WHERE id=?", id)
  if (!existing) throw orgError("Folder not found", 404)
  const name = input?.name !== undefined
    ? cleanText(input.name, 80, "Folder name", true) : existing.name
  const description = input?.description !== undefined
    ? cleanText(input.description, 500, "Description", false) : existing.description
  const color = input?.color !== undefined
    ? cleanColor(input.color, existing.color) : existing.color
  const clash = await io.first(
    "SELECT id FROM folders WHERE name=? COLLATE NOCASE AND id<>?", name, id)
  if (clash) throw orgError("A folder with that name already exists", 409)
  await io.run(
    "UPDATE folders SET name=?, description=?, color=? WHERE id=?",
    name, description, color, id,
  )
  return formatFolderRow({ ...existing, name, description, color })
}

export async function deleteFolder(db, id) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Folder ID", true)
  const existing = await io.first("SELECT id FROM folders WHERE id=?", cleanId)
  if (!existing) throw orgError("Folder not found", 404)
  await io.run("DELETE FROM ticket_folders WHERE folder_id=?", cleanId)
  await io.run("DELETE FROM folders WHERE id=?", cleanId)
  return { id: cleanId, deleted: true }
}

export async function listCustomTags(db) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT name,color,created_at FROM tags ORDER BY name COLLATE NOCASE ASC")
  return rows.map(formatTagRow)
}

export async function createTag(db, input, now = Date.now()) {
  const io = adapter(db)
  const name = cleanTagName(input?.name)
  const color = cleanColor(input?.color, "slate")
  const clash = await io.first("SELECT name FROM tags WHERE name=? COLLATE NOCASE", name)
  if (clash) throw orgError("A tag with that name already exists", 409)
  const createdAt = new Date(now).toISOString()
  await io.run("INSERT INTO tags (name,color,created_at) VALUES (?,?,?)", name, color, createdAt)
  return formatTagRow({ name, color, created_at: createdAt })
}

export async function updateTag(db, input, now = Date.now()) {
  const io = adapter(db)
  const name = cleanTagName(input?.name)
  const existing = await io.first(
    "SELECT name,color,created_at FROM tags WHERE name=? COLLATE NOCASE", name)
  if (!existing) {
    if (input?.newName !== undefined && cleanTagName(input.newName).toLowerCase() !== name.toLowerCase()) {
      throw orgError("Tag not found", 404)
    }
    const ticketRows = await safeAll(io,
      "SELECT json_extract(payload,'$.labels') AS labels FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)")
    let linearName = null
    for (const row of ticketRows) {
      for (const label of parseLabels(row.labels)) {
        if (typeof label === "string" && label.trim().toLowerCase() === name.toLowerCase()) {
          linearName = label.trim()
          break
        }
      }
      if (linearName) break
    }
    if (!linearName) throw orgError("Tag not found", 404)
    const color = cleanColor(input?.color, "slate")
    const createdAt = new Date(now).toISOString()
    await io.run("INSERT INTO tags (name,color,created_at) VALUES (?,?,?)", linearName, color, createdAt)
    return formatTagRow({ name: linearName, color, created_at: createdAt })
  }
  const nextName = input?.newName !== undefined ? cleanTagName(input.newName) : existing.name
  const color = input?.color !== undefined
    ? cleanColor(input.color, existing.color) : existing.color
  const renamed = nextName.toLowerCase() !== existing.name.toLowerCase()
  if (renamed) {
    const clash = await io.first("SELECT name FROM tags WHERE name=? COLLATE NOCASE", nextName)
    if (clash) throw orgError("A tag with that name already exists", 409)
  }
  await io.run("UPDATE tags SET name=?, color=? WHERE name=? COLLATE NOCASE",
    nextName, color, existing.name)
  if (renamed) {
    await io.run("UPDATE OR IGNORE ticket_tags SET tag=? WHERE tag=? COLLATE NOCASE",
      nextName, existing.name)
    await io.run("DELETE FROM ticket_tags WHERE tag=? COLLATE NOCASE", existing.name)
  } else {
    await io.run("UPDATE ticket_tags SET tag=? WHERE tag=? COLLATE NOCASE",
      nextName, existing.name)
  }
  return formatTagRow({ ...existing, name: nextName, color })
}

export async function deleteTag(db, name) {
  const io = adapter(db)
  const cleanName = cleanTagName(name)
  const existing = await io.first("SELECT name FROM tags WHERE name=? COLLATE NOCASE", cleanName)
  const used = await io.first("SELECT tag FROM ticket_tags WHERE tag=? COLLATE NOCASE", cleanName)
  if (!existing && !used) throw orgError("Tag not found", 404)
  await io.run("DELETE FROM ticket_tags WHERE tag=? COLLATE NOCASE", cleanName)
  await io.run("DELETE FROM tags WHERE name=? COLLATE NOCASE", cleanName)
  return { name: existing?.name ?? cleanName, deleted: true }
}

export async function resolveTicketUuid(db, ref) {
  if (typeof ref !== "string" || !ref.trim()) throw orgError("Ticket ID is required")
  const io = adapter(db)
  const raw = ref.trim()
  const number = /^(?:AQU-)?([1-9]\d{0,9})$/i.exec(raw)?.[1]
  const localRows = number
    ? await safeAll(io, "SELECT uuid FROM local_tickets WHERE number=?", Number(number))
    : await safeAll(io, "SELECT uuid FROM local_tickets WHERE uuid=?", raw.toLowerCase())
  if (localRows[0]) return localRows[0].uuid
  const lookup = "SELECT uuid FROM tickets WHERE snapshot=" +
    "(SELECT digest FROM current_snapshot WHERE singleton=1) AND "
  const row = number
    ? await io.first(lookup + "number=?", Number(number))
    : await io.first(lookup + "uuid=?", raw.toLowerCase())
  if (!row) throw orgError("No such ticket", 404)
  return row.uuid
}

export async function setTicketCycle(db, ref, cycleId, now = Date.now()) {
  const io = adapter(db)
  const uuid = await resolveTicketUuid(db, ref)
  if (cycleId == null || cycleId === "") {
    await io.run("DELETE FROM ticket_cycles WHERE uuid=?", uuid)
    return { uuid, cycleId: null }
  }
  const cleanId = cleanText(cycleId, 64, "Cycle ID", true)
  const exists = await io.first("SELECT id FROM cycles WHERE id=?", cleanId)
  if (!exists) throw orgError("Cycle not found", 404)
  await io.run(
    "INSERT OR REPLACE INTO ticket_cycles (uuid, cycle_id, assigned_at) VALUES (?,?,?)",
    uuid, cleanId, new Date(now).toISOString(),
  )
  return { uuid, cycleId: cleanId }
}

export async function setTicketFolder(db, ref, folderId, now = Date.now()) {
  const io = adapter(db)
  const uuid = await resolveTicketUuid(db, ref)
  if (folderId == null || folderId === "") {
    await io.run("DELETE FROM ticket_folders WHERE uuid=?", uuid)
    return { uuid, folderId: null }
  }
  const cleanId = cleanText(folderId, 64, "Folder ID", true)
  const exists = await io.first("SELECT id FROM folders WHERE id=?", cleanId)
  if (!exists) throw orgError("Folder not found", 404)
  await io.run(
    "INSERT OR REPLACE INTO ticket_folders (uuid, folder_id, assigned_at) VALUES (?,?,?)",
    uuid, cleanId, new Date(now).toISOString(),
  )
  return { uuid, folderId: cleanId }
}

export async function addTicketTag(db, ref, tagName, color, now = Date.now()) {
  const io = adapter(db)
  const uuid = await resolveTicketUuid(db, ref)
  const cleaned = cleanTagName(tagName)
  const existing = await io.first("SELECT name,color FROM tags WHERE name=? COLLATE NOCASE", cleaned)
  const timestamp = new Date(now).toISOString()
  let canonical = existing?.name
  if (!canonical) {
    const resolvedColor = cleanColor(color, "slate")
    await io.run("INSERT OR IGNORE INTO tags (name,color,created_at) VALUES (?,?,?)",
      cleaned, resolvedColor, timestamp)
    canonical = cleaned
  }
  await io.run(
    "INSERT OR IGNORE INTO ticket_tags (uuid, tag, assigned_at) VALUES (?,?,?)",
    uuid, canonical, timestamp,
  )
  return { uuid, tag: canonical }
}

export async function removeTicketTag(db, ref, tagName, now = Date.now()) {
  const io = adapter(db)
  const uuid = await resolveTicketUuid(db, ref)
  const cleaned = cleanTagName(tagName)
  const local = await safeAll(io, "SELECT uuid FROM local_tickets WHERE uuid=?", uuid)
  if (!local.length) {
    const mirrored = await io.first(
      "SELECT json_extract(payload,'$.labels') AS labels FROM tickets WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1) AND uuid=?",
      uuid,
    )
    const labels = parseLabels(mirrored?.labels)
    const hasMirroredLabel = labels.some(
      label => typeof label === "string" && label.trim().toLowerCase() === cleaned.toLowerCase(),
    )
    if (hasMirroredLabel) {
      await updateLocalTicket(db, { uuid, removeTags: [cleaned] }, now)
      return { uuid, tag: cleaned, removed: true }
    }
  }
  await io.run("DELETE FROM ticket_tags WHERE uuid=? AND tag=? COLLATE NOCASE", uuid, cleaned)
  return { uuid, tag: cleaned, removed: true }
}

export async function loadOrgState(db, today = todayISO()) {
  const io = adapter(db)
  const queries = [
    "SELECT id,number,name,description,starts_at,ends_at,created_at FROM cycles",
    "SELECT id,name,description,color,created_at FROM folders ORDER BY name COLLATE NOCASE ASC",
    "SELECT name,color,created_at FROM tags ORDER BY name COLLATE NOCASE ASC",
    "SELECT uuid,cycle_id FROM ticket_cycles",
    "SELECT uuid,folder_id FROM ticket_folders",
    "SELECT uuid,tag FROM ticket_tags",
  ]
  let loaded
  try {
    loaded = await io.batchAll(queries)
  } catch (err) {
    if (!/no such table/i.test(err?.message ?? "")) throw err
    loaded = await Promise.all(queries.map(sql => safeAll(io, sql)))
  }
  const [cyclesRaw, foldersRaw, tagsRaw, tcRaw, tfRaw, ttRaw] = loaded
  const cycles = sortCycles(cyclesRaw.map(row => formatCycleRow(row, today)))
  const folders = foldersRaw.map(formatFolderRow)
  const tags = tagsRaw.map(formatTagRow)
  const cycleById = new Map(cycles.map(c => [c.id, c]))
  const folderById = new Map(folders.map(f => [f.id, f]))
  const tagByKey = new Map(tags.map(t => [t.name.toLowerCase(), t]))
  const ticketCycle = new Map()
  for (const row of tcRaw) {
    if (cycleById.has(row.cycle_id)) ticketCycle.set(row.uuid, row.cycle_id)
  }
  const ticketFolder = new Map()
  for (const row of tfRaw) {
    if (folderById.has(row.folder_id)) ticketFolder.set(row.uuid, row.folder_id)
  }
  const ticketTags = new Map()
  for (const row of ttRaw) {
    let list = ticketTags.get(row.uuid)
    if (!list) {
      list = []
      ticketTags.set(row.uuid, list)
    }
    list.push(row.tag)
  }
  return { cycles, folders, tags, cycleById, folderById, tagByKey, ticketCycle, ticketFolder, ticketTags }
}

export function effectiveTags(linearLabels, customTags, tagByKey) {
  const merged = new Map()
  for (const raw of linearLabels ?? []) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const name = raw.trim()
    const key = name.toLowerCase()
    const meta = tagByKey.get(key)
    merged.set(key, { name: meta?.name ?? name, color: meta?.color ?? "slate", source: "linear" })
  }
  for (const raw of customTags ?? []) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const name = raw.trim()
    const key = name.toLowerCase()
    const meta = tagByKey.get(key)
    const prev = merged.get(key)
    merged.set(key, {
      name: meta?.name ?? prev?.name ?? name,
      color: meta?.color ?? prev?.color ?? "slate",
      source: prev ? "both" : "custom",
    })
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
}

export function enrichTicket(ticket, org) {
  const cycleId = org.ticketCycle.get(ticket.uuid) ?? null
  const folderId = org.ticketFolder.get(ticket.uuid) ?? null
  const cycle = cycleId ? org.cycleById.get(cycleId) ?? null : null
  const folder = folderId ? org.folderById.get(folderId) ?? null : null
  const tags = effectiveTags(ticket.labels, org.ticketTags.get(ticket.uuid), org.tagByKey)
  return { ...ticket, cycle, folder, tags }
}

export function summarizeRow(row, org) {
  const cycleId = org.ticketCycle.get(row.uuid) ?? null
  const folderId = org.ticketFolder.get(row.uuid) ?? null
  const cycle = cycleId ? org.cycleById.get(cycleId) : null
  const folder = folderId ? org.folderById.get(folderId) : null
  const tags = effectiveTags(row.labels, org.ticketTags.get(row.uuid), org.tagByKey)
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    archivedAt: row.archivedAt,
    updatedAt: row.updatedAt,
    assignee: row.assignee,
    ...(row.source === "leisure" ? { source: "leisure" } : {}),
    cycleId,
    cycleNumber: cycle?.number ?? null,
    cycleName: cycle?.name ?? null,
    folderId,
    folderName: folder?.name ?? null,
    folderColor: folder?.color ?? null,
    tags,
  }
}

export function parseLabels(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

export function normalizeTagFilter(tags) {
  if (tags == null) return []
  if (!Array.isArray(tags)) throw orgError("Tags filter must be an array")
  if (tags.length > 20) throw orgError("Filter by at most 20 tags")
  const seen = new Set(), result = []
  for (const tag of tags) {
    const clean = cleanTagName(tag)
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      result.push(key)
    }
  }
  return result
}

export function filterAndPage(items, org, {
  lane = "All tickets", cycleId = "", folderId = "", tags = [], tagMode = "all", offset = 0,
} = {}) {
  if (typeof cycleId !== "string" || cycleId.length > 64) throw orgError("Invalid cycle filter")
  if (typeof folderId !== "string" || folderId.length > 64) throw orgError("Invalid folder filter")
  if (!["all", "any"].includes(tagMode)) throw orgError("Invalid tag filter mode")
  const tagKeys = normalizeTagFilter(tags)

  const cycleStats = new Map(org.cycles.map(c => [c.id, { total: 0, completed: 0, inProgress: 0, incomplete: 0 }]))
  const folderCounts = new Map(org.folders.map(f => [f.id, 0]))
  const tagCounts = new Map(org.tags.map(t => [t.name.toLowerCase(), {
    name: t.name, color: t.color, count: 0, defined: true, linearCount: 0, customCount: 0,
  }]))
  let unassignedCycle = 0, unassignedFolder = 0

  const matched = []
  for (const item of items) {
    const itemCycle = org.ticketCycle.get(item.uuid) ?? null
    const itemFolder = org.ticketFolder.get(item.uuid) ?? null
    const labels = parseLabels(item.labels)
    const itemTags = effectiveTags(labels, org.ticketTags.get(item.uuid), org.tagByKey)

    if (itemCycle) {
      const stats = cycleStats.get(itemCycle)
      if (stats) {
        stats.total++
        if (!item.archived && DONE_STATUSES.has(item.status)) stats.completed++
        else if (!item.archived && IN_PROGRESS_STATUSES.has(item.status)) stats.inProgress++
        if (!item.archived && !TERMINAL_STATUSES.has(item.status)) stats.incomplete++
      }
    } else unassignedCycle++

    if (itemFolder) {
      folderCounts.set(itemFolder, (folderCounts.get(itemFolder) ?? 0) + 1)
    } else unassignedFolder++

    for (const tag of itemTags) {
      const key = tag.name.toLowerCase()
      let entry = tagCounts.get(key)
      if (!entry) {
        entry = {
          name: tag.name, color: tag.color, count: 0,
          defined: false, linearCount: 0, customCount: 0,
        }
        tagCounts.set(key, entry)
      }
      entry.count++
      if (tag.source === "linear" || tag.source === "both") entry.linearCount++
      if (tag.source === "custom" || tag.source === "both") entry.customCount++
    }

    if (cycleId) {
      if (cycleId === "none" ? itemCycle !== null : itemCycle !== cycleId) continue
    }
    if (folderId) {
      if (folderId === "none" ? itemFolder !== null : itemFolder !== folderId) continue
    }
    if (tagKeys.length) {
      const present = new Set(itemTags.map(t => t.name.toLowerCase()))
      const ok = tagMode === "any"
        ? tagKeys.some(k => present.has(k))
        : tagKeys.every(k => present.has(k))
      if (!ok) continue
    }
    matched.push(item)
  }

  const page = pageOf(matched, lane, offset)
  const cycles = org.cycles.map(c => {
    const stats = cycleStats.get(c.id) ?? { total: 0, completed: 0, inProgress: 0, incomplete: 0 }
    return {
      ...c,
      ...stats,
      percent: stats.total ? Math.round((stats.completed / stats.total) * 100) : 0,
    }
  })
  const folders = org.folders.map(f => ({ ...f, count: folderCounts.get(f.id) ?? 0 }))
  const tagList = [...tagCounts.values()].map(entry => {
    const source = entry.linearCount > 0 && entry.customCount > 0 ? "both"
      : entry.linearCount > 0 ? "linear" : "custom"
    return {
      name: entry.name,
      color: entry.color,
      count: entry.count,
      custom: source !== "linear",
      defined: entry.defined,
      source,
    }
  }).sort((a, b) =>
    b.count - a.count || a.name.localeCompare(b.name, "en", { sensitivity: "base" }))

  return {
    ...page,
    cycles,
    folders,
    tags: tagList,
    unassigned: { cycle: unassignedCycle, folder: unassignedFolder },
  }
}

export function findCycle(cycles, ref) {
  if (typeof ref !== "string" || !ref.trim()) throw orgError("Cycle reference is required")
  const raw = ref.trim()
  const num = /^(?:cycle\s+)?([1-9]\d*)$/i.exec(raw)?.[1]
  const found = cycles.find(c =>
    c.id === raw ||
    (num && c.number === Number(num)) ||
    c.name.toLowerCase() === raw.toLowerCase())
  if (!found) throw orgError(`Cycle not found: ${ref}`, 404)
  return found
}

export function findFolder(folders, ref) {
  if (typeof ref !== "string" || !ref.trim()) throw orgError("Folder reference is required")
  const raw = ref.trim()
  const found = folders.find(f =>
    f.id === raw || f.name.toLowerCase() === raw.toLowerCase())
  if (!found) throw orgError(`Folder not found: ${ref}`, 404)
  return found
}

export async function handleOrgAction(db, path, data) {
  const action = data?.action
  switch (path) {
    case "/cycles":
      switch (action) {
        case "create": return await createCycle(db, data)
        case "update": return await updateCycle(db, data)
        case "delete": return await deleteCycle(db, data.id)
        case "rollover": return await rolloverCycle(db, data)
        case "rollover-expired": return await rolloverExpiredCycles(db)
        default: throw orgError("Unknown cycle action")
      }
    case "/folders":
      switch (action) {
        case "create": return await createFolder(db, data)
        case "update": return await updateFolder(db, data)
        case "delete": return await deleteFolder(db, data.id)
        default: throw orgError("Unknown folder action")
      }
    case "/tags":
      switch (action) {
        case "create": return await createTag(db, data)
        case "update": return await updateTag(db, data)
        case "delete": return await deleteTag(db, data.name)
        default: throw orgError("Unknown tag action")
      }
    case "/ticket":
      switch (action) {
        case "create": return await createLocalTicket(db, data)
        case "update": return await updateLocalTicket(db, data)
        case "delete": return await deleteLocalTicket(db, data.uuid || data.id)
        case "comment": return await addLocalComment(db, data)
        case "set-cycle": return await setTicketCycle(db, data.id, data.cycleId)
        case "set-folder": return await setTicketFolder(db, data.id, data.folderId)
        case "add-tag": return await addTicketTag(db, data.id, data.tag, data.color)
        case "remove-tag": return await removeTicketTag(db, data.id, data.tag)
        default: throw orgError("Unknown ticket action")
      }
    default:
      throw orgError("Unknown route", 404)
  }
}
