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
  { id: "default-canceled", name: "Canceled", category: "canceled", color: "slate", position: 10 },
  { id: "default-duplicate", name: "Duplicate", category: "canceled", color: "slate", position: 11 },
]

export const lanes = DEFAULT_STATUSES.map(s => s.name)

export function pageOf(found, lane, offset, statusNames = lanes, limit = 50) {
  const counts = new Map(statusNames.map(name => [name, 0]))
  const extra = new Map()
  let archivedCount = 0
  const selected = found.filter(item => {
    if (item.archived) {
      archivedCount++
      return lane === "All tickets" || lane === "Archived"
    }
    const name = item.status
    if (counts.has(name)) counts.set(name, counts.get(name) + 1)
    else extra.set(name, (extra.get(name) ?? 0) + 1)
    return lane === "All tickets" || lane === name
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
