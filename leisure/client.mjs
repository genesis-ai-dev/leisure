import { readFileSync } from "node:fs"
import { join } from "node:path"
import { board, home, meta, openLedger, pickup, search, ticket } from "./local.mjs"

// The lab has no entry in this routing table. The caller's existing Linear
// connector retains its own credentials and preflight rules.
export function route(operation) {
  const tools = {
    create: "save_issue", claim: "save_issue",
    transition: "save_issue", comment: "save_comment",
  }
  if (!Object.hasOwn(tools, operation)) throw new Error("Unknown operation")
  return { provider: "linear", tool: tools[operation] }
}

export function comparison(info, dir = home, now = Date.now()) {
  const report = JSON.parse(readFileSync(join(dir, "shadow.json"), "utf8"))
  delete report.cycle
  const age = now - Date.parse(report.checked)
  const stale = report.digest !== info.digest || !(age >= 0 && age <= 1800000)
  return { ...report, stale }
}

export function read(db, cmd, query = "", limit = 20, dir = home) {
  const snapshot = meta(db)
  if (!snapshot) throw new Error("Run aq sync first")
  let result
  switch (cmd) {
    case "shadow": result = comparison(snapshot, dir); break
    case "brief": result = ticket(db, query); break
    case "list":
    case "search":
      if (!query) throw new Error("Supply search terms or a status")
      result = cmd === "search" ? search(db, query, limit) : board(db, query, limit)
      break
    case "next": result = pickup(db); break
    case "status": result = snapshot; break
    default: throw new Error("Unknown read operation")
  }
  return { snapshot, result }
}

// Check comparison and data against one database snapshot. Fallback is
// explicit so the caller can use its own authenticated Linear connection.
export function context(cmd, query, limit, dir = home) {
  if (!["brief", "search", "list", "next"].includes(cmd)) {
    throw new Error("Expected brief, search, list or next")
  }
  const fallback = reason => ({
    provider: "linear", tool: cmd === "brief" ? "get_issue" : "list_issues", reason,
  })
  let db
  try {
    db = openLedger(dir)
    db.exec("BEGIN")
    const info = meta(db)
    const check = comparison(info, dir)
    if (check.stale || check.total !== info.total) return fallback("stale or incomplete")
    if (!Array.isArray(check.flags) || check.flags.length) return fallback("unverified")
    return { provider: "leisure", ...read(db, cmd, query, limit, dir) }
  } catch {
    return fallback("local comparison or ticket unavailable")
  } finally {
    db?.close()
  }
}
