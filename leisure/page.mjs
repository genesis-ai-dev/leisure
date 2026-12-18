export const lanes = ["Triage", "Backlog", "Todo", "Dispatched", "Fixed", "Ready for QA",
  "Awaiting Deployment", "Deployed", "Done", "Canceled", "Duplicate"]

export function pageOf(found, lane, offset) {
  const counts = new Map(lanes.map(name => [name, 0]))
  counts.set("Archived", 0)
  const selected = found.filter(item => {
    const name = item.archived ? "Archived" : item.status
    counts.set(name, (counts.get(name) ?? 0) + 1)
    return lane === "All tickets" || lane === name
  })
  const slice = selected.slice(offset, offset + 50)
  return {
    lanes: [{ name: "All tickets", count: found.length },
      ...Array.from(counts, ([name, count]) => ({ name, count }))],
    total: selected.length,
    numbers: slice.map(row => row.number),
    items: slice,
  }
}
