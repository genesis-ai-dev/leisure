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
  createTicketAttachment, deleteTicketAttachment, listTicketAttachments,
} from "./attachments.mjs"
import {
  ensureClustersFresh, findCluster, getClusterDetail, handleClusterAction, needsClusterRefresh,
} from "./clusters.mjs"
import { home, openLedger } from "./local.mjs"
import { TOOLS, createMcpHandler as createCoreMcpHandler } from "./mcp-core.mjs"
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

export { TOOLS }

function readLocalFile(filePath) {
  const buf = readFileSync(filePath)
  return {
    bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    filename: basename(filePath),
  }
}

export function createMcpHandler(backend) {
  return createCoreMcpHandler(backend, { readLocalFile })
}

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
