import { encode, numberOf, reconcile, TEAM } from "./snapshot.mjs"
import { fields } from "./connector.mjs"
import { board, pickup, search, ticket } from "./local.mjs"
import { unsigned } from "./uploads.mjs"

const changes = (expected, row) => Object.keys(expected)
  .filter(key => encode(expected[key]) !== encode(row?.[key]))
const active = row => !row.archivedAt &&
  ["Todo", "Ready for QA", "Awaiting Deployment"].includes(row.status)

function indexById(index) {
  const ids = new Map(), uuids = new Set()
  for (const row of index) {
    if (!/^AQU-[1-9]\d*$/.test(row.id) || row.teamId !== TEAM ||
        !/^[0-9a-f-]{36}$/.test(row.uuid) || ids.has(row.id) || uuids.has(row.uuid)
        || fields.some(k => !Object.hasOwn(row, k))) throw new Error("Invalid Linear inventory")
    ids.set(row.id, row)
    uuids.add(row.uuid)
  }
  if (!ids.size) throw new Error("Empty Linear inventory")
  return ids
}

// Full inventory every time. Rotate through quiet tickets for comment-only
// edits, even when the issue's updatedAt does not change.
export function select(index, rows, run, release = []) {
  const live = indexById(index)
  const old = new Map(rows.map(row => [row.id, row]))
  const missing = rows.filter(r => live.get(r.id)?.uuid !== r.uuid)
  if (missing.length) {
    throw new Error("Missing or changed Linear identity " + missing.slice(0, 10).map(r => r.id))
  }
  const ordered = [...live.values()].sort((a, b) => numberOf(a) - numberOf(b))
  const selected = new Set(release)
  for (let i = 0; i < 12; i++) selected.add(ordered[(run * 12 + i) % ordered.length].id)
  const refresh = [], check = []
  for (const row of ordered) {
    const cached = old.get(row.id)
    const changed = !cached || changes(row, cached).length > 0
    const inspect = active(row) || selected.has(row.id) || changed
    if (inspect || cached?.documents.length) refresh.push(row.uuid)
    if (inspect) check.push(row.uuid)
  }
  return { refresh, check }
}

export function combine(index, rows, fresh, requested) {
  const page = new Map(fresh.map(row => [row.uuid, row]))
  if (page.size !== fresh.length || page.size !== requested.length ||
      requested.some(id => !page.has(id))) throw new Error("Incomplete refresh")
  const old = new Map(rows.map(row => [row.uuid, row]))
  const result = reconcile(index, index.map(r => page.get(r.uuid) ?? old.get(r.uuid)))
  const unexpected = []
  for (const item of fresh) {
    const before = old.get(item.uuid)
    if (before && item.updatedAt === before.updatedAt) {
      for (const key of changes(item, before)) unexpected.push(item.id + "." + key)
    }
  }
  return { result, unexpected }
}

// This is the Linear pickup contract expressed independently of aq next.
// Treat live blockers, explicit HITL markers and failed walks as a veto.
function linearPickup(todo) {
  const eligible = todo.filter(i => !i.labels.some(s => /^HITL$/i.test(s.trim()))
    && !/^\[HITL\]/i.test(i.title.trimStart())
    && !/\[qa-walk-failure:pr-\d+\]/i.test([i.title, i.description].join("\n"))
    && i.relations.blockedBy.length === 0)
  const rank = i => Number(i.priority?.value ?? i.priority) || 99
  eligible.sort((a, b) => rank(a) - rank(b) || numberOf(a) - numberOf(b))
  return { eligible: eligible.length, next: eligible[0]?.id ?? null }
}

export function compare(db, index, details, plan) {
  const flags = new Set(plan.unexpected)
  const live = indexById(index)
  const checked = new Map(details.map(row => [row.id, unsigned(row)]))
  const expected = new Set(plan.check)
  if (checked.size !== expected.size || details.some(r => !expected.has(r.uuid))) {
    throw new Error("Missing independent detail checks")
  }
  const local = new Map(db.prepare("SELECT payload FROM tickets").all().map(({ payload }) => {
    const row = JSON.parse(payload)
    return [row.id, row]
  }))
  for (const id of local.keys()) if (!live.has(id)) flags.add(id + ".missing-in-Linear")
  for (const [id, src] of live) {
    if (!local.has(id)) flags.add(id + ".missing-in-Leisure")
    else for (const k of changes(src, local.get(id))) flags.add(id + "." + k)
  }
  for (const [id, detail] of checked) {
    if (!local.has(id)) continue
    const brief = ticket(db, id)
    for (const k of changes(detail, brief)) flags.add(id + "." + k)
    if (ticket(db, detail.url).uuid !== detail.uuid) flags.add(id + ".link")
    if (search(db, id, 1)[0]?.id !== id) flags.add(id + ".search")
  }
  const lanes = {}
  for (const state of ["Todo", "Ready for QA", "Awaiting Deployment", "Deployed", "Done"]) {
    const source = [...live.values()].filter(i => !i.archivedAt && i.status === state)
    const remote = source.map(i => i.id).sort()
    const mirror = board(db, state, -1).map(i => i.id).sort()
    if (encode(remote) !== encode(mirror)) flags.add("lane." + state)
    lanes[state] = source.length
  }
  const todo = [...live.values()].filter(i => !i.archivedAt && i.status === "Todo")
  const next = pickup(db)
  if (todo.some(i => !checked.has(i.id))) flags.add("pickup.changed-during-check")
  else {
    const reference = linearPickup(todo.map(i => checked.get(i.id)))
    if (reference.next !== next.next || reference.eligible !== next.eligible) flags.add("pickup")
  }
  for (const id of plan.cycle?.ids ?? []) {
    const item = live.get(id)
    if (!item) flags.add(id + ".release-reference")
    else if ((plan.justTagged || plan.previousFlags?.includes(id + ".production-status-review"))
      && !["Deployed", "Done"].includes(item.status)) {
      flags.add(id + ".production-status-review")
    }
  }
  return { total: live.size, briefs: checked.size, lanes,
    eligible: next.eligible, next: next.next, flags: [...flags].sort() }
}
