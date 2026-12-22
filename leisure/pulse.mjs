// Pulse: leadership metrics kept beside the tickets. Partner usage numbers,
// commercial revenue, partner deliverables and quarterly rocks.
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { adapter, cleanDate, cleanText, orgError, todayISO } from "./organize.mjs"

export const PRODUCTS = ["aquilla", "langquest", "codex"]
// "sum" metrics add up month by month. A "latest" metric is a count taken at
// the end of a month, so only its newest value is shown.
export const METRICS = {
  cells_translated: "sum",
  projects_started: "sum",
  bible_projects_started: "sum",
  bible_projects_running: "latest",
}
export const REVENUE_KINDS = ["platform", "support", "build", "other"]
export const DELIVERABLE_STATUSES = ["open", "shipped", "dropped"]
export const ROCK_STATUSES = ["on_track", "off_track", "done", "dropped"]
const MAX_SAMPLES = 500
const MAX_COUNT = 1e12
const MAX_CENTS = 1e11
const TABLES = ["partners", "partner_metrics", "revenue_entries", "deliverables", "rocks"]

function cleanMonth(value, label = "Month") {
  const text = typeof value === "string" ? value.trim() : ""
  const match = /^(\d{4})-(\d{2})$/.exec(text)
  const year = Number(match?.[1]), month = Number(match?.[2])
  if (!match || year < 2000 || year > 2100 || month < 1 || month > 12) {
    throw orgError(`${label} must use YYYY-MM format`)
  }
  return text
}

function cleanYear(value, fallback) {
  if (value == null || value === "") return fallback
  const year = Number(value)
  if (!Number.isSafeInteger(year) || year < 2000 || year > 2100) {
    throw orgError("Year must be between 2000 and 2100")
  }
  return year
}

function cleanChoice(value, choices, label, fallback) {
  if ((value == null || value === "") && fallback !== undefined) return fallback
  if (typeof value !== "string" || !choices.includes(value)) {
    throw orgError(`${label} must be one of: ${choices.join(", ")}`)
  }
  return value
}

function cleanCount(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_COUNT) {
    throw orgError("Value must be a whole number of 0 or more")
  }
  return value
}

// Money arrives as a decimal amount ("1500" or 1500.5) and is stored in cents.
function cleanCents(value) {
  const amount = typeof value === "string" && /^-?\d+(\.\d{1,2})?$/.test(value.trim())
    ? Number(value) : value
  if (typeof amount !== "number" || !Number.isFinite(amount)) throw orgError("Amount must be a number")
  const cents = Math.round(amount * 100)
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > MAX_CENTS) throw orgError("Amount is out of range")
  return cents
}

function cleanCurrency(value) {
  if (value == null || value === "") return "USD"
  if (typeof value !== "string" || !/^[A-Za-z]{3}$/.test(value.trim())) {
    throw orgError("Currency must be a three-letter code")
  }
  return value.trim().toUpperCase()
}

function cleanTicket(value) {
  const text = cleanText(value, 20, "Ticket", false).toUpperCase()
  if (text && !/^AQU-[1-9]\d{0,9}$/.test(text)) throw orgError("Ticket must look like AQU-123")
  return text
}

const formatPartner = row => ({
  id: row.id, name: row.name, keyPartner: Boolean(row.key_partner), createdAt: row.created_at,
})

async function findPartner(io, ref, label = "Partner") {
  const text = cleanText(ref, 80, label, true)
  const row = await io.first(
    "SELECT id,name,key_partner,created_at FROM partners WHERE id=? OR name=? COLLATE NOCASE", text, text)
  if (!row) throw orgError(`${label} not found: ${text}`, 404)
  return row
}

async function findOrCreatePartner(io, name, now) {
  const text = cleanText(name, 80, "Partner", true)
  const existing = await io.first(
    "SELECT id,name,key_partner,created_at FROM partners WHERE id=? OR name=? COLLATE NOCASE", text, text)
  if (existing) return existing
  const row = { id: globalThis.crypto.randomUUID(), name: text, key_partner: 0, created_at: new Date(now).toISOString() }
  await io.run("INSERT INTO partners (id,name,key_partner,created_at) VALUES (?,?,?,?)",
    row.id, row.name, row.key_partner, row.created_at)
  return row
}

export async function listPartners(db) {
  const rows = await adapter(db).all(
    "SELECT id,name,key_partner,created_at FROM partners ORDER BY name COLLATE NOCASE ASC")
  return rows.map(formatPartner)
}

export async function savePartner(db, input, now = Date.now()) {
  const io = adapter(db)
  const name = cleanText(input?.name, 80, "Partner name", true)
  if (input?.keyPartner !== undefined && typeof input.keyPartner !== "boolean") {
    throw orgError("keyPartner must be true or false")
  }
  if (!input?.id) {
    const clash = await io.first("SELECT id FROM partners WHERE name=? COLLATE NOCASE", name)
    if (clash) throw orgError("A partner with that name already exists", 409)
    const row = {
      id: globalThis.crypto.randomUUID(), name,
      key_partner: input?.keyPartner ? 1 : 0, created_at: new Date(now).toISOString(),
    }
    await io.run("INSERT INTO partners (id,name,key_partner,created_at) VALUES (?,?,?,?)",
      row.id, row.name, row.key_partner, row.created_at)
    return formatPartner(row)
  }
  const existing = await findPartner(io, input.id)
  const clash = await io.first(
    "SELECT id FROM partners WHERE name=? COLLATE NOCASE AND id<>?", name, existing.id)
  if (clash) throw orgError("A partner with that name already exists", 409)
  const key = input.keyPartner === undefined ? existing.key_partner : (input.keyPartner ? 1 : 0)
  await io.run("UPDATE partners SET name=?, key_partner=? WHERE id=?", name, key, existing.id)
  return formatPartner({ ...existing, name, key_partner: key })
}

// A partner with recorded numbers, revenue or deliverables stays, so history is never orphaned.
export async function deletePartner(db, ref) {
  const io = adapter(db)
  const partner = await findPartner(io, ref)
  for (const table of ["partner_metrics", "revenue_entries", "deliverables"]) {
    const used = await io.first(`SELECT 1 AS used FROM ${table} WHERE partner_id=? LIMIT 1`, partner.id)
    if (used) throw orgError("This partner has recorded data and cannot be deleted", 409)
  }
  await io.run("DELETE FROM partners WHERE id=?", partner.id)
  return { id: partner.id, deleted: true }
}

// Reports are idempotent: sending the same partner, product, metric and month
// again replaces the stored value. Send the full count for the month each time.
export async function recordMetrics(db, input, { source = "", now = Date.now() } = {}) {
  const io = adapter(db)
  const samples = Array.isArray(input?.samples) ? input.samples : null
  if (!samples?.length) throw orgError("samples must be a non-empty list")
  if (samples.length > MAX_SAMPLES) throw orgError(`Send at most ${MAX_SAMPLES} samples per request`)
  const label = cleanText(input?.source ?? source, 80, "Source", false)
  const cleaned = samples.map(sample => ({
    partner: sample?.partner == null || sample.partner === ""
      ? "" : cleanText(sample.partner, 80, "Partner", true),
    product: cleanChoice(sample?.product, PRODUCTS, "Product"),
    metric: cleanChoice(sample?.metric, Object.keys(METRICS), "Metric"),
    month: cleanMonth(sample?.month),
    value: cleanCount(sample?.value),
  }))
  const updatedAt = new Date(now).toISOString()
  const ids = new Map([["", ""]])
  for (const sample of cleaned) {
    const key = sample.partner.toLowerCase()
    if (!ids.has(key)) ids.set(key, (await findOrCreatePartner(io, sample.partner, now)).id)
    await io.run(
      "INSERT INTO partner_metrics (partner_id,product,metric,month,value,source,updated_at) " +
      "VALUES (?,?,?,?,?,?,?) ON CONFLICT(partner_id,product,metric,month) " +
      "DO UPDATE SET value=excluded.value, source=excluded.source, updated_at=excluded.updated_at",
      ids.get(key), sample.product, sample.metric, sample.month, sample.value, label, updatedAt,
    )
  }
  return { saved: cleaned.length }
}

const formatRevenue = (row, name) => ({
  id: row.id, partnerId: row.partner_id, partner: name, month: row.month,
  amount: row.amount_cents / 100, currency: row.currency, kind: row.kind, note: row.note,
  createdAt: row.created_at,
})

export async function addRevenue(db, input, now = Date.now()) {
  const io = adapter(db)
  const month = cleanMonth(input?.month)
  const cents = cleanCents(input?.amount)
  const currency = cleanCurrency(input?.currency)
  const kind = cleanChoice(input?.kind, REVENUE_KINDS, "Kind", "other")
  const note = cleanText(input?.note, 300, "Note", false)
  const partner = await findOrCreatePartner(io, input?.partner, now)
  const row = {
    id: globalThis.crypto.randomUUID(), partner_id: partner.id, month, amount_cents: cents,
    currency, kind, note, created_at: new Date(now).toISOString(),
  }
  await io.run(
    "INSERT INTO revenue_entries (id,partner_id,month,amount_cents,currency,kind,note,created_at) " +
    "VALUES (?,?,?,?,?,?,?,?)",
    row.id, row.partner_id, row.month, row.amount_cents, row.currency, row.kind, row.note, row.created_at,
  )
  return formatRevenue(row, partner.name)
}

export async function deleteRevenue(db, id) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Revenue entry ID", true)
  if (!await io.first("SELECT id FROM revenue_entries WHERE id=?", cleanId)) {
    throw orgError("Revenue entry not found", 404)
  }
  await io.run("DELETE FROM revenue_entries WHERE id=?", cleanId)
  return { id: cleanId, deleted: true }
}

const formatDeliverable = (row, name, today) => ({
  id: row.id, partnerId: row.partner_id, partner: name, title: row.title, owner: row.owner,
  due: row.due_date, status: row.status, shippedAt: row.shipped_at || null,
  ticket: row.ticket, note: row.note,
  overdue: row.status === "open" && row.due_date < today,
  onTime: row.status === "shipped" ? row.shipped_at <= row.due_date : null,
  createdAt: row.created_at, updatedAt: row.updated_at,
})

const DELIVERABLE_COLUMNS =
  "id,partner_id,title,owner,due_date,status,shipped_at,ticket,note,created_at,updated_at"

export async function createDeliverable(db, input, now = Date.now()) {
  const io = adapter(db)
  const title = cleanText(input?.title, 200, "Title", true)
  const owner = cleanText(input?.owner, 80, "Owner", false)
  const due = cleanDate(input?.due, "Due date")
  const ticket = cleanTicket(input?.ticket)
  const note = cleanText(input?.note, 500, "Note", false)
  const partner = await findOrCreatePartner(io, input?.partner, now)
  const stamp = new Date(now).toISOString()
  const row = {
    id: globalThis.crypto.randomUUID(), partner_id: partner.id, title, owner, due_date: due,
    status: "open", shipped_at: "", ticket, note, created_at: stamp, updated_at: stamp,
  }
  await io.run(
    `INSERT INTO deliverables (${DELIVERABLE_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    row.id, row.partner_id, row.title, row.owner, row.due_date, row.status, row.shipped_at,
    row.ticket, row.note, row.created_at, row.updated_at,
  )
  return formatDeliverable(row, partner.name, todayISO(now))
}

export async function updateDeliverable(db, input, now = Date.now()) {
  const io = adapter(db)
  const id = cleanText(input?.id, 64, "Deliverable ID", true)
  const existing = await io.first(`SELECT ${DELIVERABLE_COLUMNS} FROM deliverables WHERE id=?`, id)
  if (!existing) throw orgError("Deliverable not found", 404)
  const next = { ...existing }
  if (input.title !== undefined) next.title = cleanText(input.title, 200, "Title", true)
  if (input.owner !== undefined) next.owner = cleanText(input.owner, 80, "Owner", false)
  if (input.due !== undefined) next.due_date = cleanDate(input.due, "Due date")
  if (input.ticket !== undefined) next.ticket = cleanTicket(input.ticket)
  if (input.note !== undefined) next.note = cleanText(input.note, 500, "Note", false)
  if (input.status !== undefined) {
    next.status = cleanChoice(input.status, DELIVERABLE_STATUSES, "Status")
    next.shipped_at = next.status !== "shipped" ? ""
      : input.shippedAt !== undefined ? cleanDate(input.shippedAt, "Shipped date")
        : existing.shipped_at || todayISO(now)
  } else if (input.shippedAt !== undefined && next.status === "shipped") {
    next.shipped_at = cleanDate(input.shippedAt, "Shipped date")
  }
  next.updated_at = new Date(now).toISOString()
  await io.run(
    "UPDATE deliverables SET title=?, owner=?, due_date=?, status=?, shipped_at=?, ticket=?, note=?, " +
    "updated_at=? WHERE id=?",
    next.title, next.owner, next.due_date, next.status, next.shipped_at, next.ticket, next.note,
    next.updated_at, id,
  )
  const partner = await io.first("SELECT name FROM partners WHERE id=?", next.partner_id)
  return formatDeliverable(next, partner?.name ?? "", todayISO(now))
}

export async function deleteDeliverable(db, id) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Deliverable ID", true)
  if (!await io.first("SELECT id FROM deliverables WHERE id=?", cleanId)) {
    throw orgError("Deliverable not found", 404)
  }
  await io.run("DELETE FROM deliverables WHERE id=?", cleanId)
  return { id: cleanId, deleted: true }
}

const formatRock = row => ({
  id: row.id, year: row.year, quarter: row.quarter, title: row.title, owner: row.owner,
  doneMeans: row.done_means, goal: row.goal, status: row.status,
  createdAt: row.created_at, updatedAt: row.updated_at,
})

const ROCK_COLUMNS = "id,year,quarter,title,owner,done_means,goal,status,created_at,updated_at"

function cleanQuarter(value) {
  const quarter = Number(value)
  if (!Number.isSafeInteger(quarter) || quarter < 1 || quarter > 4) {
    throw orgError("Quarter must be 1, 2, 3 or 4")
  }
  return quarter
}

export async function createRock(db, input, now = Date.now()) {
  const io = adapter(db)
  const stamp = new Date(now).toISOString()
  const year = cleanYear(input?.year, null)
  if (year === null) throw orgError("Year is required")
  const row = {
    id: globalThis.crypto.randomUUID(), year, quarter: cleanQuarter(input?.quarter),
    title: cleanText(input?.title, 200, "Title", true),
    owner: cleanText(input?.owner, 80, "Owner", false),
    done_means: cleanText(input?.doneMeans, 500, "Done means", false),
    goal: cleanText(input?.goal, 120, "Goal", false),
    status: cleanChoice(input?.status, ROCK_STATUSES, "Status", "on_track"),
    created_at: stamp, updated_at: stamp,
  }
  await io.run(
    `INSERT INTO rocks (${ROCK_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    row.id, row.year, row.quarter, row.title, row.owner, row.done_means, row.goal, row.status,
    row.created_at, row.updated_at,
  )
  return formatRock(row)
}

export async function updateRock(db, input, now = Date.now()) {
  const io = adapter(db)
  const id = cleanText(input?.id, 64, "Rock ID", true)
  const existing = await io.first(`SELECT ${ROCK_COLUMNS} FROM rocks WHERE id=?`, id)
  if (!existing) throw orgError("Rock not found", 404)
  const next = { ...existing }
  if (input.year !== undefined) next.year = cleanYear(input.year, existing.year)
  if (input.quarter !== undefined) next.quarter = cleanQuarter(input.quarter)
  if (input.title !== undefined) next.title = cleanText(input.title, 200, "Title", true)
  if (input.owner !== undefined) next.owner = cleanText(input.owner, 80, "Owner", false)
  if (input.doneMeans !== undefined) next.done_means = cleanText(input.doneMeans, 500, "Done means", false)
  if (input.goal !== undefined) next.goal = cleanText(input.goal, 120, "Goal", false)
  if (input.status !== undefined) next.status = cleanChoice(input.status, ROCK_STATUSES, "Status")
  next.updated_at = new Date(now).toISOString()
  await io.run(
    "UPDATE rocks SET year=?, quarter=?, title=?, owner=?, done_means=?, goal=?, status=?, updated_at=? " +
    "WHERE id=?",
    next.year, next.quarter, next.title, next.owner, next.done_means, next.goal, next.status,
    next.updated_at, id,
  )
  return formatRock(next)
}

export async function deleteRock(db, id) {
  const io = adapter(db)
  const cleanId = cleanText(id, 64, "Rock ID", true)
  if (!await io.first("SELECT id FROM rocks WHERE id=?", cleanId)) throw orgError("Rock not found", 404)
  await io.run("DELETE FROM rocks WHERE id=?", cleanId)
  return { id: cleanId, deleted: true }
}

// Revenue is shown only to the people named in PULSE_REVENUE_READERS, a
// comma-separated list of dashboard emails, usernames or API reader labels.
// With the setting empty, nobody sees revenue.
export function revenueAllowed(setting, ...identities) {
  const allowed = new Set(String(setting ?? "").toLowerCase().split(/[,\s]+/u).filter(Boolean))
  return identities.some(value => value && allowed.has(String(value).trim().toLowerCase()))
}

const monthsOf = year => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`)
const sum = values => values.reduce((total, value) => total + value, 0)

// One row per key (a partner or a product): twelve monthly values for the
// year, the year total and the all-time total.
function monthlyRows(samples, months, keyOf) {
  const rows = new Map()
  for (const sample of samples) {
    const key = keyOf(sample)
    if (!rows.has(key)) rows.set(key, { key, months: months.map(() => 0), allTime: 0 })
    const row = rows.get(key)
    row.allTime += sample.value
    const index = months.indexOf(sample.month)
    if (index >= 0) row.months[index] += sample.value
  }
  return [...rows.values()].map(row => ({ ...row, yearTotal: sum(row.months) }))
}

function totalsOf(rows, months) {
  return {
    months: months.map((_, i) => sum(rows.map(row => row.months[i]))),
    yearTotal: sum(rows.map(row => row.yearTotal)),
    allTime: sum(rows.map(row => row.allTime)),
  }
}

function partnerTable(samples, months, partners) {
  const rows = monthlyRows(samples, months, sample => sample.partner_id).map(({ key, ...row }) => ({
    partnerId: key,
    partner: partners.get(key)?.name ?? "Not tied to a partner",
    keyPartner: Boolean(partners.get(key)?.keyPartner),
    ...row,
  })).sort((a, b) => b.yearTotal - a.yearTotal || b.allTime - a.allTime || a.partner.localeCompare(b.partner))
  return { rows, totals: totalsOf(rows, months) }
}

async function tablesReady(io) {
  const rows = await io.all(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN (" +
    TABLES.map(() => "?").join(",") + ")", ...TABLES)
  return rows.length === TABLES.length
}

export async function loadPulse(db, { year, includeRevenue = false, now = Date.now() } = {}) {
  const io = adapter(db)
  const today = todayISO(now)
  const selected = cleanYear(year, Number(today.slice(0, 4)))
  const months = monthsOf(selected)
  const base = {
    ready: false, year: selected, months, today, products: PRODUCTS, revenueVisible: includeRevenue,
    revenueKinds: REVENUE_KINDS, deliverableStatuses: DELIVERABLE_STATUSES, rockStatuses: ROCK_STATUSES,
  }
  // The dashboard can deploy before the schema migration runs.
  if (!await tablesReady(io)) return base

  const partnerList = (await io.all(
    "SELECT id,name,key_partner,created_at FROM partners ORDER BY name COLLATE NOCASE ASC")).map(formatPartner)
  const partners = new Map(partnerList.map(partner => [partner.id, partner]))
  const samples = await io.all("SELECT partner_id,product,metric,month,value,updated_at FROM partner_metrics")
  const of = metric => samples.filter(sample => sample.metric === metric)

  const started = of("bible_projects_started")
  const running = of("bible_projects_running")
  const startedByProduct = new Map(
    monthlyRows(started, months, sample => sample.product).map(row => [row.key, row]))
  const bibleRows = PRODUCTS.map(product => {
    const row = startedByProduct.get(product) ??
      { months: months.map(() => 0), allTime: 0, yearTotal: 0 }
    // Running is a point-in-time count: take the newest month reported, summed across partners.
    const reports = running.filter(sample => sample.product === product)
    const asOf = reports.map(sample => sample.month).sort().at(-1) ?? null
    return {
      product, months: row.months, yearTotal: row.yearTotal, allTime: row.allTime,
      running: asOf ? sum(reports.filter(sample => sample.month === asOf).map(sample => sample.value)) : null,
      runningAsOf: asOf,
    }
  })

  const deliverableRows = await io.all(
    `SELECT ${DELIVERABLE_COLUMNS} FROM deliverables ORDER BY due_date ASC, created_at ASC`)
  const deliverables = deliverableRows.map(row =>
    formatDeliverable(row, partners.get(row.partner_id)?.name ?? "", today))
  const thisMonth = today.slice(0, 7)
  const dueThisMonth = deliverables.filter(d => d.status !== "dropped" && d.due.startsWith(thisMonth))

  const pulse = {
    ...base,
    ready: true,
    partners: partnerList,
    updatedAt: samples.map(sample => sample.updated_at).sort().at(-1) ?? null,
    cells: partnerTable(of("cells_translated"), months, partners),
    projects: partnerTable(of("projects_started"), months, partners),
    bible: {
      rows: bibleRows,
      totals: {
        ...totalsOf(bibleRows, months),
        running: bibleRows.some(row => row.running !== null)
          ? sum(bibleRows.map(row => row.running ?? 0)) : null,
      },
    },
    deliverables: {
      open: deliverables.filter(d => d.status === "open"),
      closed: deliverables.filter(d => d.status !== "open")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20),
      overdue: deliverables.filter(d => d.overdue).length,
      dueThisMonth: dueThisMonth.length,
      shippedOnTimeThisMonth: dueThisMonth.filter(d => d.onTime === true).length,
    },
    rocks: (await io.all(
      `SELECT ${ROCK_COLUMNS} FROM rocks WHERE year=? ORDER BY quarter ASC, created_at ASC`, selected,
    )).map(formatRock),
  }
  if (!includeRevenue) return pulse

  const entries = await io.all(
    "SELECT id,partner_id,month,amount_cents,currency,kind,note,created_at FROM revenue_entries " +
    "ORDER BY month DESC, created_at DESC")
  const currencies = [...new Set(entries.map(entry => entry.currency))].sort()
  pulse.revenue = {
    // Currencies are never added together.
    byCurrency: currencies.map(currency => {
      const table = partnerTable(
        entries.filter(entry => entry.currency === currency)
          .map(entry => ({ partner_id: entry.partner_id, month: entry.month, value: entry.amount_cents })),
        months, partners)
      const dollars = row => ({
        ...row, months: row.months.map(cents => cents / 100),
        yearTotal: row.yearTotal / 100, allTime: row.allTime / 100,
      })
      return { currency, rows: table.rows.map(dollars), totals: dollars(table.totals) }
    }),
    entries: entries.filter(entry => entry.month.startsWith(String(selected)))
      .map(entry => formatRevenue(entry, partners.get(entry.partner_id)?.name ?? "")),
  }
  return pulse
}

export async function handlePulseAction(db, data, { allowRevenue = false, source = "" } = {}) {
  switch (data?.action) {
    case "partner-save": return await savePartner(db, data)
    case "partner-delete": return await deletePartner(db, data.id)
    case "metrics-record": return await recordMetrics(db, data, { source })
    case "revenue-add":
    case "revenue-delete":
      if (!allowRevenue) throw orgError("Revenue is limited to the people named in PULSE_REVENUE_READERS", 403)
      return data.action === "revenue-add" ? await addRevenue(db, data) : await deleteRevenue(db, data.id)
    case "deliverable-create": return await createDeliverable(db, data)
    case "deliverable-update": return await updateDeliverable(db, data)
    case "deliverable-delete": return await deleteDeliverable(db, data.id)
    case "rock-create": return await createRock(db, data)
    case "rock-update": return await updateRock(db, data)
    case "rock-delete": return await deleteRock(db, data.id)
    default: throw orgError("Unknown pulse action")
  }
}
