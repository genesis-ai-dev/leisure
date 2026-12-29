export const DEFAULT_STATUSES = [
  { id: "default-triage", name: "Triage", category: "triage", color: "slate", position: 0 },
  { id: "default-backlog", name: "Backlog", category: "backlog", color: "slate", position: 1 },
  { id: "default-dev-shaped-task", name: "Dev Shaped Task", category: "todo", color: "indigo", position: 2 },
  { id: "default-todo", name: "Todo", category: "todo", color: "slate", position: 3 },
  { id: "default-dispatched", name: "Dispatched", category: "in_progress", color: "amber", position: 4 },
  { id: "default-fixed", name: "Fixed", category: "in_progress", color: "plum", position: 5 },
  { id: "default-ready-for-qa", name: "Ready for QA", category: "in_progress", color: "plum", position: 6 },
  { id: "default-awaiting-deployment", name: "Awaiting Deployment", category: "in_progress", color: "teal", position: 7 },
  { id: "default-deployed", name: "Deployed", category: "done", color: "pine", position: 8 },
  { id: "default-done", name: "Done", category: "done", color: "pine", position: 9 },
  { id: "default-canceled", name: "Cancelled", category: "canceled", color: "slate", position: 10 },
  { id: "default-duplicate", name: "Duplicate", category: "canceled", color: "slate", position: 11 },
]

export const lanes = DEFAULT_STATUSES.map(s => s.name)

const DEFAULT_TERMINAL_STATUSES = new Set([
  ...DEFAULT_STATUSES.filter(s => s.category === "done" || s.category === "canceled").map(s => s.name.toLowerCase()),
  "canceled",
])

export function normalizeStatusName(name, statusNames = lanes) {
  if (typeof name !== "string") return name
  const trimmed = name.trim()
  if (!trimmed) return trimmed
  const list = Array.isArray(statusNames) && statusNames.length ? statusNames : lanes
  const exact = list.find(s => s.toLowerCase() === trimmed.toLowerCase())
  if (exact) return exact
  if (trimmed.toLowerCase() === "canceled") {
    const british = list.find(s => s.toLowerCase() === "cancelled")
    if (british) return british
  }
  return trimmed
}

export function pageOf(found, lane, offset, statusNames = lanes, limit = 50, { hideDone = false, isTerminal } = {}) {
  const targetLane = lane === "All tickets" || lane === "Archived"
    ? lane
    : normalizeStatusName(lane, statusNames)
  const checkTerminal = typeof isTerminal === "function"
    ? isTerminal
    : name => DEFAULT_TERMINAL_STATUSES.has(String(name ?? "").toLowerCase())
  const counts = new Map(statusNames.map(name => [name, 0]))
  const extra = new Map()
  let archivedCount = 0
  const selected = found.filter(item => {
    if (item.archived) {
      archivedCount++
      if (hideDone) return false
      return targetLane === "All tickets" || targetLane === "Archived"
    }
    const name = normalizeStatusName(item.status, statusNames)
    if (counts.has(name)) counts.set(name, counts.get(name) + 1)
    else extra.set(name, (extra.get(name) ?? 0) + 1)
    if (hideDone && checkTerminal(name)) return false
    return targetLane === "All tickets" || targetLane === name
  })
  const pageLimit = Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, 500) : 50
  const slice = selected.slice(offset, offset + pageLimit)
  return {
    lanes: [
      { name: "All tickets", count: found.length },
      ...Array.from(counts, ([name, count]) => ({ name, count })),
      ...Array.from(extra, ([name, count]) => ({ name, count })),
      { name: "Archived", count: archivedCount },
    ],
    total: selected.length,
    numbers: slice.map(row => row.number),
    items: slice,
  }
}
