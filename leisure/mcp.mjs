#!/usr/bin/env node
// Pure Node.js stdio MCP server for Leisure tickets (no external dependencies).
// Talks to the shared Leisure Worker API by default (LEISURE_API_URL + LEISURE_TOKEN or device.token),
// or to a local SQLite ledger when LEISURE_LOCAL=1.
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { createInterface } from "node:readline"
import { pathToFileURL } from "node:url"
import { localAttachmentStore } from "./attachment-store.mjs"
import {
  createTicketAttachment, decodeBase64Bytes, deleteTicketAttachment, listTicketAttachments,
} from "./attachments.mjs"
import { home, openLedger } from "./local.mjs"
import {
  ensureClustersFresh, findCluster, getClusterDetail, handleClusterAction, needsClusterRefresh,
} from "./clusters.mjs"
import {
  enrichTicket, filterAndPage, findCycle, findFolder, handleOrgAction,
  listStatuses, loadOrgState, resolvePerson, rolloverExpiredCycles,
} from "./organize.mjs"
import { createRemoteClient, hasRemoteCredentials } from "./remote.mjs"
import {
  addLocalComment, branchSlugForTicket, claimLocalTicket, createLocalTicket, deleteLocalTicket,
  fetchTicketsByIndex, getAnyTicket, listProjects, listUnifiedIndex, livePickup,
  updateLocalTicket,
} from "./tickets.mjs"

const SERVER_INFO = { name: "leisure", version: "1.0.0" }
const PROTOCOL_VERSION = "2024-11-05"

export const TOOLS = [
  {
    name: "get_issue",
    description: "Fetch a single Leisure ticket by ID (e.g. AQU-123) or UUID, including description, status, tags, cycle, folder, comments, relations, status history, and suggested gitBranchName.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Ticket ID (AQU-###), number, or UUID" },
      },
      required: ["id"],
    },
  },
  {
    name: "list_issues",
    description: "List or search Leisure tickets with optional filters (query, status/state, project, assignee, labels/tags, cycle, folder, cluster, includeArchived, limit, offset).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search terms or exact AQU-### ID" },
        status: { type: "string", description: "Filter by status (Triage, Backlog, Todo, Dispatched, Fixed, Ready for QA, Awaiting Deployment, Deployed, Done, Canceled, Duplicate, Archived)" },
        state: { type: "string", description: "Alias for status" },
        project: { type: "string", description: "Filter by project name (exact, case-insensitive)" },
        assignee: { type: "string", description: "Filter by assignee name, or 'none' for unassigned" },
        labels: { type: "array", items: { type: "string" }, description: "Filter by tags/labels" },
        tags: { type: "array", items: { type: "string" }, description: "Alias for labels" },
        tagMode: { type: "string", enum: ["all", "any"], description: "Match all tags (default) or any tag" },
        cycle: { type: "string", description: "Filter by cycle number, name, ID, or 'none'" },
        folder: { type: "string", description: "Filter by folder name, ID, or 'none'" },
        cluster: { type: "string", description: "Filter by automatic cluster ID, name, or 'none' for unclustered tickets" },
        includeArchived: { type: "boolean", description: "Include archived tickets (default false)" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Max results (default 50)" },
        offset: { type: "integer", minimum: 0, description: "Pagination offset (default 0)" },
      },
    },
  },
  {
    name: "save_issue",
    description: "Create a new Leisure ticket (when id is omitted) or update an existing ticket (when id is provided). Supports setting status/state, priority, assignee (null to clear), project, labels/tags, cycle, folder, relations, links, and archive state. To take a Todo ticket, use claim_issue instead of setting status to Dispatched.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing ticket ID (AQU-###) or UUID to update; omit to create a new ticket" },
        title: { type: "string", description: "Ticket title (required when creating)" },
        description: { type: "string", description: "Markdown description" },
        status: { type: "string", description: "Workflow status (e.g. Triage, Backlog, Todo, Dispatched, Fixed, Ready for QA, Awaiting Deployment, Deployed, Done, Canceled, Duplicate)" },
        state: { type: "string", description: "Alias for status" },
        priority: {
          oneOf: [{ type: "integer", minimum: 0, maximum: 4 }, { type: "string" }],
          description: "Priority 0-4 or None, Urgent, High, Medium, Low",
        },
        assignee: { type: ["string", "null"], description: "Assignee name, or null to unassign" },
        project: { type: ["string", "null"], description: "Project name (e.g. Prototype Debugging, Editor V1), or null to clear" },
        labels: { type: "array", items: { type: "string" }, description: "Tags/labels (on create: initial tags; on update: replaces tags)" },
        tags: { type: "array", items: { type: "string" }, description: "Alias for labels" },
        addLabels: { type: "array", items: { type: "string" }, description: "Tags/labels to add without replacing existing tags (update only)" },
        removeLabels: { type: "array", items: { type: "string" }, description: "Tags/labels to remove (update only)" },
        cycle: { type: ["string", "null"], description: "Cycle number, name, ID, or null/'none' to clear" },
        folder: { type: ["string", "null"], description: "Folder name, ID, or null/'none' to clear" },
        archived: { type: "boolean", description: "Archive or unarchive the ticket" },
        blockedBy: { type: "array", items: { type: "string" }, description: "Blocking ticket IDs (AQU-###)" },
        blocks: { type: "array", items: { type: "string" }, description: "Blocked ticket IDs (AQU-###)" },
        relatedTo: { type: "array", items: { type: "string" }, description: "Related ticket IDs (AQU-###)" },
        links: {
          type: "array",
          items: {
            type: "object",
            properties: { url: { type: "string" }, title: { type: "string" } },
            required: ["url"],
          },
          description: "Links to attach, such as the pull request ([{url, title}], https only). Append-only: existing links are kept and a repeated URL is ignored",
        },
        expectedStatus: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          description: "Update only if the ticket is currently in this status (or one of these). Otherwise nothing changes and the call fails with a conflict (update only)",
        },
        comment: { type: "string", description: "Markdown comment stored in the same write as the update (update only)" },
      },
    },
  },
  {
    name: "save_comment",
    description: "Post a Markdown comment on a Leisure ticket.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "string", description: "Ticket ID (AQU-###) or UUID" },
        id: { type: "string", description: "Alias for issueId" },
        body: { type: "string", description: "Comment text in Markdown" },
        author: { type: "string", description: "Optional author label" },
      },
      required: ["body"],
    },
  },
  {
    name: "list_comments",
    description: "List comments on a Leisure ticket.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "string", description: "Ticket ID (AQU-###) or UUID" },
        id: { type: "string", description: "Alias for issueId" },
      },
    },
  },
  {
    name: "list_attachments",
    description: "List uploaded file and screenshot attachments on a Leisure ticket.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "string", description: "Ticket ID (AQU-###) or UUID" },
        id: { type: "string", description: "Alias for issueId" },
      },
    },
  },
  {
    name: "upload_attachment",
    description: "Attach a screenshot or file to a Leisure ticket. Provide either a local filePath or base64-encoded dataBase64 with filename.",
    inputSchema: {
      type: "object",
      properties: {
        issueId: { type: "string", description: "Ticket ID (AQU-###) or UUID" },
        id: { type: "string", description: "Alias for issueId" },
        filePath: { type: "string", description: "Local filesystem path to upload" },
        filename: { type: "string", description: "Filename (defaults to basename of filePath when filePath is given)" },
        contentType: { type: "string", description: "Optional MIME type (e.g. image/png, application/pdf)" },
        dataBase64: { type: "string", description: "Base64-encoded file bytes (alternative to filePath)" },
      },
    },
  },
  {
    name: "delete_attachment",
    description: "Delete a file attachment from a Leisure ticket by attachment ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Attachment UUID" },
        issueId: { type: "string", description: "Optional ticket ID (AQU-###) or UUID to verify ownership" },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_issue",
    description: "Delete a native Leisure ticket (archived snapshot tickets cannot be deleted; archive or cancel them instead).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Ticket ID (AQU-###) or UUID" },
      },
      required: ["id"],
    },
  },
  {
    name: "get_next_issue",
    description: "Preview the live Todo pickup queue (excluding HITL and blocked tickets), sorted by priority and ticket number. A preview claims nothing: use claim_issue to take a ticket.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "claim_issue",
    description: "Take a Todo ticket: moves it Todo -> Dispatched in one guarded write, so two agents can never both claim the same ticket. Without id it claims the head of the pickup queue. Returns {claimed: true, ticket}, or {claimed: false, reason} when nothing is eligible. With id it fails if that ticket is no longer Todo, is HITL, or is blocked. The existing assignee is kept.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Ticket ID (AQU-###) to claim; omit to claim the next eligible ticket" },
        assignee: { type: "string", description: "Your name. Used only when the ticket has no assignee" },
        comment: { type: "string", description: "Optional Markdown comment stored with the claim" },
      },
    },
  },
  {
    name: "list_issue_statuses",
    description: "List all valid workflow statuses in Leisure (in configured order, with category and color).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "save_status",
    description: "Create, update, reorder, or delete a workflow status in Leisure.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update", "reorder", "delete"] },
        id: { type: "string" },
        name: { type: "string" },
        newName: { type: "string" },
        category: { type: "string", enum: ["triage", "backlog", "todo", "in_progress", "done", "canceled"] },
        color: { type: "string" },
        direction: { type: "string", enum: ["up", "down"] },
        ids: { type: "array", items: { type: "string" } },
        reassignTo: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "list_people",
    description: "List assignable people in Leisure with usernames, display names, avatars, and ticket counts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "save_person",
    description: "Create, update, or delete an assignable person in Leisure (username-first, optional display name, email, and avatar).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update", "delete"] },
        id: { type: "string" },
        username: { type: "string" },
        displayName: { type: "string" },
        email: { type: "string" },
        avatar: { type: "string", description: "Optional https:// image URL or uploaded data:image/... URI" },
        color: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "list_issue_labels",
    description: "List all unified labels/tags in Leisure with counts and colors.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description: "List all projects currently referenced by Leisure tickets, with counts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_cycles",
    description: "List all cycles with dates, status, and ticket progress.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "save_cycle",
    description: "Create, update, delete, or roll over cycles in Leisure.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update", "delete", "rollover", "rollover-expired"] },
        id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        startsAt: { type: "string", description: "YYYY-MM-DD" },
        endsAt: { type: "string", description: "YYYY-MM-DD" },
        fromId: { type: "string" },
        toId: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "list_folders",
    description: "List all folders with ticket counts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "save_folder",
    description: "Create, update, or delete a folder in Leisure.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update", "delete"] },
        id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        color: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "list_clusters",
    description: "List automatically computed ticket clusters (grouped by text TF-IDF, shared tags, project, and relations), including keywords, cohesion scores, and ticket counts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_cluster",
    description: "Inspect a single ticket cluster by ID or name, including all member tickets and per-ticket similarity scores and similar neighbors.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Cluster ID or name" },
      },
      required: ["id"],
    },
  },
  {
    name: "recompute_clusters",
    description: "Recompute automatic ticket clusters immediately and optionally toggle whether archived tickets are included in clustering.",
    inputSchema: {
      type: "object",
      properties: {
        includeArchived: { type: "boolean", description: "Include archived tickets in clustering (default: keeps current setting, initially false)" },
      },
    },
  },
]

export function createLocalBackend(dir = home) {
  const store = localAttachmentStore(dir)
  async function withDb(write, fn) {
    const db = openLedger(dir, write)
    try {
      return await fn(db)
    } finally {
      db.close()
    }
  }
  const decorate = (record, org) => ({
    ...enrichTicket(record, org),
    gitBranchName: branchSlugForTicket(record),
  })
  const resolveRefs = (data, org) => {
    const out = { ...data }
    if (out.cycle !== undefined && out.cycleId === undefined) {
      out.cycleId = !out.cycle || out.cycle === "none" ? null : findCycle(org.cycles, String(out.cycle)).id
    }
    if (out.folder !== undefined && out.folderId === undefined) {
      out.folderId = !out.folder || out.folder === "none" ? null : findFolder(org.folders, String(out.folder)).id
    }
    return out
  }
  async function ensureFreshLocal() {
    const stale = await withDb(false, db => needsClusterRefresh(db))
    if (stale) await withDb(true, db => ensureClustersFresh(db))
  }
  return {
    getIssue: async ref => {
      await ensureFreshLocal()
      return await withDb(false, async db => {
        const record = await getAnyTicket(db, ref)
        if (!record) throw new Error("Ticket not found")
        return decorate(record, await loadOrgState(db))
      })
    },
    listIssues: async (params = {}) => {
      await ensureFreshLocal()
      return await withDb(false, async db => {
        const org = await loadOrgState(db)
        const status = params.status ?? params.state ?? ""
        const cycleId = params.cycle ? (params.cycle === "none" ? "none" : findCycle(org.cycles, params.cycle).id) : ""
        const folderId = params.folder ? (params.folder === "none" ? "none" : findFolder(org.folders, params.folder).id) : ""
        const clusterId = params.cluster ? (params.cluster === "none" ? "none" : findCluster(org.clusters, params.cluster).id) : ""
        const lane = status || "All tickets"
        const tags = params.tags ?? params.labels ?? []
        const tagMode = params.tagMode === "any" ? "any" : "all"
        let index = await listUnifiedIndex(db, params.query ?? "")
        if (!params.includeArchived && lane !== "Archived") {
          index = index.filter(row => !row.archived)
        }
        const firstPage = filterAndPage(index, org, { lane, cycleId, folderId, clusterId, tags, tagMode, offset: 0 })
        const allMatched = []
        for (let off = 0; off < firstPage.total; off += 50) {
          const page = off === 0 ? firstPage : filterAndPage(index, org, { lane, cycleId, folderId, clusterId, tags, tagMode, offset: off })
          allMatched.push(...page.items)
        }
        const limit = Number.isInteger(params.limit) ? params.limit : 50
        const offset = Number.isInteger(params.offset) ? params.offset : 0
        let records
        let total
        if (params.project || params.assignee) {
          const loaded = await fetchTicketsByIndex(db, allMatched)
          const filtered = loaded.filter(t => {
            if (params.project && String(t.project ?? "").trim().toLowerCase() !== params.project.trim().toLowerCase()) return false
            if (params.assignee) {
              if (params.assignee.trim().toLowerCase() === "none") return !t.assignee
              const wanted = resolvePerson(org, params.assignee)?.username ?? params.assignee.replace(/^@+/u, "").trim()
              const actual = resolvePerson(org, t.assignee)?.username ?? String(t.assignee ?? "").trim()
              if (actual.toLowerCase() !== wanted.toLowerCase()) return false
            }
            return true
          })
          total = filtered.length
          records = filtered.slice(offset, offset + limit)
        } else {
          total = allMatched.length
          records = await fetchTicketsByIndex(db, allMatched.slice(offset, offset + limit))
        }
        return { total, offset, limit, issues: records.map(r => decorate(r, org)) }
      })
    },
    createIssue: input => withDb(true, async db => {
      const org = await loadOrgState(db)
      const created = await createLocalTicket(db, resolveRefs(input, org))
      return decorate(created, await loadOrgState(db))
    }),
    updateIssue: (ref, input) => withDb(true, async db => {
      const org = await loadOrgState(db)
      const updated = await updateLocalTicket(db, { ...resolveRefs(input, org), id: ref })
      return decorate(updated, await loadOrgState(db))
    }),
    deleteIssue: ref => withDb(true, db => deleteLocalTicket(db, ref, { store })),
    listComments: ref => withDb(false, async db => {
      const record = await getAnyTicket(db, ref)
      if (!record) throw new Error("Ticket not found")
      return { id: record.id, comments: record.comments ?? [] }
    }),
    addComment: (ref, body, author) => withDb(true, async db => {
      const res = await addLocalComment(db, { id: ref, body, author })
      return { ...res, ticket: decorate(res.ticket, await loadOrgState(db)) }
    }),
    listAttachments: ref => withDb(false, db => listTicketAttachments(db, ref)),
    uploadAttachment: (ref, { filename, contentType, bytes }) => withDb(true, db =>
      createTicketAttachment(db, { ticketRef: ref, filename, contentType, bytes, store })),
    deleteAttachment: (attachmentId, ref) => withDb(true, db =>
      deleteTicketAttachment(db, attachmentId, { ticketRef: ref, store })),
    nextQueue: () => withDb(false, async db => livePickup(db, await loadOrgState(db))),
    claimNext: (input = {}) => withDb(true, async db => {
      const result = await claimLocalTicket(db, input, await loadOrgState(db))
      if (!result.claimed) return result
      return { claimed: true, ticket: decorate(result.ticket, await loadOrgState(db)) }
    }),
    listStatuses: () => withDb(false, async db => {
      const items = await listStatuses(db)
      return { statuses: items.map(s => s.name), items }
    }),
    statusAction: data => withDb(true, db => handleOrgAction(db, "/statuses", data)),
    listPeople: () => withDb(false, async db => {
      const org = await loadOrgState(db)
      return { people: filterAndPage(await listUnifiedIndex(db), org, {}).people }
    }),
    personAction: data => withDb(true, db => handleOrgAction(db, "/people", data)),
    listProjects: () => withDb(false, async db => ({ projects: await listProjects(db) })),
    listTags: () => withDb(false, async db => {
      const org = await loadOrgState(db)
      return { tags: filterAndPage(await listUnifiedIndex(db), org, {}).tags }
    }),
    listCycles: () => withDb(false, async db => {
      const org = await loadOrgState(db)
      return { cycles: filterAndPage(await listUnifiedIndex(db), org, {}).cycles }
    }),
    cycleAction: data => withDb(true, async db => {
      await rolloverExpiredCycles(db)
      return await handleOrgAction(db, "/cycles", data)
    }),
    listFolders: () => withDb(false, async db => {
      const org = await loadOrgState(db)
      return { folders: filterAndPage(await listUnifiedIndex(db), org, {}).folders }
    }),
    folderAction: data => withDb(true, db => handleOrgAction(db, "/folders", data)),
    listClusters: async () => {
      await ensureFreshLocal()
      return await withDb(false, async db => {
        const org = await loadOrgState(db)
        const summary = filterAndPage(await listUnifiedIndex(db), org, {})
        return {
          meta: org.clusterMeta,
          clusters: summary.clusters,
          unclustered: summary.unassigned.cluster,
        }
      })
    },
    getCluster: async ref => {
      await ensureFreshLocal()
      return await withDb(false, db => getClusterDetail(db, ref))
    },
    clusterAction: data => withDb(true, db => handleClusterAction(db, data)),
  }
}

export function createMcpHandler(backend) {
  async function runTool(name, args = {}) {
    switch (name) {
      case "get_issue":
        return await backend.getIssue(args.id)
      case "list_issues":
        return await backend.listIssues(args)
      case "save_issue":
        if (args.id) {
          const { id, ...rest } = args
          return await backend.updateIssue(id, rest)
        }
        return await backend.createIssue(args)
      case "save_comment": {
        const ref = args.issueId || args.id
        if (!ref) throw new Error("issueId is required")
        return await backend.addComment(ref, args.body, args.author)
      }
      case "list_comments": {
        const ref = args.issueId || args.id
        if (!ref) throw new Error("issueId is required")
        return await backend.listComments(ref)
      }
      case "list_attachments": {
        const ref = args.issueId || args.id
        if (!ref) throw new Error("issueId is required")
        return await backend.listAttachments(ref)
      }
      case "upload_attachment": {
        const ref = args.issueId || args.id
        if (!ref) throw new Error("issueId is required")
        let bytes, filename
        if (args.filePath) {
          const buf = readFileSync(String(args.filePath))
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
          filename = args.filename || basename(String(args.filePath))
        } else if (args.dataBase64) {
          bytes = decodeBase64Bytes(args.dataBase64)
          filename = args.filename || "attachment"
        } else {
          throw new Error("Provide either filePath or dataBase64")
        }
        return await backend.uploadAttachment(ref, {
          filename,
          contentType: args.contentType || "",
          bytes,
        })
      }
      case "delete_attachment":
        return await backend.deleteAttachment(args.id, args.issueId)
      case "delete_issue":
        return await backend.deleteIssue(args.id)
      case "get_next_issue":
        return await backend.nextQueue()
      case "claim_issue":
        return await backend.claimNext({ id: args.id, assignee: args.assignee, comment: args.comment })
      case "list_issue_statuses":
        return await backend.listStatuses()
      case "save_status":
        return await backend.statusAction(args)
      case "list_people":
        return await backend.listPeople()
      case "save_person":
        return await backend.personAction(args)
      case "list_issue_labels":
        return await backend.listTags()
      case "list_projects":
        return await backend.listProjects()
      case "list_cycles":
        return await backend.listCycles()
      case "save_cycle":
        return await backend.cycleAction(args)
      case "list_folders":
        return await backend.listFolders()
      case "save_folder":
        return await backend.folderAction(args)
      case "list_clusters":
        return await backend.listClusters()
      case "get_cluster":
        return await backend.getCluster(args.id)
      case "recompute_clusters":
        return await backend.clusterAction({
          action: "recompute",
          ...(typeof args.includeArchived === "boolean" ? { includeArchived: args.includeArchived } : {}),
        })
      default:
        throw new Error(`Unknown tool: ${name}`)
    }
  }

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return null
    const { id, method, params } = msg
    // Notifications have no id and require no response.
    if (id === undefined || id === null) return null
    try {
      if (method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        }
      }
      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} }
      }
      if (method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } }
      }
      if (method === "tools/call") {
        try {
          const data = await runTool(params?.name, params?.arguments ?? {})
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            },
          }
        } catch (err) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: err?.message || String(err) }],
            },
          }
        }
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err?.message || "Internal error" },
      }
    }
  }
}

function startStdio() {
  const useLocal = process.env.LEISURE_LOCAL === "1" || (!process.env.LEISURE_API_URL && !hasRemoteCredentials(home))
  const backend = useLocal ? createLocalBackend(home) : createRemoteClient({ dir: home })
  const handle = createMcpHandler(backend)
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", async line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" },
      }) + "\n")
      return
    }
    const response = await handle(msg)
    if (response) process.stdout.write(JSON.stringify(response) + "\n")
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startStdio()
}
