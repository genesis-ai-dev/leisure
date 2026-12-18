#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs, stripVTControlCharacters } from "node:util"
import { spawn } from "node:child_process"
import { audit, download, home, install, meta, openLedger } from "./local.mjs"
import { context, read, route } from "./client.mjs"
import { formatBrief, formatList } from "./format.mjs"
import { cacheFiles } from "./files.mjs"

const help = `Leisure · read-only Linear ticket mirror
  aq open                  Explore the offline replica in your browser
  aq open --account        Sign in with an authorized account
  aq route <operation>     Find the Linear tool for a live change
  aq context <read> ...    Check mirror freshness or return a Linear fallback
  aq rehearse              Exercise an isolated LAB ticket and replay it
  aq lab help              Work with private drafts and rehearsal tickets
  aq sync                  Download the latest published snapshot
  aq verify                Recalculate the local fingerprint and counts
  aq status                Show the local snapshot and timestamp
  aq shadow                Show the last Linear comparison and release
  aq brief AQU-123         Show a ticket by ID, UUID or Linear URL
  aq search voice rename   Search titles, descriptions, labels and comments
  aq list "Ready for QA"   List active tickets in a workflow state
  aq next                  Preview eligible work without claiming it
  --files                  Also sync or verify private uploads
  --json                   Include full records and snapshot information
  --limit N                Show up to N results (default 20)`

function show(result) {
  console.log(stripVTControlCharacters(result)
    // eslint-disable-next-line no-control-regex -- Strip terminal controls from untrusted text.
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ""))
}

async function main() {
  const { positionals: [cmd, ...args], values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" }, limit: { type: "string", default: "20" },
      files: { type: "boolean" },
      account: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (!cmd || values.help || cmd === "help") return show(help)
  if (cmd === "open") {
    const { explorer } = await import("./explorer.mjs")
    const { url, server } = await explorer({ account: values.account })
    const program = process.platform === "darwin" ? "/usr/bin/open" : "xdg-open"
    const child = spawn(program, [url], { stdio: "ignore" })
    child.on("close", code => {
      if (code !== 0) {
        server.close()
        show("Could not open your browser.")
        process.exitCode = 1
      } else show("Leisure is open. Press Ctrl+C to stop. Idle sessions end after 30 minutes.")
    })
    child.on("error", () => server.close())
    process.once("SIGINT", () => server.close())
    return
  }
  if (cmd === "route") {
    const result = route(args.join(" "))
    return show(values.json ? JSON.stringify({ result }) : result.provider + " · " + result.tool)
  }
  if (cmd === "lab" || cmd === "rehearse") {
    const { lab, rehearse } = await import("./lab.mjs")
    const result = cmd === "lab" ? lab(args) : rehearse()
    return show(values.json ? JSON.stringify({ rehearsal: true, result }) :
      typeof result === "string" ? result : JSON.stringify(result, null, 2))
  }
  const limit = Number(values.limit)
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid limit")
  if (cmd === "context") {
    return show(JSON.stringify(context(args[0], args.slice(1).join(" "), limit)))
  }
  if (!["sync","verify","status","shadow","brief","search","list","next"].includes(cmd)) {
    throw new Error("Unknown command. See aq help.")
  }
  const db = openLedger(home, cmd === "sync")
  try {
    const before = meta(db)
    if (cmd === "sync") {
      const token = process.env.LEISURE_TOKEN ||
        readFileSync(join(home, "device.token"), "utf8").trim()
      const data = await download(token)
      if (values.files) await cacheFiles(join(home, "files"), data.rows, token)
      install(db, data, before?.digest)
    }
    if (cmd === "verify" || cmd === "sync") {
      const report = audit(db)
      if (values.files) {
        const rows = db.prepare("SELECT payload FROM tickets").all()
        report.verifiedFiles = await cacheFiles(join(home, "files"),
          rows.map(row => JSON.parse(row.payload)))
      }
      return show(JSON.stringify(report, null, 2))
    }
    db.exec("BEGIN")
    const { snapshot: info, result } = read(db, cmd, args.join(" "), limit)
    let formatted
    switch (cmd) {
      case "shadow": {
        const report = result
        const { stale } = report
        formatted = [
          `Comparison ${report.run} · ${report.checked}${stale ? " · STALE" : ""}`,
          `${report.total} tickets · ${report.briefs} full briefs · ${report.eligible} eligible`,
          report.branch || "Waiting for a new release branch",
          report.tag ? `Production tag ${report.tag}` : `Baseline ${report.baseline ?? "pending"}`,
          `${report.flags.length} current flags · ${report.flaggedRuns} checks with flags`,
          ...report.flags,
        ].join("\n")
        break
      }
      case "brief":
        formatted = formatBrief(result)
        break
      case "search":
      case "list":
        formatted = formatList(result) || "No matches"
        break
      case "next":
        formatted = [
          `Preview only · ${result.eligible} eligible · ${result.held.length} held`,
          result.next ? `Next candidate: ${result.next}` : "No eligible work",
          ...result.held.map(i => `${i.id}  ${i.reason}`),
        ].join("\n")
        break
      case "status":
        formatted = `SHA-256  ${info.digest}`
    }
    if (values.json) return show(JSON.stringify({ snapshot: info, result }))
    show(`Linear snapshot · ${info.captured} · ${info.total} tickets\n\n${formatted}`)
  } finally {
    db.close()
  }
}

process.umask(0o077)
main().catch(err => {
  show(`Leisure: ${err.message}`)
  process.exitCode = 1
})
