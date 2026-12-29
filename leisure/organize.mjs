// Shared organization logic for Statuses, People, Cycles, Folders, unified Tags and Clusters.
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { DEFAULT_STATUSES, normalizeStatusName, pageOf } from "./page.mjs"
import { deleteTicketAttachment, formatAttachmentRow } from "./attachments.mjs"
import {
  findCluster, formatClusterMeta, formatClusterRow, handleClusterAction, syncClusters,
} from "./clusters.mjs"
import {
  addLocalComment, createLocalTicket, deleteLocalTicket, updateLocalTicket,
} from "./tickets.mjs"

export { findCluster }

export const COLORS = ["pine", "teal", "amber", "indigo", "coral", "plum", "sage", "slate"]
export const STATUS_CATEGORIES = ["triage", "backlog", "todo", "in_progress", "done", "canceled"]
const DEFAULT_CATEGORY_BY_NAME = new Map(
  DEFAULT_STATUSES.map(s => [s.name.toLowerCase(), s.category]),
)
const CATEGORY_DEFAULT_COLOR = {
  triage: "slate",
  backlog: "slate",
  todo: "slate",
  in_progress: "amber",
  done: "pine",
  canceled: "slate",
}
const RESERVED_STATUS_NAMES = new Set(["all tickets", "archived"])
const RESERVED_USERNAMES = new Set(["none", "unassigned"])
const DATA_AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/
const MAX_AVATAR_DATA = 64000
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

export function cleanStatusName(value) {
  if (typeof value !== "string") throw orgError("Status name is required")
  const text = value.replace(CONTROL_RE, " ").replace(/\s+/gu, " ").trim()
  if (!text) throw orgError("Status name is required")
  if (text.length > 48) throw orgError("Status name must be at most 48 characters")
  if (RESERVED_STATUS_NAMES.has(text.toLowerCase())) {
    throw orgError(`"${text}" is reserved`)
  }
  return text
}

function cleanStatusCategory(value, fallback = "todo") {
  if (value == null || value === "") return fallback
  const normalized = typeof value === "string" && value.trim().toLowerCase() === "cancelled"
    ? "canceled"
    : value
  if (typeof normalized !== "string" || !STATUS_CATEGORIES.includes(normalized)) {
    throw orgError(`Category must be one of: ${STATUS_CATEGORIES.join(", ")}`)
  }
  return normalized
}

export function cleanUsername(value) {
  if (typeof value !== "string") throw orgError("Username is required")
  const text = value.replace(CONTROL_RE, " ").replace(/\s+/gu, " ").trim().replace(/^@+/u, "").trim()
  if (!text) throw orgError("Username is required")
  if (text.length > 48) throw orgError("Username must be at most 48 characters")
  if (RESERVED_USERNAMES.has(text.toLowerCase())) {
    throw orgError(`"${text}" is reserved`)
  }
  return text
}

function cleanEmail(value) {
  if (value == null || value === "") return ""
  if (typeof value !== "string") throw orgError("Invalid email")
  const text = value.replace(CONTROL_RE, "").trim()
  if (!text) return ""
  if (text.length > 120) throw orgError("Email must be at most 120 characters")
  if (/\s/u.test(text)) throw orgError("Email must not contain spaces")
  return text
}

function cleanAvatar(value) {
  if (value == null || value === "") return ""
  if (typeof value !== "string") throw orgError("Invalid avatar")
  const text = value.trim()
  if (!text) return ""
  if (text.startsWith("data:")) {
    if (text.length > MAX_AVATAR_DATA || !DATA_AVATAR_RE.test(text)) {
      throw orgError("Avatar image must be a PNG, JPEG, or WebP upload under 48 KB")
    }
    return text
  }
  if (text.length > 2048) throw orgError("Avatar URL must be at most 2048 characters")
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw orgError("Avatar must be an uploaded image or an https:// URL")
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw orgError("Avatar URL must use https:// without credentials")
  }
  return parsed.href
}

function statusCategoryFor(name, statusByKey) {
  const key = String(name ?? "").toLowerCase()
  const hit = statusByKey?.get(key)?.category ?? DEFAULT_CATEGORY_BY_NAME.get(key)
  if (hit) return hit
  if (key === "canceled") return statusByKey?.get("cancelled")?.category ?? "canceled"
  if (key === "cancelled") return statusByKey?.get("canceled")?.category ?? "canceled"
  return null
}

function isDoneStatus(name, statusByKey) {
  return statusCategoryFor(name, statusByKey) === "done"
}

function isInProgressStatus(name, statusByKey) {
  return statusCategoryFor(name, statusByKey) === "in_progress"
}

function isTerminalStatus(name, statusByKey) {
  const cat = statusCategoryFor(name, statusByKey)
  return cat === "done" || cat === "canceled"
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

function formatStatusRow(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category || "todo",
    color: row.color || CATEGORY_DEFAULT_COLOR[row.category] || "slate",
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
  }
}

function formatPersonRow(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name ?? "",
    email: row.email ?? "",
    avatar: row.avatar ?? "",
    color: row.color || "pine",
    createdAt: row.created_at ?? null,
  }
}

async function loadStatusMap(io) {
  const rows = await safeAll(io,
    "SELECT id,name,category,color,position,created_at FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC")
  const list = rows.length ? rows.map(formatStatusRow) : DEFAULT_STATUSES.map(s => ({ ...s, createdAt: null }))
  return new Map(list.map(s => [s.name.toLowerCase(), s]))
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
      batchRun: async statements => {
        if (!statements.length) return []
        return await db.batch(statements.map(([sql, ...args]) => {
          const stmt = db.prepare(sql)
          return args.length ? stmt.bind(...args) : stmt
        }))
      },
    }
  }
  return {
    isD1: false,
    all: async (sql, ...args) => db.prepare(sql).all(...args),
    first: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    run: async (sql, ...args) => db.prepare(sql).run(...args),
    batchAll: async queries => queries.map(sql => db.prepare(sql).all()),
    batchRun: async statements => statements.map(([sql, ...args]) => db.prepare(sql).run(...args)),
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

async function finishClusterSync(db, now, scheduleClusterSync) {
  if (typeof scheduleClusterSync === "function") {
    scheduleClusterSync(() => syncClusters(db, { now }))
    return
  }
  await syncClusters(db, { now })
}

export function hasPotentialExpiredRollover(org, today = todayISO()) {
  if (!org?.cycles?.length || !org?.ticketCycle?.size) return false
  const expiredWithTarget = new Set()
  for (const cycle of org.cycles) {
    if (cycle.status === "completed" && nextCycleFor(org.cycles, cycle, today)) {
      expiredWithTarget.add(cycle.id)
    }
  }
  if (!expiredWithTarget.size) return false
  for (const cycleId of org.ticketCycle.values()) {
    if (expiredWithTarget.has(cycleId)) return true
  }
  return false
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
  const queries = [
    `SELECT tc.uuid, tc.cycle_id, t.status, t.archived
     FROM ticket_cycles tc
     JOIN tickets t ON t.uuid = tc.uuid
     WHERE t.snapshot = (SELECT digest FROM current_snapshot WHERE singleton = 1)`,
    `SELECT tc.uuid, tc.cycle_id, lt.status, lt.archived
     FROM ticket_cycles tc
     JOIN local_tickets lt ON lt.uuid = tc.uuid`,
    "SELECT id,name,category,color,position,created_at FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC",
  ]
  let loaded
  try {
    loaded = await io.batchAll(queries)
  } catch (err) {
    if (!/no such table/i.test(err?.message ?? "")) throw err
    loaded = await Promise.all(queries.map(sql => safeAll(io, sql)))
  }
  const [linearAssigned, localAssigned, statusRows] = loaded
  const localUuids = new Set(localAssigned.map(r => r.uuid))
  const assigned = [
    ...localAssigned,
    ...linearAssigned.filter(r => !localUuids.has(r.uuid)),
  ]
  const statusList = statusRows.length
    ? statusRows.map(formatStatusRow)
    : DEFAULT_STATUSES.map(s => ({ ...s, createdAt: null }))
  const statusByKey = new Map(statusList.map(s => [s.name.toLowerCase(), s]))
  const moves = []
  const summary = new Map()
  for (const row of assigned) {
    const pair = targetBySource.get(row.cycle_id)
    if (!pair || row.archived || isTerminalStatus(row.status, statusByKey)) continue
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
  await io.batchRun(plan.moves.map(move => [
    "INSERT OR REPLACE INTO ticket_cycles (uuid, cycle_id, assigned_at) VALUES (?,?,?)",
    move.uuid, move.toId, assignedAt,
  ]))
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
  const statusByKey = await loadStatusMap(io)
  const rows = [...linearRows, ...localRows]
  const incomplete = rows.filter(row => !row.archived && !isTerminalStatus(row.status, statusByKey))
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

export async function updateFolder(db, input, now = Date.now(), { scheduleClusterSync } = {}) {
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
  if (name !== existing.name) {
    await finishClusterSync(db, now, scheduleClusterSync)
  }
  return formatFolderRow({ ...existing, name, description, color })
}

export async function deleteFolder(db, id, { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Folder ID", true)
  const existing = await io.first("SELECT id FROM folders WHERE id=?", cleanId)
  if (!existing) throw orgError("Folder not found", 404)
  await io.run("DELETE FROM ticket_folders WHERE folder_id=?", cleanId)
  await io.run("DELETE FROM folders WHERE id=?", cleanId)
  await finishClusterSync(db, Date.now(), scheduleClusterSync)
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

export async function updateTag(db, input, now = Date.now(), { scheduleClusterSync } = {}) {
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
    await finishClusterSync(db, now, scheduleClusterSync)
  } else {
    await io.run("UPDATE ticket_tags SET tag=? WHERE tag=? COLLATE NOCASE",
      nextName, existing.name)
  }
  return formatTagRow({ ...existing, name: nextName, color })
}

export async function deleteTag(db, name, { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const cleanName = cleanTagName(name)
  const existing = await io.first("SELECT name FROM tags WHERE name=? COLLATE NOCASE", cleanName)
  const used = await io.first("SELECT tag FROM ticket_tags WHERE tag=? COLLATE NOCASE", cleanName)
  if (!existing && !used) throw orgError("Tag not found", 404)
  await io.run("DELETE FROM ticket_tags WHERE tag=? COLLATE NOCASE", cleanName)
  await io.run("DELETE FROM tags WHERE name=? COLLATE NOCASE", cleanName)
  await finishClusterSync(db, Date.now(), scheduleClusterSync)
  return { name: existing?.name ?? cleanName, deleted: true }
}

async function ensureStatusesSeeded(io, now = Date.now()) {
  const countRow = await io.first("SELECT COUNT(*) AS n FROM statuses")
  if (Number(countRow?.n ?? 0) > 0) return
  const createdAt = new Date(now).toISOString()
  await io.batchRun(DEFAULT_STATUSES.map(s => [
    "INSERT OR IGNORE INTO statuses (id,name,category,color,position,created_at) VALUES (?,?,?,?,?,?)",
    s.id, s.name, s.category, s.color, s.position, createdAt,
  ]))
}

export async function listStatuses(db) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT id,name,category,color,position,created_at FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC")
  if (!rows.length) return DEFAULT_STATUSES.map(s => ({ ...s, createdAt: null }))
  return rows.map(formatStatusRow)
}

export async function createStatus(db, input, now = Date.now()) {
  const io = adapter(db)
  await ensureStatusesSeeded(io, now)
  const name = cleanStatusName(input?.name)
  const category = cleanStatusCategory(input?.category, "todo")
  const color = cleanColor(input?.color, CATEGORY_DEFAULT_COLOR[category] || "slate")
  const clash = await io.first("SELECT id FROM statuses WHERE name=? COLLATE NOCASE", name)
  if (clash) throw orgError("A status with that name already exists", 409)
  const nextPos = await io.first("SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM statuses")
  const position = Number.isInteger(input?.position) && input.position >= 0
    ? input.position : Number(nextPos?.pos ?? 0)
  const id = globalThis.crypto.randomUUID()
  const createdAt = new Date(now).toISOString()
  await io.run(
    "INSERT INTO statuses (id,name,category,color,position,created_at) VALUES (?,?,?,?,?,?)",
    id, name, category, color, position, createdAt,
  )
  return formatStatusRow({ id, name, category, color, position, created_at: createdAt })
}

export async function updateStatus(db, input, now = Date.now()) {
  const io = adapter(db)
  await ensureStatusesSeeded(io, now)
  const idRef = cleanText(input?.id, 64, "Status ID", false)
  const nameRef = cleanText(input?.originalName ?? (!idRef ? input?.name : ""), 48, "Status", false)
  const existing = idRef
    ? await io.first("SELECT id,name,category,color,position,created_at FROM statuses WHERE id=?", idRef)
    : nameRef
      ? await io.first("SELECT id,name,category,color,position,created_at FROM statuses WHERE name=? COLLATE NOCASE", nameRef)
      : null
  if (!existing) throw orgError("Status not found", 404)
  const name = input?.newName !== undefined
    ? cleanStatusName(input.newName)
    : input?.name !== undefined
      ? cleanStatusName(input.name)
      : existing.name
  const category = input?.category !== undefined
    ? cleanStatusCategory(input.category, existing.category) : existing.category
  const color = input?.color !== undefined
    ? cleanColor(input.color, existing.color) : existing.color
  const position = Number.isInteger(input?.position) && input.position >= 0
    ? input.position : existing.position
  const clash = await io.first(
    "SELECT id FROM statuses WHERE name=? COLLATE NOCASE AND id<>?", name, existing.id)
  if (clash) throw orgError("A status with that name already exists", 409)
  await io.run(
    "UPDATE statuses SET name=?, category=?, color=?, position=? WHERE id=?",
    name, category, color, position, existing.id,
  )
  if (name !== existing.name) {
    const affected = await safeAll(io,
      "SELECT uuid, payload FROM local_tickets WHERE status=? COLLATE NOCASE", existing.name)
    for (const row of affected) {
      const parsed = JSON.parse(row.payload)
      parsed.status = name
      await io.run("UPDATE local_tickets SET status=?, payload=? WHERE uuid=?",
        name, JSON.stringify(parsed), row.uuid)
    }
  }
  return formatStatusRow({ ...existing, name, category, color, position })
}

export async function reorderStatuses(db, input, now = Date.now()) {
  const io = adapter(db)
  let current = await io.all(
    "SELECT id,name,category,color,position,created_at FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC")
  if (!current.length) {
    const createdAt = new Date(now).toISOString()
    await io.batchRun(DEFAULT_STATUSES.map(s => [
      "INSERT OR IGNORE INTO statuses (id,name,category,color,position,created_at) VALUES (?,?,?,?,?,?)",
      s.id, s.name, s.category, s.color, s.position, createdAt,
    ]))
    current = DEFAULT_STATUSES.map(s => ({ ...s, created_at: createdAt }))
  }
  const byId = new Map(current.map(r => [r.id, r]))
  let orderedIds
  if (Array.isArray(input?.ids) && input.ids.length) {
    const seen = new Set()
    orderedIds = []
    for (const rawId of input.ids) {
      if (typeof rawId !== "string" || !byId.has(rawId) || seen.has(rawId)) continue
      seen.add(rawId)
      orderedIds.push(rawId)
    }
    for (const row of current) {
      if (!seen.has(row.id)) orderedIds.push(row.id)
    }
  } else {
    const id = cleanText(input?.id, 64, "Status ID", true)
    const dir = input?.direction
    if (!["up", "down"].includes(dir)) throw orgError("Direction must be up or down")
    orderedIds = current.map(r => r.id)
    const idx = orderedIds.indexOf(id)
    if (idx < 0) throw orgError("Status not found", 404)
    const target = dir === "up" ? idx - 1 : idx + 1
    if (target >= 0 && target < orderedIds.length) {
      ;[orderedIds[idx], orderedIds[target]] = [orderedIds[target], orderedIds[idx]]
    }
  }
  const updates = []
  for (let i = 0; i < orderedIds.length; i++) {
    const row = byId.get(orderedIds[i])
    if (Number(row?.position) !== i) {
      updates.push(["UPDATE statuses SET position=? WHERE id=?", i, orderedIds[i]])
    }
  }
  if (updates.length) await io.batchRun(updates)
  return orderedIds.map((id, position) => formatStatusRow({ ...byId.get(id), position }))
}

export async function deleteStatus(db, input, now = Date.now()) {
  const io = adapter(db)
  await ensureStatusesSeeded(io, now)
  const idRef = typeof input === "string" ? cleanText(input, 64, "Status ID", true)
    : cleanText(input?.id, 64, "Status ID", false)
  const nameRef = typeof input === "object" && input ? cleanText(input.name, 48, "Status name", false) : ""
  const existing = idRef
    ? await io.first("SELECT id,name FROM statuses WHERE id=?", idRef)
    : nameRef
      ? await io.first("SELECT id,name FROM statuses WHERE name=? COLLATE NOCASE", nameRef)
      : null
  if (!existing) throw orgError("Status not found", 404)
  const total = await io.first("SELECT COUNT(*) AS n FROM statuses")
  if (Number(total?.n ?? 0) <= 1) {
    throw orgError("At least one status is required")
  }
  const reassignTo = typeof input === "object" && input?.reassignTo
    ? cleanText(input.reassignTo, 48, "Reassign status", false) : ""
  if (reassignTo) {
    const target = await io.first(
      "SELECT id,name FROM statuses WHERE (id=? OR name=? COLLATE NOCASE) AND id<>?",
      reassignTo, reassignTo, existing.id,
    )
    if (!target) throw orgError("Target status not found", 404)
    const affected = await safeAll(io,
      "SELECT uuid, payload FROM local_tickets WHERE status=? COLLATE NOCASE", existing.name)
    for (const row of affected) {
      const parsed = JSON.parse(row.payload)
      parsed.status = target.name
      await io.run("UPDATE local_tickets SET status=?, payload=? WHERE uuid=?",
        target.name, JSON.stringify(parsed), row.uuid)
    }
  }
  await io.run("DELETE FROM statuses WHERE id=?", existing.id)
  const remaining = await io.all(
    "SELECT id,position FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC")
  const updates = []
  for (let i = 0; i < remaining.length; i++) {
    if (Number(remaining[i].position) !== i) {
      updates.push(["UPDATE statuses SET position=? WHERE id=?", i, remaining[i].id])
    }
  }
  if (updates.length) await io.batchRun(updates)
  return { id: existing.id, name: existing.name, deleted: true }
}

export async function listPeople(db) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT id,username,display_name,email,avatar,color,created_at FROM people ORDER BY username COLLATE NOCASE ASC")
  return rows.map(formatPersonRow)
}

export async function createPerson(db, input, now = Date.now()) {
  const io = adapter(db)
  const username = cleanUsername(input?.username)
  const displayName = cleanText(input?.displayName, 80, "Display name", false)
  const email = cleanEmail(input?.email)
  const avatar = cleanAvatar(input?.avatar)
  const color = cleanColor(input?.color, "pine")
  const clash = await io.first("SELECT id FROM people WHERE username=? COLLATE NOCASE", username)
  if (clash) throw orgError("A person with that username already exists", 409)
  const id = globalThis.crypto.randomUUID()
  const createdAt = new Date(now).toISOString()
  await io.run(
    "INSERT INTO people (id,username,display_name,email,avatar,color,created_at) VALUES (?,?,?,?,?,?,?)",
    id, username, displayName, email, avatar, color, createdAt,
  )
  return formatPersonRow({
    id, username, display_name: displayName, email, avatar, color, created_at: createdAt,
  })
}

export async function updatePerson(db, input) {
  const io = adapter(db)
  const id = cleanText(input?.id, 64, "Person ID", true)
  const existing = await io.first(
    "SELECT id,username,display_name,email,avatar,color,created_at FROM people WHERE id=?", id)
  if (!existing) throw orgError("Person not found", 404)
  const username = input?.username !== undefined
    ? cleanUsername(input.username) : existing.username
  const displayName = input?.displayName !== undefined
    ? cleanText(input.displayName, 80, "Display name", false) : existing.display_name
  const email = input?.email !== undefined ? cleanEmail(input.email) : existing.email
  const avatar = input?.avatar !== undefined ? cleanAvatar(input.avatar) : existing.avatar
  const color = input?.color !== undefined
    ? cleanColor(input.color, existing.color) : existing.color
  const clash = await io.first(
    "SELECT id FROM people WHERE username=? COLLATE NOCASE AND id<>?", username, id)
  if (clash) throw orgError("A person with that username already exists", 409)
  await io.run(
    "UPDATE people SET username=?, display_name=?, email=?, avatar=?, color=? WHERE id=?",
    username, displayName, email, avatar, color, id,
  )
  if (username !== existing.username) {
    const affected = await safeAll(io,
      "SELECT uuid, payload FROM local_tickets WHERE json_extract(payload,'$.assignee')=? COLLATE NOCASE",
      existing.username,
    )
    for (const row of affected) {
      const parsed = JSON.parse(row.payload)
      parsed.assignee = username
      await io.run("UPDATE local_tickets SET payload=? WHERE uuid=?",
        JSON.stringify(parsed), row.uuid)
    }
  }
  return formatPersonRow({
    ...existing, username, display_name: displayName, email, avatar, color,
  })
}

export async function deletePerson(db, id) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Person ID", true)
  const existing = await io.first("SELECT id,username FROM people WHERE id=?", cleanId)
  if (!existing) throw orgError("Person not found", 404)
  await io.run("DELETE FROM people WHERE id=?", cleanId)
  return { id: existing.id, username: existing.username, deleted: true }
}

export function resolvePerson(org, ref) {
  if (!org || ref == null) return null
  const raw = typeof ref === "object"
    ? String(ref.username ?? ref.name ?? ref.displayName ?? ref.email ?? "")
    : String(ref)
  const trimmed = raw.trim()
  if (!trimmed) return null
  const stripped = trimmed.startsWith("@") && trimmed.length > 1 ? trimmed.slice(1).trim() : trimmed
  const key = stripped.toLowerCase()
  const rawKey = trimmed.toLowerCase()
  return org.personByUsername?.get(key)
    ?? org.personByEmail?.get(rawKey)
    ?? org.personByDisplayName?.get(rawKey)
    ?? null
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

export async function setTicketFolder(db, ref, folderId, now = Date.now(), { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const uuid = await resolveTicketUuid(db, ref)
  if (folderId == null || folderId === "") {
    await io.run("DELETE FROM ticket_folders WHERE uuid=?", uuid)
    await finishClusterSync(db, now, scheduleClusterSync)
    return { uuid, folderId: null }
  }
  const cleanId = cleanText(folderId, 64, "Folder ID", true)
  const exists = await io.first("SELECT id FROM folders WHERE id=?", cleanId)
  if (!exists) throw orgError("Folder not found", 404)
  await io.run(
    "INSERT OR REPLACE INTO ticket_folders (uuid, folder_id, assigned_at) VALUES (?,?,?)",
    uuid, cleanId, new Date(now).toISOString(),
  )
  await finishClusterSync(db, now, scheduleClusterSync)
  return { uuid, folderId: cleanId }
}

export async function findPersonUsername(db, ...refs) {
  const candidates = refs
    .map(r => (typeof r === "string" ? r.trim() : ""))
    .filter(Boolean)
  if (!candidates.length) return null
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT username, display_name, email FROM people ORDER BY username COLLATE NOCASE ASC")
  if (!rows.length) return null
  const byUsername = new Map()
  const byEmail = new Map()
  const byDisplay = new Map()
  for (const row of rows) {
    byUsername.set(row.username.toLowerCase(), row.username)
    if (row.email && !byEmail.has(row.email.toLowerCase())) {
      byEmail.set(row.email.toLowerCase(), row.username)
    }
    if (row.display_name && !byDisplay.has(row.display_name.toLowerCase())) {
      byDisplay.set(row.display_name.toLowerCase(), row.username)
    }
  }
  for (const trimmed of candidates) {
    const stripped = trimmed.startsWith("@") && trimmed.length > 1 ? trimmed.slice(1).trim() : trimmed
    const hit = byUsername.get(stripped.toLowerCase())
      ?? byEmail.get(trimmed.toLowerCase())
      ?? byDisplay.get(trimmed.toLowerCase())
    if (hit) return hit
  }
  return null
}

export async function addTicketTag(db, ref, tagName, color, now = Date.now(), { scheduleClusterSync } = {}) {
  const io = adapter(db)
  const uuid = await resolveTicketUuid(db, ref)
  const cleaned = cleanTagName(tagName)
  const existing = await io.first("SELECT name,color FROM tags WHERE name=? COLLATE NOCASE", cleaned)
  const timestamp = new Date(now).toISOString()
  let canonical = existing?.name
  let resolvedColor = existing?.color || "slate"
  if (!canonical) {
    resolvedColor = cleanColor(color, "slate")
    await io.run("INSERT OR IGNORE INTO tags (name,color,created_at) VALUES (?,?,?)",
      cleaned, resolvedColor, timestamp)
    canonical = cleaned
  }
  await io.run(
    "INSERT OR IGNORE INTO ticket_tags (uuid, tag, assigned_at) VALUES (?,?,?)",
    uuid, canonical, timestamp,
  )
  await finishClusterSync(db, now, scheduleClusterSync)
  return { uuid, tag: canonical, color: resolvedColor }
}

export async function removeTicketTag(db, ref, tagName, now = Date.now(), { scheduleClusterSync } = {}) {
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
      await updateLocalTicket(db, { uuid, removeTags: [cleaned] }, now, { scheduleClusterSync })
      return { uuid, tag: cleaned, removed: true }
    }
  }
  await io.run("DELETE FROM ticket_tags WHERE uuid=? AND tag=? COLLATE NOCASE", uuid, cleaned)
  await finishClusterSync(db, now, scheduleClusterSync)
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
    "SELECT id,name,category,color,position,created_at FROM statuses ORDER BY position ASC, name COLLATE NOCASE ASC",
    "SELECT id,username,display_name,email,avatar,color,created_at FROM people ORDER BY username COLLATE NOCASE ASC",
    "SELECT id,name,summary,color,keywords,top_tags,top_folder,size,cohesion,created_at,updated_at FROM clusters ORDER BY size DESC, cohesion DESC, name COLLATE NOCASE ASC",
    "SELECT uuid,cluster_id,score,neighbors FROM ticket_clusters",
    "SELECT fingerprint,include_archived,ticket_count,cluster_count,clustered_count,unclustered_count,updated_at FROM cluster_meta WHERE singleton=1",
    "SELECT id,ticket_uuid,filename,content_type,size,sha256,uploaded_by,created_at FROM ticket_attachments ORDER BY created_at ASC",
  ]
  let loaded
  try {
    loaded = await io.batchAll(queries)
  } catch (err) {
    if (!/no such table|no such column|has no column named/i.test(err?.message ?? "")) throw err
    const fallbackQueries = queries.map(sql =>
      sql.includes("top_folder") ? sql.replace("top_folder", "top_project AS top_folder") : sql)
    loaded = await Promise.all(fallbackQueries.map(async sql => {
      try {
        return await safeAll(io, sql)
      } catch (inner) {
        if (/no such column|has no column named/i.test(inner?.message ?? "")) return []
        throw inner
      }
    }))
  }
  const [
    cyclesRaw, foldersRaw, tagsRaw, tcRaw, tfRaw, ttRaw, statusesRaw, peopleRaw,
    clustersRaw, tClRaw, clusterMetaRaw, attachmentsRaw,
  ] = loaded
  const cycles = sortCycles(cyclesRaw.map(row => formatCycleRow(row, today)))
  const folders = foldersRaw.map(formatFolderRow)
  const tags = tagsRaw.map(formatTagRow)
  const statuses = statusesRaw.length
    ? statusesRaw.map(formatStatusRow)
    : DEFAULT_STATUSES.map(s => ({ ...s, createdAt: null }))
  const people = peopleRaw.map(formatPersonRow)
  const clusters = (clustersRaw ?? []).map(formatClusterRow)
  const clusterMeta = formatClusterMeta(clusterMetaRaw?.[0] ?? null)
  const cycleById = new Map(cycles.map(c => [c.id, c]))
  const folderById = new Map(folders.map(f => [f.id, f]))
  const clusterById = new Map(clusters.map(c => [c.id, c]))
  const tagByKey = new Map(tags.map(t => [t.name.toLowerCase(), t]))
  const statusByKey = new Map(statuses.map(s => [s.name.toLowerCase(), s]))
  const personById = new Map(people.map(p => [p.id, p]))
  const personByUsername = new Map(people.map(p => [p.username.toLowerCase(), p]))
  const personByEmail = new Map()
  const personByDisplayName = new Map()
  for (const p of people) {
    if (p.email && !personByEmail.has(p.email.toLowerCase())) {
      personByEmail.set(p.email.toLowerCase(), p)
    }
    if (p.displayName && !personByDisplayName.has(p.displayName.toLowerCase())) {
      personByDisplayName.set(p.displayName.toLowerCase(), p)
    }
  }
  const ticketCycle = new Map()
  for (const row of tcRaw) {
    if (cycleById.has(row.cycle_id)) ticketCycle.set(row.uuid, row.cycle_id)
  }
  const ticketFolder = new Map()
  for (const row of tfRaw) {
    if (folderById.has(row.folder_id)) ticketFolder.set(row.uuid, row.folder_id)
  }
  const ticketCluster = new Map()
  for (const row of tClRaw ?? []) {
    if (clusterById.has(row.cluster_id)) {
      let neighbors = []
      try {
        const parsed = JSON.parse(row.neighbors ?? "[]")
        if (Array.isArray(parsed)) neighbors = parsed
      } catch { /* ignore */ }
      ticketCluster.set(row.uuid, {
        clusterId: row.cluster_id,
        score: Number(row.score ?? 0),
        neighbors,
      })
    }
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
  const ticketAttachments = new Map()
  for (const row of attachmentsRaw ?? []) {
    let list = ticketAttachments.get(row.ticket_uuid)
    if (!list) {
      list = []
      ticketAttachments.set(row.ticket_uuid, list)
    }
    list.push(formatAttachmentRow(row))
  }
  return {
    cycles, folders, tags, statuses, people, clusters, clusterMeta,
    cycleById, folderById, clusterById, tagByKey, statusByKey,
    personById, personByUsername, personByEmail, personByDisplayName,
    ticketCycle, ticketFolder, ticketCluster, ticketTags, ticketAttachments,
  }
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

function compactPerson(person) {
  if (!person) return null
  return {
    id: person.id,
    username: person.username,
    displayName: person.displayName,
    avatar: person.avatar,
    color: person.color,
  }
}

export function enrichTicket(ticket, org) {
  const statusNames = (org.statuses?.length ? org.statuses : DEFAULT_STATUSES).map(s => s.name)
  const status = normalizeStatusName(ticket.status, statusNames)
  const stateHistory = Array.isArray(ticket.stateHistory)
    ? ticket.stateHistory.map(e => (e && typeof e.state === "string"
      ? { ...e, state: normalizeStatusName(e.state, statusNames) }
      : e))
    : ticket.stateHistory
  const cycleId = org.ticketCycle.get(ticket.uuid) ?? null
  const folderId = org.ticketFolder.get(ticket.uuid) ?? null
  const clusterInfo = org.ticketCluster?.get(ticket.uuid) ?? null
  const cycle = cycleId ? org.cycleById.get(cycleId) ?? null : null
  const folder = folderId ? org.folderById.get(folderId) ?? null : null
  const clusterBase = clusterInfo ? org.clusterById?.get(clusterInfo.clusterId) ?? null : null
  const cluster = clusterBase ? {
    ...clusterBase,
    score: clusterInfo.score,
    similarTickets: clusterInfo.neighbors,
  } : null
  const tags = effectiveTags(ticket.labels, org.ticketTags.get(ticket.uuid), org.tagByKey)
  const assigneePerson = compactPerson(resolvePerson(org, ticket.assignee))
  const fileAttachments = org.ticketAttachments?.get(ticket.uuid) ?? []
  const attachments = fileAttachments.length
    ? [...(Array.isArray(ticket.attachments) ? ticket.attachments : []), ...fileAttachments]
    : (ticket.attachments ?? [])
  return {
    ...ticket,
    status,
    ...(stateHistory !== undefined ? { stateHistory } : {}),
    attachments,
    cycle,
    folder,
    cluster,
    tags,
    assigneePerson,
  }
}

export function summarizeRow(row, org) {
  const statusNames = (org.statuses?.length ? org.statuses : DEFAULT_STATUSES).map(s => s.name)
  const cycleId = org.ticketCycle.get(row.uuid) ?? null
  const folderId = org.ticketFolder.get(row.uuid) ?? null
  const clusterInfo = org.ticketCluster?.get(row.uuid) ?? null
  const cycle = cycleId ? org.cycleById.get(cycleId) : null
  const folder = folderId ? org.folderById.get(folderId) : null
  const cluster = clusterInfo ? org.clusterById?.get(clusterInfo.clusterId) : null
  const tags = effectiveTags(row.labels, org.ticketTags.get(row.uuid), org.tagByKey)
  const assigneePerson = compactPerson(resolvePerson(org, row.assignee))
  const attachmentCount = org.ticketAttachments?.get(row.uuid)?.length ?? 0
  return {
    id: row.id,
    title: row.title,
    status: normalizeStatusName(row.status, statusNames),
    archivedAt: row.archivedAt,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt,
    assignee: row.assignee,
    assigneePerson,
    ...(row.source === "leisure" ? { source: "leisure" } : {}),
    cycleId,
    cycleNumber: cycle?.number ?? null,
    cycleName: cycle?.name ?? null,
    folderId,
    folderName: folder?.name ?? null,
    folderColor: folder?.color ?? null,
    clusterId: cluster?.id ?? null,
    clusterName: cluster?.name ?? null,
    clusterColor: cluster?.color ?? null,
    clusterScore: clusterInfo?.score ?? null,
    attachmentCount,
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

function normalizePriorityNum(raw) {
  if (raw == null || raw === "") return 0
  if (typeof raw === "object") return normalizePriorityNum(raw.value ?? raw.name)
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 0 && raw <= 4 ? raw : 0
  const str = String(raw).trim().toLowerCase()
  const names = ["none", "urgent", "high", "medium", "low"]
  const idx = names.indexOf(str)
  if (idx >= 0) return idx
  const num = Number(str)
  return Number.isInteger(num) && num >= 0 && num <= 4 ? num : 0
}

function parsePriorityFilter(raw) {
  if (raw == null || raw === "") return null
  if (typeof raw === "number") {
    if (Number.isInteger(raw) && raw >= 0 && raw <= 4) return raw
    throw orgError("Invalid priority filter")
  }
  if (typeof raw !== "string") throw orgError("Invalid priority filter")
  const str = raw.trim().toLowerCase()
  if (!str) return null
  const names = ["none", "urgent", "high", "medium", "low"]
  const idx = names.indexOf(str)
  if (idx >= 0) return idx
  const num = Number(str)
  if (Number.isInteger(num) && num >= 0 && num <= 4) return num
  throw orgError("Invalid priority filter")
}

export function filterAndPage(items, org, {
  lane = "All tickets", hideDone = false, cycleId = "", folderId = "", clusterId = "",
  tags = [], tagMode = "all", assignee = "", priority = "", sort = "newest",
  offset = 0, limit = 50,
} = {}) {
  if (typeof hideDone !== "boolean") throw orgError("Invalid hideDone filter")
  if (typeof cycleId !== "string" || cycleId.length > 64) throw orgError("Invalid cycle filter")
  if (typeof folderId !== "string" || folderId.length > 64) throw orgError("Invalid folder filter")
  if (typeof clusterId !== "string" || clusterId.length > 100) throw orgError("Invalid cluster filter")
  if (typeof assignee !== "string" || assignee.length > 100) throw orgError("Invalid assignee filter")
  if (!["all", "any"].includes(tagMode)) throw orgError("Invalid tag filter mode")
  if (!["newest", "oldest", "newest_date", "oldest_date", "updated", "priority"].includes(sort)) throw orgError("Invalid sort order")
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw orgError("Invalid page limit")
  const priorityFilter = parsePriorityFilter(priority)
  const tagKeys = normalizeTagFilter(tags)
  const assigneeFilter = assignee.trim()
  const assigneeTargetPerson = assigneeFilter && assigneeFilter.toLowerCase() !== "none"
    ? resolvePerson(org, assigneeFilter) : null
  const assigneeTargetKey = assigneeTargetPerson
    ? assigneeTargetPerson.username.toLowerCase()
    : assigneeFilter.replace(/^@+/u, "").trim().toLowerCase()

  const statusList = org.statuses?.length ? org.statuses : DEFAULT_STATUSES
  const statusNames = statusList.map(s => s.name)
  const statusByKey = org.statusByKey ?? new Map(statusList.map(s => [s.name.toLowerCase(), s]))
  const statusCounts = new Map(statusList.map(s => [s.name.toLowerCase(), 0]))
  const cycleStats = new Map(org.cycles.map(c => [c.id, { total: 0, completed: 0, inProgress: 0, incomplete: 0 }]))
  const folderCounts = new Map(org.folders.map(f => [f.id, 0]))
  const clusterStats = new Map((org.clusters ?? []).map(c => [c.id, { count: 0, openCount: 0 }]))
  const tagCounts = new Map(org.tags.map(t => [t.name.toLowerCase(), {
    name: t.name, color: t.color, count: 0, defined: true, linearCount: 0, customCount: 0,
  }]))
  const peopleCounts = new Map((org.people ?? []).map(p => [p.username.toLowerCase(), {
    ...p, count: 0, defined: true,
  }]))
  let unassignedCycle = 0, unassignedFolder = 0, unassignedAssignee = 0, unassignedCluster = 0

  const matched = []
  for (const item of items) {
    const itemCycle = org.ticketCycle.get(item.uuid) ?? null
    const itemFolder = org.ticketFolder.get(item.uuid) ?? null
    const itemClusterId = org.ticketCluster?.get(item.uuid)?.clusterId ?? null
    const labels = parseLabels(item.labels)
    const itemTags = effectiveTags(labels, org.ticketTags.get(item.uuid), org.tagByKey)
    const rawAssignee = typeof item.assignee === "string" ? item.assignee.trim() : ""
    const itemPerson = resolvePerson(org, rawAssignee)
    const itemAssigneeKey = itemPerson ? itemPerson.username.toLowerCase() : rawAssignee.toLowerCase()

    if (!item.archived) {
      const sKey = String(normalizeStatusName(item.status, statusNames) ?? "").toLowerCase()
      if (statusCounts.has(sKey)) statusCounts.set(sKey, statusCounts.get(sKey) + 1)
    }

    if (itemCycle) {
      const stats = cycleStats.get(itemCycle)
      if (stats) {
        stats.total++
        if (!item.archived && isDoneStatus(item.status, statusByKey)) stats.completed++
        else if (!item.archived && isInProgressStatus(item.status, statusByKey)) stats.inProgress++
        if (!item.archived && !isTerminalStatus(item.status, statusByKey)) stats.incomplete++
      }
    } else unassignedCycle++

    if (itemFolder) {
      folderCounts.set(itemFolder, (folderCounts.get(itemFolder) ?? 0) + 1)
    } else unassignedFolder++

    if (itemClusterId) {
      const cStats = clusterStats.get(itemClusterId)
      if (cStats) {
        cStats.count++
        if (!item.archived && !isTerminalStatus(item.status, statusByKey)) cStats.openCount++
      }
    } else if (!item.archived || org.clusterMeta?.includeArchived) {
      unassignedCluster++
    }

    if (itemAssigneeKey) {
      let pEntry = peopleCounts.get(itemAssigneeKey)
      if (!pEntry) {
        pEntry = {
          id: null,
          username: rawAssignee,
          displayName: "",
          email: "",
          avatar: "",
          color: "slate",
          createdAt: null,
          count: 0,
          defined: false,
        }
        peopleCounts.set(itemAssigneeKey, pEntry)
      }
      pEntry.count++
    } else unassignedAssignee++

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
    if (clusterId) {
      if (clusterId === "none" ? itemClusterId !== null : itemClusterId !== clusterId) continue
    }
    if (assigneeFilter) {
      if (assigneeFilter.toLowerCase() === "none") {
        if (itemAssigneeKey) continue
      } else if (itemAssigneeKey !== assigneeTargetKey) {
        continue
      }
    }
    if (priorityFilter !== null && normalizePriorityNum(item.priority) !== priorityFilter) {
      continue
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

  const createdTs = (item, missing) => {
    const created = Date.parse(item.createdAt)
    if (Number.isFinite(created)) return created
    const updated = Date.parse(item.updatedAt)
    return Number.isFinite(updated) ? updated : missing
  }
  if (sort === "oldest") {
    matched.sort((a, b) => a.number - b.number)
  } else if (sort === "newest_date") {
    matched.sort((a, b) =>
      createdTs(b, Number.NEGATIVE_INFINITY) - createdTs(a, Number.NEGATIVE_INFINITY) || b.number - a.number)
  } else if (sort === "oldest_date") {
    matched.sort((a, b) =>
      createdTs(a, Number.POSITIVE_INFINITY) - createdTs(b, Number.POSITIVE_INFINITY) || a.number - b.number)
  } else if (sort === "updated") {
    const updatedTs = raw => {
      const n = Date.parse(raw)
      return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY
    }
    matched.sort((a, b) => updatedTs(b.updatedAt) - updatedTs(a.updatedAt) || b.number - a.number)
  } else if (sort === "priority") {
    const rank = raw => {
      const n = normalizePriorityNum(raw)
      return n === 0 ? 99 : n
    }
    matched.sort((a, b) => rank(a.priority) - rank(b.priority) || b.number - a.number)
  }

  const page = pageOf(matched, lane, offset, statusNames, limit, {
    hideDone,
    isTerminal: name => isTerminalStatus(name, statusByKey),
  })
  const statuses = statusList.map(s => ({
    ...s,
    count: statusCounts.get(s.name.toLowerCase()) ?? 0,
  }))
  const people = [...peopleCounts.values()].sort((a, b) =>
    Number(b.defined) - Number(a.defined) ||
    a.username.localeCompare(b.username, "en", { sensitivity: "base" }))
  const cycles = org.cycles.map(c => {
    const stats = cycleStats.get(c.id) ?? { total: 0, completed: 0, inProgress: 0, incomplete: 0 }
    return {
      ...c,
      ...stats,
      percent: stats.total ? Math.round((stats.completed / stats.total) * 100) : 0,
    }
  })
  const folders = org.folders.map(f => ({ ...f, count: folderCounts.get(f.id) ?? 0 }))
  const clusters = (org.clusters ?? []).map(c => {
    const stats = clusterStats.get(c.id) ?? { count: 0, openCount: 0 }
    return { ...c, count: stats.count, openCount: stats.openCount }
  })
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
    statuses,
    people,
    cycles,
    folders,
    clusters,
    clusterMeta: org.clusterMeta ?? null,
    tags: tagList,
    unassigned: {
      cycle: unassignedCycle,
      folder: unassignedFolder,
      assignee: unassignedAssignee,
      cluster: unassignedCluster,
    },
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

export async function handleOrgAction(db, path, data, { store = null, scheduleClusterSync = null } = {}) {
  const action = data?.action
  const clusterOpts = scheduleClusterSync ? { scheduleClusterSync } : {}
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
        case "update": return await updateFolder(db, data, Date.now(), clusterOpts)
        case "delete": return await deleteFolder(db, data.id, clusterOpts)
        default: throw orgError("Unknown folder action")
      }
    case "/tags":
      switch (action) {
        case "create": return await createTag(db, data)
        case "update": return await updateTag(db, data, Date.now(), clusterOpts)
        case "delete": return await deleteTag(db, data.name, clusterOpts)
        default: throw orgError("Unknown tag action")
      }
    case "/statuses":
      switch (action) {
        case "create": return await createStatus(db, data)
        case "update": return await updateStatus(db, data)
        case "reorder": return await reorderStatuses(db, data)
        case "delete": return await deleteStatus(db, data)
        default: throw orgError("Unknown status action")
      }
    case "/people":
      switch (action) {
        case "create": return await createPerson(db, data)
        case "update": return await updatePerson(db, data)
        case "delete": return await deletePerson(db, data.id)
        default: throw orgError("Unknown person action")
      }
    case "/clusters":
      return await handleClusterAction(db, data)
    case "/attachments":
      switch (action) {
        case "delete":
          return await deleteTicketAttachment(db, data.id, { ticketRef: data.ticketId, store })
        default: throw orgError("Unknown attachment action")
      }
    case "/ticket":
      switch (action) {
        case "create": return await createLocalTicket(db, data, Date.now(), clusterOpts)
        case "update": return await updateLocalTicket(db, data, Date.now(), clusterOpts)
        case "delete": return await deleteLocalTicket(db, data.uuid || data.id, { store, ...clusterOpts })
        case "comment": return await addLocalComment(db, data, Date.now(), clusterOpts)
        case "set-cycle": return await setTicketCycle(db, data.id, data.cycleId)
        case "set-folder": return await setTicketFolder(db, data.id, data.folderId, Date.now(), clusterOpts)
        case "add-tag": return await addTicketTag(db, data.id, data.tag, data.color, Date.now(), clusterOpts)
        case "remove-tag": return await removeTicketTag(db, data.id, data.tag, Date.now(), clusterOpts)
        default: throw orgError("Unknown ticket action")
      }
    default:
      throw orgError("Unknown route", 404)
  }
}
