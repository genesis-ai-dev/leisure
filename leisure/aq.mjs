#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs, stripVTControlCharacters } from "node:util"
import { spawn } from "node:child_process"
import { audit, download, home, indexRows, install, matches, meta, openLedger, ticket } from "./local.mjs"
import { context, read, route } from "./client.mjs"
import { formatBrief, formatCycles, formatFolders, formatList, formatTags } from "./format.mjs"
import { cacheFiles } from "./files.mjs"
import {
  addTicketTag, createCycle, createFolder, createTag, deleteCycle, deleteFolder, deleteTag,
  enrichTicket, filterAndPage, findCycle, findFolder, loadOrgState, nextCycleFor,
  planExpiredRollover, removeTicketTag, rolloverCycle, rolloverExpiredCycles,
  setTicketCycle, setTicketFolder, updateCycle, updateFolder, updateTag,
} from "./organize.mjs"
import {
  addLocalComment, createLocalTicket, deleteLocalTicket, getLocalTicket,
  localIndexRows, mergeIndexRows, searchLocalIndexRows, updateLocalTicket,
} from "./tickets.mjs"

const help = `Leisure · Linear ticket mirror with local organization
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
  aq create <title>        Create a Leisure ticket (AQU-###)
  aq ticket <action> ...   create, update, comment, delete Leisure tickets
  aq search voice rename   Search titles, descriptions, labels and comments
  aq list [status]         List tickets (filter by status, --cycle, --folder, --tag)
  aq next                  Preview eligible work without claiming it
  aq cycles                List cycles and progress
  aq cycle <action> ...    create, update, show, assign, unassign, rollover [from [to]], delete
  aq folders               List folders and ticket counts
  aq folder <action> ...   create, rename, update, show, assign, unassign, delete
  aq tags                  List all tags (Linear labels + custom tags)
  aq tag <action> ...      add, remove, create, rename, update, delete
  --status <status>        Ticket status (default: Todo)
  --priority <0-4|name>    Ticket priority (None, Urgent, High, Medium, Low)
  --assignee <name>        Ticket assignee
  --project <name>         Ticket project
  --title <text>           Updated ticket title
  --author <name>          Comment author
  --archive / --unarchive  Archive or unarchive a Leisure ticket
  --cycle <ref|none>       Filter list/search by cycle number, name, ID or "none"
  --folder <ref|none>      Filter list/search by folder name, ID or "none"
  --tag <name>             Filter list/search by tag (repeatable)
  --any-tag                Match tickets with any selected --tag (default: all)
  --start / --end          Cycle start/end dates (YYYY-MM-DD)
  --description <text>     Optional ticket, cycle or folder description
  --color <name>           Folder or tag color (pine, teal, amber, indigo, coral, plum, sage, slate)
  --files                  Also sync or verify private uploads
  --json                   Include full records and snapshot information
  --limit N                Show up to N results (default 20)`

function show(result) {
  console.log(stripVTControlCharacters(result)
    // eslint-disable-next-line no-control-regex -- Strip terminal controls from untrusted text.
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ""))
}

async function filteredTickets(db, { query = "", status = "", cycle, folder, tags = [], anyTag = false, limit = 20 }) {
  const org = await loadOrgState(db)
  const linearItems = query.trim() ? matches(db, query) : indexRows(db)
  const localItems = query.trim() ? await searchLocalIndexRows(db, query) : await localIndexRows(db)
  const items = mergeIndexRows(linearItems, localItems)
  const cycleId = cycle ? (cycle === "none" ? "none" : findCycle(org.cycles, cycle).id) : ""
  const folderId = folder ? (folder === "none" ? "none" : findFolder(org.folders, folder).id) : ""
  const lane = status || "All tickets"
  const filtered = filterAndPage(items, org, {
    lane, cycleId, folderId, tags, tagMode: anyTag ? "any" : "all", offset: 0,
  })
  // Collect up to limit matching items (filterAndPage pages by 50)
  const picked = []
  for (let offset = 0; offset < filtered.total && picked.length < limit; offset += 50) {
    const page = offset === 0 ? filtered : filterAndPage(items, org, {
      lane, cycleId, folderId, tags, tagMode: anyTag ? "any" : "all", offset,
    })
    picked.push(...page.items)
  }
  const results = []
  for (const item of picked.slice(0, limit)) {
    const record = item.source === "leisure"
      ? await getLocalTicket(db, item.uuid)
      : ticket(db, String(item.number))
    if (record) results.push(enrichTicket(record, org))
  }
  return results
}

async function runTicketCli(cmd, args, values) {
  const action = cmd === "create" ? "create" : (args[0] || "")
  const rest = cmd === "create" ? args : args.slice(1)
  if (!["create", "update", "comment", "delete"].includes(action)) {
    throw new Error("Unknown ticket action. Use create, update, comment or delete.")
  }
  const db = openLedger(home, true)
  try {
    const org = await loadOrgState(db)
    const resolveCycleId = ref => {
      if (ref === undefined) return undefined
      if (!ref || ref === "none") return null
      return findCycle(org.cycles, ref).id
    }
    const resolveFolderId = ref => {
      if (ref === undefined) return undefined
      if (!ref || ref === "none") return null
      return findFolder(org.folders, ref).id
    }
    if (action === "create") {
      const title = values.title || rest.join(" ").trim()
      const created = await createLocalTicket(db, {
        title,
        description: values.description ?? "",
        status: values.status,
        priority: values.priority,
        assignee: values.assignee,
        project: values.project,
        cycleId: resolveCycleId(values.cycle),
        folderId: resolveFolderId(values.folder),
        tags: values.tag ?? [],
      })
      const enriched = enrichTicket(created, await loadOrgState(db))
      return show(values.json ? JSON.stringify({ result: enriched }) : `Created ${enriched.id}  ${enriched.title}`)
    }
    if (action === "update") {
      const id = rest[0]
      if (!id) throw new Error("Specify a ticket ID")
      const archived = values.archive ? true : values.unarchive ? false : undefined
      const updated = await updateLocalTicket(db, {
        id,
        ...(values.title !== undefined ? { title: values.title } : {}),
        ...(values.description !== undefined ? { description: values.description } : {}),
        ...(values.status !== undefined ? { status: values.status } : {}),
        ...(values.priority !== undefined ? { priority: values.priority } : {}),
        ...(values.assignee !== undefined ? { assignee: values.assignee } : {}),
        ...(values.project !== undefined ? { project: values.project } : {}),
        ...(archived !== undefined ? { archived } : {}),
        ...(values.cycle !== undefined ? { cycleId: resolveCycleId(values.cycle) } : {}),
        ...(values.folder !== undefined ? { folderId: resolveFolderId(values.folder) } : {}),
      })
      const enriched = enrichTicket(updated, await loadOrgState(db))
      return show(values.json ? JSON.stringify({ result: enriched }) : `Updated ${enriched.id}  ${enriched.title}`)
    }
    if (action === "comment") {
      const [id, ...bodyParts] = rest
      if (!id) throw new Error("Specify a ticket ID and comment text")
      const res = await addLocalComment(db, {
        id, body: bodyParts.join(" "), author: values.author,
      })
      return show(values.json ? JSON.stringify({ result: res }) : `Commented on ${res.id}`)
    }
    if (action === "delete") {
      const id = rest[0]
      if (!id) throw new Error("Specify a ticket ID")
      const res = await deleteLocalTicket(db, id)
      return show(values.json ? JSON.stringify({ result: res }) : `Deleted ${res.id}`)
    }
  } finally {
    db.close()
  }
}

async function autoRollover(db, isWrite = false) {
  if (isWrite) return await rolloverExpiredCycles(db)
  const plan = await planExpiredRollover(db)
  if (!plan.moves.length) return { moved: 0, rollovers: [] }
  const writer = openLedger(home, true)
  try {
    writer.exec("BEGIN IMMEDIATE")
    const result = await rolloverExpiredCycles(writer)
    writer.exec("COMMIT")
    return result
  } catch (err) {
    if (writer.isTransaction) writer.exec("ROLLBACK")
    throw err
  } finally {
    writer.close()
  }
}

async function runOrgCli(cmd, args, values, limit) {
  const action = cmd === "cycles" || cmd === "folders" || cmd === "tags"
    ? "list" : (args[0] || "list")
  const rest = cmd === "cycles" || cmd === "folders" || cmd === "tags"
    ? args : args.slice(1)
  const kind = cmd.endsWith("s") ? cmd.slice(0, -1) : cmd
  const write = !["list", "show"].includes(action)
  if (write) openLedger(home).close()
  const db = openLedger(home, write)
  try {
    const info = meta(db)
    if (!info) throw new Error("Run aq sync first")
    if (!(kind === "cycle" && action === "rollover" && rest.length === 0)) {
      await autoRollover(db, write)
    }
    const print = (result, formatted) => show(values.json
      ? JSON.stringify({ snapshot: info, result }) : formatted)

    if (kind === "cycle") {
      if (action === "list") {
        const org = await loadOrgState(db)
        const { cycles } = filterAndPage(indexRows(db), org, {})
        return print(cycles, formatCycles(cycles))
      }
      if (action === "show") {
        const org = await loadOrgState(db)
        const target = findCycle(org.cycles, rest.join(" "))
        const { cycles } = filterAndPage(indexRows(db), org, {})
        const summary = cycles.find(c => c.id === target.id)
        const issues = await filteredTickets(db, { cycle: target.id, limit })
        return print({ cycle: summary, tickets: issues },
          `${formatCycles([summary])}\n\n${formatList(issues) || "No tickets in this cycle"}`)
      }
      if (action === "create") {
        const created = await createCycle(db, {
          name: rest.join(" ") || undefined,
          description: values.description,
          startsAt: values.start,
          endsAt: values.end,
        })
        return print(created, `Created ${formatCycles([created])}`)
      }
      if (action === "update") {
        const org = await loadOrgState(db)
        const target = findCycle(org.cycles, rest[0])
        const updated = await updateCycle(db, {
          id: target.id,
          name: rest.slice(1).join(" ") || undefined,
          description: values.description,
          startsAt: values.start,
          endsAt: values.end,
        })
        return print(updated, `Updated ${formatCycles([updated])}`)
      }
      if (action === "assign") {
        const org = await loadOrgState(db)
        const target = findCycle(org.cycles, rest.slice(1).join(" "))
        const res = await setTicketCycle(db, rest[0], target.id)
        return print(res, `Assigned ${rest[0]} to #${target.number} ${target.name}`)
      }
      if (action === "unassign") {
        const res = await setTicketCycle(db, rest[0], null)
        return print(res, `Removed ${rest[0]} from its cycle`)
      }
      if (action === "rollover") {
        if (rest.length === 0) {
          const res = await rolloverExpiredCycles(db)
          const lines = res.rollovers.map(r =>
            `Rolled over ${r.moved} incomplete ticket(s) from #${r.fromNumber} ${r.fromName} to #${r.toNumber} ${r.toName}`)
          return print(res, lines.join("\n") || "No expired cycles needed rollover")
        }
        const org = await loadOrgState(db)
        const from = findCycle(org.cycles, rest[0])
        const to = rest[1] ? findCycle(org.cycles, rest[1]) : nextCycleFor(org.cycles, from)
        if (!to) throw new Error("No next cycle available to roll into")
        const res = await rolloverCycle(db, { fromId: from.id, toId: to.id })
        return print(res, `Rolled over ${res.moved} incomplete ticket(s) from #${from.number} to #${to.number}`)
      }
      if (action === "delete") {
        const org = await loadOrgState(db)
        const target = findCycle(org.cycles, rest.join(" "))
        const res = await deleteCycle(db, target.id)
        return print(res, `Deleted cycle #${target.number} ${target.name}`)
      }
      throw new Error("Unknown cycle action. Use list, create, update, show, assign, unassign, rollover or delete.")
    }

    if (kind === "folder") {
      if (action === "list") {
        const org = await loadOrgState(db)
        const { folders } = filterAndPage(indexRows(db), org, {})
        return print(folders, formatFolders(folders))
      }
      if (action === "show") {
        const org = await loadOrgState(db)
        const target = findFolder(org.folders, rest.join(" "))
        const issues = await filteredTickets(db, { folder: target.id, limit })
        return print({ folder: target, tickets: issues },
          `Folder: ${target.name}\n\n${formatList(issues) || "No tickets in this folder"}`)
      }
      if (action === "create") {
        const created = await createFolder(db, {
          name: rest.join(" "),
          description: values.description,
          color: values.color,
        })
        return print(created, `Created folder ${created.name}`)
      }
      if (action === "rename" || action === "update") {
        const org = await loadOrgState(db)
        const target = findFolder(org.folders, rest[0])
        const updated = await updateFolder(db, {
          id: target.id,
          name: rest.slice(1).join(" ") || undefined,
          description: values.description,
          color: values.color,
        })
        return print(updated, `Updated folder ${updated.name}`)
      }
      if (action === "assign") {
        const org = await loadOrgState(db)
        const target = findFolder(org.folders, rest.slice(1).join(" "))
        const res = await setTicketFolder(db, rest[0], target.id)
        return print(res, `Moved ${rest[0]} into folder ${target.name}`)
      }
      if (action === "unassign") {
        const res = await setTicketFolder(db, rest[0], null)
        return print(res, `Removed ${rest[0]} from its folder`)
      }
      if (action === "delete") {
        const org = await loadOrgState(db)
        const target = findFolder(org.folders, rest.join(" "))
        const res = await deleteFolder(db, target.id)
        return print(res, `Deleted folder ${target.name}`)
      }
      throw new Error("Unknown folder action. Use list, create, rename, update, show, assign, unassign or delete.")
    }

    if (kind === "tag") {
      if (action === "list") {
        const org = await loadOrgState(db)
        const { tags } = filterAndPage(indexRows(db), org, {})
        return print(tags, formatTags(tags))
      }
      if (action === "create") {
        const created = await createTag(db, { name: rest.join(" "), color: values.color })
        return print(created, `Created tag #${created.name}`)
      }
      if (action === "rename" || action === "update") {
        const updated = await updateTag(db, {
          name: rest[0],
          newName: rest.slice(1).join(" ") || undefined,
          color: values.color,
        })
        return print(updated, `Updated tag #${updated.name}`)
      }
      if (action === "add") {
        const res = await addTicketTag(db, rest[0], rest.slice(1).join(" "), values.color)
        return print(res, `Tagged ${rest[0]} with #${res.tag}`)
      }
      if (action === "remove") {
        const res = await removeTicketTag(db, rest[0], rest.slice(1).join(" "))
        return print(res, `Removed #${res.tag} from ${rest[0]}`)
      }
      if (action === "delete") {
        const res = await deleteTag(db, rest.join(" "))
        return print(res, `Deleted tag #${res.name}`)
      }
      throw new Error("Unknown tag action. Use list, create, rename, add, remove or delete.")
    }
  } finally {
    db.close()
  }
}

async function main() {
  const { positionals: [cmd, ...args], values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" }, limit: { type: "string", default: "20" },
      files: { type: "boolean" },
      account: { type: "boolean" },
      cycle: { type: "string" },
      folder: { type: "string" },
      tag: { type: "string", multiple: true },
      "any-tag": { type: "boolean" },
      status: { type: "string" },
      priority: { type: "string" },
      assignee: { type: "string" },
      project: { type: "string" },
      title: { type: "string" },
      author: { type: "string" },
      archive: { type: "boolean" },
      unarchive: { type: "boolean" },
      start: { type: "string" },
      end: { type: "string" },
      description: { type: "string" },
      color: { type: "string" },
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
  if (["cycle", "cycles", "folder", "folders", "tag", "tags"].includes(cmd)) {
    return await runOrgCli(cmd, args, values, limit)
  }
  if (cmd === "create" || cmd === "ticket") {
    return await runTicketCli(cmd, args, values)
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
      await rolloverExpiredCycles(db)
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
    if (["brief", "search", "list"].includes(cmd)) {
      await autoRollover(db, false)
    }
    db.exec("BEGIN")
    const hasOrgFilters = !!(values.cycle || values.folder || values.tag?.length)
    let info, result
    if (cmd === "list" || cmd === "search") {
      info = meta(db)
      if (!info) throw new Error("Run aq sync first")
      if (cmd === "search" && !args.join(" ").trim()) {
        throw new Error("Supply search terms")
      }
      if (cmd === "list" && !hasOrgFilters && !args.join(" ").trim()) {
        throw new Error("Supply search terms or a status")
      }
      result = await filteredTickets(db, {
        query: cmd === "search" ? args.join(" ") : "",
        status: cmd === "list" ? args.join(" ").trim() : "",
        cycle: values.cycle,
        folder: values.folder,
        tags: values.tag ?? [],
        anyTag: !!values["any-tag"],
        limit,
      })
    } else if (cmd === "brief") {
      info = meta(db)
      if (!info) throw new Error("Run aq sync first")
      const query = args.join(" ")
      let record
      try {
        record = ticket(db, query)
      } catch {
        record = await getLocalTicket(db, query)
      }
      if (!record) throw new Error("No such ticket in the offline ledger")
      result = enrichTicket(record, await loadOrgState(db))
    } else {
      ({ snapshot: info, result } = read(db, cmd, args.join(" "), limit))
    }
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
