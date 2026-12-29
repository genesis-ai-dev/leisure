#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { parseArgs, stripVTControlCharacters } from "node:util"
import { spawn } from "node:child_process"
import { localAttachmentStore } from "./attachment-store.mjs"
import {
  createTicketAttachment, deleteTicketAttachment, listTicketAttachments, readTicketAttachment,
} from "./attachments.mjs"
import { audit, download, home, indexRows, install, matches, meta, openLedger, ticket } from "./local.mjs"
import { context, read, route } from "./client.mjs"
import {
  ensureClustersFresh, findCluster, getClusterDetail, needsClusterRefresh, recomputeClusters, syncClusters,
} from "./clusters.mjs"
import {
  formatBrief, formatClusterDetail, formatClusters, formatCycles, formatFolders, formatList, formatTags,
} from "./format.mjs"
import { cacheFiles } from "./files.mjs"
import {
  addTicketTag, createCycle, createFolder, createTag, deleteCycle, deleteFolder, deleteTag,
  enrichTicket, filterAndPage, findCycle, findFolder, loadOrgState, nextCycleFor,
  planExpiredRollover, removeTicketTag, resolvePerson, rolloverCycle, rolloverExpiredCycles,
  setTicketCycle, setTicketFolder, updateCycle, updateFolder, updateTag,
} from "./organize.mjs"
import { createRemoteClient, hasRemoteCredentials } from "./remote.mjs"
import {
  addLocalComment, branchSlugForTicket, claimLocalTicket, createLocalTicket, deleteLocalTicket,
  getLocalTicket, listProjects, livePickup, localIndexRows, mergeIndexRows,
  searchLocalIndexRows, updateLocalTicket,
} from "./tickets.mjs"

const help = `Leisure · Ticket tracker CLI (shared Cloudflare D1 API + offline SQLite replica)
  aq open                  Explore the offline replica in your browser
  aq open --account        Sign in with an authorized account
  aq route <operation>     Show the Leisure tool for a ticket mutation
  aq context <read> ...    Check mirror freshness or return a fallback
  aq rehearse              Exercise an isolated LAB ticket and replay it
  aq lab help              Work with private drafts and rehearsal tickets
  aq sync                  Download the latest published snapshot
  aq verify                Recalculate the local fingerprint and counts
  aq status                Show the local snapshot and timestamp
  aq shadow                Show the last snapshot comparison and release
  aq brief AQU-123         Show a ticket by ID, UUID or URL
  aq create <title>        Create a Leisure ticket (AQU-###)
  aq ticket <action> ...   create, update, comment, delete Leisure tickets
  aq attach <AQU-###> <file>  Attach a screenshot or file to a ticket
  aq attachment <action>   list, add, download, delete ticket file attachments
  aq search voice rename   Search titles, descriptions, labels and comments
  aq list [status]         List tickets (filter by status, --hide-done, --project, --assignee, --cycle, --folder, --cluster, --tag)
  aq next                  Preview eligible Todo work without claiming it
  aq claim [AQU-123]       Take the next eligible Todo ticket, or the one named (Todo → Dispatched)
  aq projects              List projects and ticket counts
  aq clusters              List automatic ticket clusters (updated on every ticket change)
  aq cluster <action> ...  list, show <id|name>, recompute [--include-archived|--exclude-archived]
  aq cycles                List cycles and progress
  aq cycle <action> ...    create, update, show, assign, unassign, rollover [from [to]], delete
  aq folders               List folders and ticket counts
  aq folder <action> ...   create, rename, update, show, assign, unassign, delete
  aq tags                  List all tags/labels
  aq tag <action> ...      add, remove, create, rename, update, delete
  --remote / --local       Force remote Worker API or local SQLite ledger (default: remote when token is configured)
  --status / --state <s>   Ticket status (e.g. Triage, Backlog, Dev Shaped Task, Todo, Dispatched, Fixed, Ready for QA, Awaiting Deployment, Deployed, Done, Cancelled)
  --hide-done              Exclude Done, Deployed, Cancelled, Duplicate, and Archived tickets
  --priority <0-4|name>    Ticket priority (None, Urgent, High, Medium, Low)
  --assignee <name>        Ticket assignee (or --unassign to clear)
  --project <name>         Ticket project
  --title <text>           Updated ticket title
  --author <name>          Comment author
  --archive / --unarchive  Archive or unarchive a ticket
  --cycle <ref|none>       Filter/assign by cycle number, name, ID or "none"
  --folder <ref|none>      Filter/assign by folder name, ID or "none"
  --cluster <ref|none>     Filter by automatic cluster ID, name or "none"
  --include-archived       Include archived tickets when recomputing clusters
  --exclude-archived       Exclude archived tickets when recomputing clusters
  --tag / --label <name>   Filter/set tag (repeatable)
  --add-tag <name>         Add tag on ticket update (repeatable)
  --remove-tag <name>      Remove tag on ticket update (repeatable)
  --any-tag                Match tickets with any selected --tag (default: all)
  --blocked-by <AQU-###>   Set blocking ticket IDs (repeatable)
  --link <url>             Attach a link such as the pull request on ticket update (repeatable)
  --expect-status <s>      Update only if the ticket is in this status
  --start / --end          Cycle start/end dates (YYYY-MM-DD)
  --description <text>     Optional ticket, cycle or folder description
  --color <name>           Folder or tag color (pine, teal, amber, indigo, coral, plum, sage, slate)
  --files                  Also sync or verify private uploads
  --json                   Include full JSON records
  --limit N                Show up to N results (default 20)`

function show(result) {
  console.log(stripVTControlCharacters(result)
    // eslint-disable-next-line no-control-regex -- Strip terminal controls from untrusted text.
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, ""))
}

function shouldUseRemote(values) {
  if (values.local || process.env.LEISURE_LOCAL === "1") return false
  if (values.remote || process.env.LEISURE_REMOTE === "1" || process.env.LEISURE_API_URL) return true
  return hasRemoteCredentials(home)
}

function collectedTags(values) {
  return [...(values.tag ?? []), ...(values.label ?? [])]
}

async function filteredTickets(db, {
  query = "", status = "", hideDone = false, project = "", assignee = "", cycle, folder, cluster, tags = [], anyTag = false, limit = 20,
}) {
  const org = await loadOrgState(db)
  const linearItems = query.trim() ? matches(db, query) : indexRows(db)
  const localItems = query.trim() ? await searchLocalIndexRows(db, query) : await localIndexRows(db)
  const items = mergeIndexRows(linearItems, localItems)
  const cycleId = cycle ? (cycle === "none" ? "none" : findCycle(org.cycles, cycle).id) : ""
  const folderId = folder ? (folder === "none" ? "none" : findFolder(org.folders, folder).id) : ""
  const clusterId = cluster ? (cluster === "none" ? "none" : findCluster(org.clusters, cluster).id) : ""
  const lane = status || "All tickets"
  const filtered = filterAndPage(items, org, {
    lane, hideDone, cycleId, folderId, clusterId, tags, tagMode: anyTag ? "any" : "all", offset: 0,
  })
  const picked = []
  for (let offset = 0; offset < filtered.total && (project || assignee || picked.length < limit); offset += 50) {
    const page = offset === 0 ? filtered : filterAndPage(items, org, {
      lane, hideDone, cycleId, folderId, clusterId, tags, tagMode: anyTag ? "any" : "all", offset,
    })
    picked.push(...page.items)
  }
  const results = []
  for (const item of picked) {
    const record = item.source === "leisure"
      ? await getLocalTicket(db, item.uuid)
      : ticket(db, String(item.number))
    if (!record) continue
    if (project && String(record.project ?? "").trim().toLowerCase() !== project.trim().toLowerCase()) continue
    if (assignee) {
      if (assignee.trim().toLowerCase() === "none") {
        if (record.assignee) continue
      } else {
        const wanted = resolvePerson(org, assignee)?.username ?? assignee.replace(/^@+/u, "").trim()
        const actual = resolvePerson(org, record.assignee)?.username ?? String(record.assignee ?? "").trim()
        if (actual.toLowerCase() !== wanted.toLowerCase()) continue
      }
    }
    results.push({ ...enrichTicket(record, org), gitBranchName: branchSlugForTicket(record) })
    if (results.length >= limit) break
  }
  return results
}

function formatClaim(result) {
  if (result.claimed) return `Claimed ${result.ticket.id}  ${result.ticket.title}\nBranch: ${result.ticket.gitBranchName}`
  const held = result.held?.length ? ` (${result.held.length} held)` : ""
  return `Nothing claimed: ${result.reason}${held}`
}

async function runRemoteCli(cmd, args, values, limit) {
  const client = createRemoteClient({ dir: home })
  const statusVal = values.status ?? values.state
  const tags = collectedTags(values)

  if (cmd === "create" || cmd === "ticket") {
    const action = cmd === "create" ? "create" : (args[0] || "")
    const rest = cmd === "create" ? args : args.slice(1)
    if (action === "create") {
      const title = values.title || rest.join(" ").trim()
      const created = await client.createIssue({
        title,
        description: values.description ?? "",
        ...(statusVal !== undefined ? { status: statusVal } : {}),
        ...(values.priority !== undefined ? { priority: values.priority } : {}),
        ...(values.unassign ? { assignee: null } : values.assignee !== undefined ? { assignee: values.assignee } : {}),
        ...(values.project !== undefined ? { project: values.project } : {}),
        ...(values.cycle !== undefined ? { cycle: values.cycle } : {}),
        ...(values.folder !== undefined ? { folder: values.folder } : {}),
        ...(tags.length ? { tags } : {}),
        ...(values["blocked-by"]?.length ? { blockedBy: values["blocked-by"] } : {}),
      })
      return show(values.json ? JSON.stringify({ result: created }) : `Created ${created.id}  ${created.title}`)
    }
    if (action === "update") {
      const id = rest[0]
      if (!id) throw new Error("Specify a ticket ID")
      const archived = values.archive ? true : values.unarchive ? false : undefined
      const updated = await client.updateIssue(id, {
        ...(values.title !== undefined ? { title: values.title } : {}),
        ...(values.description !== undefined ? { description: values.description } : {}),
        ...(statusVal !== undefined ? { status: statusVal } : {}),
        ...(values.priority !== undefined ? { priority: values.priority } : {}),
        ...(values.unassign ? { assignee: null } : values.assignee !== undefined ? { assignee: values.assignee } : {}),
        ...(values.project !== undefined ? { project: values.project } : {}),
        ...(archived !== undefined ? { archived } : {}),
        ...(values.cycle !== undefined ? { cycle: values.cycle } : {}),
        ...(values.folder !== undefined ? { folder: values.folder } : {}),
        ...(tags.length ? { tags } : {}),
        ...(values["add-tag"]?.length ? { addTags: values["add-tag"] } : {}),
        ...(values["remove-tag"]?.length ? { removeTags: values["remove-tag"] } : {}),
        ...(values["blocked-by"]?.length ? { blockedBy: values["blocked-by"] } : {}),
        ...(values.link?.length ? { links: values.link.map(url => ({ url })) } : {}),
        ...(values["expect-status"] ? { expectedStatus: values["expect-status"] } : {}),
      })
      return show(values.json ? JSON.stringify({ result: updated }) : `Updated ${updated.id}  ${updated.title}`)
    }
    if (action === "comment") {
      const [id, ...bodyParts] = rest
      if (!id) throw new Error("Specify a ticket ID and comment text")
      const res = await client.addComment(id, bodyParts.join(" "), values.author)
      return show(values.json ? JSON.stringify({ result: res }) : `Commented on ${res.id}`)
    }
    if (action === "delete") {
      const id = rest[0]
      if (!id) throw new Error("Specify a ticket ID")
      const res = await client.deleteIssue(id)
      return show(values.json ? JSON.stringify({ result: res }) : `Deleted ${res.id}`)
    }
    throw new Error("Unknown ticket action. Use create, update, comment or delete.")
  }

  if (cmd === "attach" || cmd === "attachment" || cmd === "attachments") {
    const action = cmd === "attach" ? "add" : cmd === "attachments" ? "list" : (args[0] || "list")
    const rest = cmd === "attach" || cmd === "attachments" ? args : args.slice(1)
    const print = (result, formatted) => show(values.json ? JSON.stringify({ result }) : formatted)
    if (action === "list") {
      const ref = rest[0]
      if (!ref) throw new Error("Specify a ticket ID")
      const res = await client.listAttachments(ref)
      return print(res, res.attachments.length
        ? res.attachments.map(a => `${a.filename}  (${a.contentType}, ${a.size} B)  [${a.id}]`).join("\n")
        : "No attachments")
    }
    if (action === "add" || action === "upload") {
      const [ref, filePath] = rest
      if (!ref || !filePath) throw new Error("Specify a ticket ID and file path")
      const buf = readFileSync(filePath)
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      const res = await client.uploadAttachment(ref, {
        filename: basename(filePath),
        bytes,
      })
      return print(res, `Attached ${res.attachment.filename} (${res.attachment.size} B) to ${res.id} [${res.attachment.id}]`)
    }
    if (action === "download") {
      const [attachmentId, outPath] = rest
      if (!attachmentId || !outPath) throw new Error("Specify an attachment ID and output path")
      const res = await client.downloadAttachment(attachmentId)
      writeFileSync(outPath, res.bytes)
      return print({ id: attachmentId, path: outPath, size: res.bytes.byteLength },
        `Downloaded ${res.bytes.byteLength} B to ${outPath}`)
    }
    if (action === "delete" || action === "rm") {
      const [attachmentId, ref] = rest
      if (!attachmentId) throw new Error("Specify an attachment ID")
      const res = await client.deleteAttachment(attachmentId, ref)
      return print(res, `Deleted attachment ${res.id}`)
    }
    throw new Error("Unknown attachment action. Use list, add, download or delete.")
  }

  if (cmd === "brief") {
    const ref = args.join(" ").trim()
    if (!ref) throw new Error("Specify a ticket ID")
    const result = await client.getIssue(ref)
    return show(values.json ? JSON.stringify({ result }) : formatBrief(result))
  }

  if (cmd === "list" || cmd === "search") {
    const query = cmd === "search" ? args.join(" ").trim() : ""
    const status = cmd === "list" ? (args.join(" ").trim() || statusVal || "") : (statusVal || "")
    const res = await client.listIssues({
      query,
      status,
      hideDone: !!values["hide-done"],
      project: values.project,
      assignee: values.assignee,
      cycle: values.cycle,
      folder: values.folder,
      cluster: values.cluster,
      tags,
      anyTag: !!values["any-tag"],
      limit,
    })
    return show(values.json
      ? JSON.stringify({ total: res.total, result: res.issues })
      : (formatList(res.issues) || "No matches"))
  }

  if (cmd === "next") {
    const result = await client.nextQueue()
    if (values.json) return show(JSON.stringify({ result }))
    return show([
      `Live queue · ${result.eligible} eligible · ${result.held.length} held`,
      result.next ? `Next candidate: ${result.next}` : "No eligible work",
      ...result.held.map(i => `${i.id}  ${i.reason}`),
    ].join("\n"))
  }

  if (cmd === "claim") {
    const result = await client.claimNext({
      ...(args[0] ? { id: args[0] } : {}),
      ...(values.assignee ? { assignee: values.assignee } : {}),
    })
    return show(values.json ? JSON.stringify({ result }) : formatClaim(result))
  }

  if (cmd === "projects") {
    const { projects } = await client.listProjects()
    if (values.json) return show(JSON.stringify({ result: projects }))
    return show(projects.map(p => `${p.name}  (${p.active} active / ${p.total} total)`).join("\n") || "No projects")
  }

  if (cmd === "clusters" || cmd === "cluster") {
    const action = cmd === "clusters" ? "list" : (args[0] || "list")
    const rest = cmd === "clusters" ? args : args.slice(1)
    const print = (result, formatted) => show(values.json ? JSON.stringify({ result }) : formatted)
    if (action === "list") {
      const res = await client.listClusters()
      return print(res, formatClusters(res.clusters, res.meta))
    }
    if (action === "show") {
      const ref = rest.join(" ").trim()
      if (!ref) throw new Error("Specify a cluster ID or name")
      const detail = await client.getCluster(ref)
      return print(detail, formatClusterDetail(detail))
    }
    if (action === "recompute") {
      const includeArchived = values["include-archived"] ? true
        : values["exclude-archived"] ? false : undefined
      const res = await client.clusterAction({
        action: "recompute",
        ...(includeArchived !== undefined ? { includeArchived } : {}),
      })
      return print(res, formatClusters(res.clusters, res.meta))
    }
    throw new Error("Unknown cluster action. Use list, show or recompute.")
  }

  if (["cycle", "cycles", "folder", "folders", "tag", "tags"].includes(cmd)) {
    const action = cmd === "cycles" || cmd === "folders" || cmd === "tags" ? "list" : (args[0] || "list")
    const rest = cmd === "cycles" || cmd === "folders" || cmd === "tags" ? args : args.slice(1)
    const kind = cmd.endsWith("s") ? cmd.slice(0, -1) : cmd
    const print = (result, formatted) => show(values.json ? JSON.stringify({ result }) : formatted)

    if (kind === "cycle") {
      if (action === "list") {
        const { cycles } = await client.listCycles()
        return print(cycles, formatCycles(cycles))
      }
      if (action === "show") {
        const { cycles } = await client.listCycles()
        const target = findCycle(cycles, rest.join(" "))
        const { issues } = await client.listIssues({ cycle: target.id, limit })
        return print({ cycle: target, tickets: issues },
          `${formatCycles([target])}\n\n${formatList(issues) || "No tickets in this cycle"}`)
      }
      if (action === "create") {
        const created = await client.cycleAction({
          action: "create", name: rest.join(" ") || undefined,
          description: values.description, startsAt: values.start, endsAt: values.end,
        })
        return print(created, `Created ${formatCycles([created])}`)
      }
      if (action === "update") {
        const { cycles } = await client.listCycles()
        const target = findCycle(cycles, rest[0])
        const updated = await client.cycleAction({
          action: "update", id: target.id, name: rest.slice(1).join(" ") || undefined,
          description: values.description, startsAt: values.start, endsAt: values.end,
        })
        return print(updated, `Updated ${formatCycles([updated])}`)
      }
      if (action === "assign") {
        const { cycles } = await client.listCycles()
        const target = findCycle(cycles, rest.slice(1).join(" "))
        const res = await client.updateIssue(rest[0], { cycleId: target.id })
        return print(res, `Assigned ${rest[0]} to #${target.number} ${target.name}`)
      }
      if (action === "unassign") {
        const res = await client.updateIssue(rest[0], { cycleId: null })
        return print(res, `Removed ${rest[0]} from its cycle`)
      }
      if (action === "rollover") {
        if (rest.length === 0) {
          const res = await client.cycleAction({ action: "rollover-expired" })
          const lines = (res.rollovers ?? []).map(r =>
            `Rolled over ${r.moved} incomplete ticket(s) from #${r.fromNumber} ${r.fromName} to #${r.toNumber} ${r.toName}`)
          return print(res, lines.join("\n") || "No expired cycles needed rollover")
        }
        const { cycles } = await client.listCycles()
        const from = findCycle(cycles, rest[0])
        const to = rest[1] ? findCycle(cycles, rest[1]) : nextCycleFor(cycles, from)
        if (!to) throw new Error("No next cycle available to roll into")
        const res = await client.cycleAction({ action: "rollover", fromId: from.id, toId: to.id })
        return print(res, `Rolled over ${res.moved} incomplete ticket(s) from #${from.number} to #${to.number}`)
      }
      if (action === "delete") {
        const { cycles } = await client.listCycles()
        const target = findCycle(cycles, rest.join(" "))
        const res = await client.cycleAction({ action: "delete", id: target.id })
        return print(res, `Deleted cycle #${target.number} ${target.name}`)
      }
      throw new Error("Unknown cycle action. Use list, create, update, show, assign, unassign, rollover or delete.")
    }

    if (kind === "folder") {
      if (action === "list") {
        const { folders } = await client.listFolders()
        return print(folders, formatFolders(folders))
      }
      if (action === "show") {
        const { folders } = await client.listFolders()
        const target = findFolder(folders, rest.join(" "))
        const { issues } = await client.listIssues({ folder: target.id, limit })
        return print({ folder: target, tickets: issues },
          `Folder: ${target.name}\n\n${formatList(issues) || "No tickets in this folder"}`)
      }
      if (action === "create") {
        const created = await client.folderAction({
          action: "create", name: rest.join(" "), description: values.description, color: values.color,
        })
        return print(created, `Created folder ${created.name}`)
      }
      if (action === "rename" || action === "update") {
        const { folders } = await client.listFolders()
        const target = findFolder(folders, rest[0])
        const updated = await client.folderAction({
          action: "update", id: target.id, name: rest.slice(1).join(" ") || undefined,
          description: values.description, color: values.color,
        })
        return print(updated, `Updated folder ${updated.name}`)
      }
      if (action === "assign") {
        const { folders } = await client.listFolders()
        const target = findFolder(folders, rest.slice(1).join(" "))
        const res = await client.updateIssue(rest[0], { folderId: target.id })
        return print(res, `Moved ${rest[0]} into folder ${target.name}`)
      }
      if (action === "unassign") {
        const res = await client.updateIssue(rest[0], { folderId: null })
        return print(res, `Removed ${rest[0]} from its folder`)
      }
      if (action === "delete") {
        const { folders } = await client.listFolders()
        const target = findFolder(folders, rest.join(" "))
        const res = await client.folderAction({ action: "delete", id: target.id })
        return print(res, `Deleted folder ${target.name}`)
      }
      throw new Error("Unknown folder action. Use list, create, rename, update, show, assign, unassign or delete.")
    }

    if (kind === "tag") {
      if (action === "list") {
        const { tags: list } = await client.listTags()
        return print(list, formatTags(list))
      }
      if (action === "create") {
        const created = await client.tagAction({ action: "create", name: rest.join(" "), color: values.color })
        return print(created, `Created tag #${created.name}`)
      }
      if (action === "rename" || action === "update") {
        const updated = await client.tagAction({
          action: "update", name: rest[0], newName: rest.slice(1).join(" ") || undefined, color: values.color,
        })
        return print(updated, `Updated tag #${updated.name}`)
      }
      if (action === "add") {
        const tag = rest.slice(1).join(" ")
        const res = await client.updateIssue(rest[0], { addTags: [tag] })
        return print(res, `Tagged ${rest[0]} with #${tag}`)
      }
      if (action === "remove") {
        const tag = rest.slice(1).join(" ")
        const res = await client.updateIssue(rest[0], { removeTags: [tag] })
        return print(res, `Removed #${tag} from ${rest[0]}`)
      }
      if (action === "delete") {
        const res = await client.tagAction({ action: "delete", name: rest.join(" ") })
        return print(res, `Deleted tag #${res.name}`)
      }
      throw new Error("Unknown tag action. Use list, create, rename, add, remove or delete.")
    }
  }
}

async function runTicketCli(cmd, args, values) {
  const action = cmd === "create" ? "create" : (args[0] || "")
  const rest = cmd === "create" ? args : args.slice(1)
  const statusVal = values.status ?? values.state
  const tags = collectedTags(values)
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
        status: statusVal,
        priority: values.priority,
        assignee: values.unassign ? null : values.assignee,
        project: values.project,
        cycleId: resolveCycleId(values.cycle),
        folderId: resolveFolderId(values.folder),
        tags,
        ...(values["blocked-by"]?.length ? { blockedBy: values["blocked-by"] } : {}),
      })
      const enriched = { ...enrichTicket(created, await loadOrgState(db)), gitBranchName: branchSlugForTicket(created) }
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
        ...(statusVal !== undefined ? { status: statusVal } : {}),
        ...(values.priority !== undefined ? { priority: values.priority } : {}),
        ...(values.unassign ? { assignee: null } : values.assignee !== undefined ? { assignee: values.assignee } : {}),
        ...(values.project !== undefined ? { project: values.project } : {}),
        ...(archived !== undefined ? { archived } : {}),
        ...(values.cycle !== undefined ? { cycleId: resolveCycleId(values.cycle) } : {}),
        ...(values.folder !== undefined ? { folderId: resolveFolderId(values.folder) } : {}),
        ...(tags.length ? { tags } : {}),
        ...(values["add-tag"]?.length ? { addTags: values["add-tag"] } : {}),
        ...(values["remove-tag"]?.length ? { removeTags: values["remove-tag"] } : {}),
        ...(values["blocked-by"]?.length ? { blockedBy: values["blocked-by"] } : {}),
        ...(values.link?.length ? { links: values.link.map(url => ({ url })) } : {}),
        ...(values["expect-status"] ? { expectedStatus: values["expect-status"] } : {}),
      })
      const enriched = { ...enrichTicket(updated, await loadOrgState(db)), gitBranchName: branchSlugForTicket(updated) }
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
      const res = await deleteLocalTicket(db, id, { store: localAttachmentStore(home) })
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

async function autoRefreshClusters(db, isWrite = false) {
  if (isWrite) return await ensureClustersFresh(db)
  if (!(await needsClusterRefresh(db))) return false
  const writer = openLedger(home, true)
  try {
    writer.exec("BEGIN IMMEDIATE")
    const refreshed = await ensureClustersFresh(writer)
    writer.exec("COMMIT")
    return refreshed
  } catch (err) {
    if (writer.isTransaction) writer.exec("ROLLBACK")
    throw err
  } finally {
    writer.close()
  }
}

async function runOrgCli(cmd, args, values, limit) {
  const action = cmd === "cycles" || cmd === "folders" || cmd === "tags" || cmd === "clusters"
    ? "list" : (args[0] || "list")
  const rest = cmd === "cycles" || cmd === "folders" || cmd === "tags" || cmd === "clusters"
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
    if (kind === "cluster" && action !== "recompute") {
      await autoRefreshClusters(db, write)
    }
    const print = (result, formatted) => show(values.json
      ? JSON.stringify({ snapshot: info, result }) : formatted)

    if (kind === "cluster") {
      if (action === "list") {
        const org = await loadOrgState(db)
        const summary = filterAndPage(mergeIndexRows(indexRows(db), await localIndexRows(db)), org, {})
        const res = {
          meta: org.clusterMeta,
          clusters: summary.clusters,
          unclustered: summary.unassigned.cluster,
        }
        return print(res, formatClusters(res.clusters, res.meta))
      }
      if (action === "show") {
        const ref = rest.join(" ").trim()
        if (!ref) throw new Error("Specify a cluster ID or name")
        const detail = await getClusterDetail(db, ref)
        return print(detail, formatClusterDetail(detail))
      }
      if (action === "recompute") {
        const includeArchived = values["include-archived"] ? true
          : values["exclude-archived"] ? false : undefined
        const res = await recomputeClusters(db, { includeArchived, force: true })
        return print(res, formatClusters(res.clusters, res.meta))
      }
      throw new Error("Unknown cluster action. Use list, show or recompute.")
    }

    if (kind === "cycle") {
      if (action === "list") {
        const org = await loadOrgState(db)
        const { cycles } = filterAndPage(mergeIndexRows(indexRows(db), await localIndexRows(db)), org, {})
        return print(cycles, formatCycles(cycles))
      }
      if (action === "show") {
        const org = await loadOrgState(db)
        const target = findCycle(org.cycles, rest.join(" "))
        const { cycles } = filterAndPage(mergeIndexRows(indexRows(db), await localIndexRows(db)), org, {})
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
        const { folders } = filterAndPage(mergeIndexRows(indexRows(db), await localIndexRows(db)), org, {})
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
        const { tags } = filterAndPage(mergeIndexRows(indexRows(db), await localIndexRows(db)), org, {})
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
      remote: { type: "boolean" },
      local: { type: "boolean" },
      cycle: { type: "string" },
      folder: { type: "string" },
      cluster: { type: "string" },
      "include-archived": { type: "boolean" },
      "exclude-archived": { type: "boolean" },
      tag: { type: "string", multiple: true },
      label: { type: "string", multiple: true },
      "add-tag": { type: "string", multiple: true },
      "remove-tag": { type: "string", multiple: true },
      "any-tag": { type: "boolean" },
      "blocked-by": { type: "string", multiple: true },
      link: { type: "string", multiple: true },
      "expect-status": { type: "string" },
      status: { type: "string" },
      state: { type: "string" },
      "hide-done": { type: "boolean" },
      priority: { type: "string" },
      assignee: { type: "string" },
      unassign: { type: "boolean" },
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

  const remoteCapable = [
    "create", "ticket", "attach", "attachment", "attachments", "brief", "list", "search", "next", "claim", "projects",
    "cycle", "cycles", "folder", "folders", "tag", "tags", "cluster", "clusters",
  ]
  if (remoteCapable.includes(cmd) && shouldUseRemote(values)) {
    return await runRemoteCli(cmd, args, values, limit)
  }

  if (cmd === "attach" || cmd === "attachment" || cmd === "attachments") {
    const action = cmd === "attach" ? "add" : cmd === "attachments" ? "list" : (args[0] || "list")
    const rest = cmd === "attach" || cmd === "attachments" ? args : args.slice(1)
    const store = localAttachmentStore(home)
    const print = (result, formatted) => show(values.json ? JSON.stringify({ result }) : formatted)
    const write = action === "add" || action === "upload" || action === "delete" || action === "rm"
    const db = openLedger(home, write)
    try {
      if (action === "list") {
        const ref = rest[0]
        if (!ref) throw new Error("Specify a ticket ID")
        const res = await listTicketAttachments(db, ref)
        return print(res, res.attachments.length
          ? res.attachments.map(a => `${a.filename}  (${a.contentType}, ${a.size} B)  [${a.id}]`).join("\n")
          : "No attachments")
      }
      if (action === "add" || action === "upload") {
        const [ref, filePath] = rest
        if (!ref || !filePath) throw new Error("Specify a ticket ID and file path")
        const buf = readFileSync(filePath)
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        const res = await createTicketAttachment(db, {
          ticketRef: ref,
          filename: basename(filePath),
          bytes,
          store,
        })
        return print(res, `Attached ${res.attachment.filename} (${res.attachment.size} B) to ${res.id} [${res.attachment.id}]`)
      }
      if (action === "download") {
        const [attachmentId, outPath] = rest
        if (!attachmentId || !outPath) throw new Error("Specify an attachment ID and output path")
        const loaded = await readTicketAttachment(db, attachmentId, { store })
        writeFileSync(outPath, loaded.body)
        return print({ id: attachmentId, path: outPath, size: loaded.attachment.size },
          `Downloaded ${loaded.attachment.filename} (${loaded.attachment.size} B) to ${outPath}`)
      }
      if (action === "delete" || action === "rm") {
        const [attachmentId, ref] = rest
        if (!attachmentId) throw new Error("Specify an attachment ID")
        const res = await deleteTicketAttachment(db, attachmentId, { ticketRef: ref, store })
        return print(res, `Deleted attachment ${res.id}`)
      }
      throw new Error("Unknown attachment action. Use list, add, download or delete.")
    } finally {
      db.close()
    }
  }

  if (["cycle", "cycles", "folder", "folders", "tag", "tags", "cluster", "clusters"].includes(cmd)) {
    return await runOrgCli(cmd, args, values, limit)
  }
  if (cmd === "create" || cmd === "ticket") {
    return await runTicketCli(cmd, args, values)
  }
  if (cmd === "claim") {
    const db = openLedger(home, true)
    try {
      const claimed = await claimLocalTicket(db, {
        ...(args[0] ? { id: args[0] } : {}),
        ...(values.assignee ? { assignee: values.assignee } : {}),
      }, await loadOrgState(db))
      const result = claimed.claimed
        ? { claimed: true, ticket: {
          ...enrichTicket(claimed.ticket, await loadOrgState(db)),
          gitBranchName: branchSlugForTicket(claimed.ticket),
        } }
        : claimed
      return show(values.json ? JSON.stringify({ result }) : formatClaim(result))
    } finally {
      db.close()
    }
  }
  if (cmd === "projects") {
    const db = openLedger(home, false)
    try {
      const projects = await listProjects(db)
      if (values.json) return show(JSON.stringify({ result: projects }))
      return show(projects.map(p => `${p.name}  (${p.active} active / ${p.total} total)`).join("\n") || "No projects")
    } finally {
      db.close()
    }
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
      await syncClusters(db)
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
      await autoRefreshClusters(db, false)
    }
    db.exec("BEGIN")
    const tags = collectedTags(values)
    const statusVal = values.status ?? values.state
    const hasOrgFilters = !!(values.cycle || values.folder || values.cluster || tags.length || values.project || values.assignee || values["hide-done"])
    let info, result
    if (cmd === "list" || cmd === "search") {
      info = meta(db)
      if (!info) throw new Error("Run aq sync first")
      if (cmd === "search" && !args.join(" ").trim()) {
        throw new Error("Supply search terms")
      }
      if (cmd === "list" && !hasOrgFilters && !args.join(" ").trim() && !statusVal) {
        throw new Error("Supply search terms or a status")
      }
      result = await filteredTickets(db, {
        query: cmd === "search" ? args.join(" ") : "",
        status: cmd === "list" ? (args.join(" ").trim() || statusVal || "") : (statusVal || ""),
        hideDone: !!values["hide-done"],
        project: values.project ?? "",
        assignee: values.assignee ?? "",
        cycle: values.cycle,
        folder: values.folder,
        cluster: values.cluster,
        tags,
        anyTag: !!values["any-tag"],
        limit,
      })
    } else if (cmd === "brief") {
      info = meta(db)
      if (!info) throw new Error("Run aq sync first")
      const query = args.join(" ")
      let record = await getLocalTicket(db, query)
      if (!record) {
        try {
          record = ticket(db, query)
        } catch { /* missing */ }
      }
      if (!record) throw new Error("No such ticket in the offline ledger")
      result = { ...enrichTicket(record, await loadOrgState(db)), gitBranchName: branchSlugForTicket(record) }
    } else if (cmd === "next") {
      info = meta(db)
      if (!info) throw new Error("Run aq sync first")
      result = await livePickup(db, await loadOrgState(db))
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
    show(`Leisure ledger · ${info.captured} · ${info.total} snapshot tickets\n\n${formatted}`)
  } finally {
    db.close()
  }
}

process.umask(0o077)
main().catch(err => {
  show(`Leisure: ${err.message}`)
  process.exitCode = 1
})
