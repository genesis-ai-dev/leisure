import { auth } from "./deployment.mjs"
import {
  buildAttachmentResponse, createTicketAttachment, decodeBase64Bytes, deleteTicketAttachment,
  extractMultipartUpload, listTicketAttachments, MAX_ATTACHMENT_BYTES, r2AttachmentStore,
  readTicketAttachment,
} from "./attachments.mjs"
import {
  ensureClustersFresh, findCluster, getClusterDetail, handleClusterAction,
} from "./clusters.mjs"
import { createMcpHandler } from "./mcp-core.mjs"
import {
  enrichTicket, filterAndPage, findCycle, findFolder, handleOrgAction,
  listStatuses, loadOrgState, resolvePerson, rolloverExpiredCycles,
} from "./organize.mjs"
import { handlePulseAction, loadPulse, pulseAllowed, recordMetrics } from "./pulse.mjs"
import {
  addLocalComment, branchSlugForTicket, claimLocalTicket, createLocalTicket, deleteLocalTicket,
  fetchTicketsByIndex, getAnyTicket, listProjects, listUnifiedIndex, livePickup,
  updateLocalTicket,
} from "./tickets.mjs"

const MAX_BODY = 131072
const MAX_JSON_UPLOAD_BODY = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 65536
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'",
}
const mcpCorsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
}
const reply = (body, status = 200, extra = {}) => Response.json(body, {
  status,
  headers: { ...headers, ...extra },
})

async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization") ?? ""
  if (!authorization.startsWith("Bearer ")) return null
  const token = authorization.slice(7)
  let kind, subject
  if (/^leisure_[a-f0-9]{64}$/.test(token)) {
    kind = "device"
    const bytes = new TextEncoder().encode(token)
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    subject = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("")
  } else if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(token) && token.length < 8192) {
    // Only the production identity service verifies account sessions.
    const me = await env.IDENTITY.fetch(auth + "me", {
      headers: { Authorization: authorization }, redirect: "error",
    })
    if (!me.ok) return null
    kind = "account"
    const { id } = await me.json()
    if (!id || !["string", "number"].includes(typeof id)) return null
    subject = String(id)
  } else return null
  const row = await env.DB.prepare(
    "SELECT owner FROM readers WHERE kind=? AND subject=?"
  ).bind(kind, subject).first()
  return row ? { kind, subject, owner: row.owner || "Leisure user" } : null
}

async function readJsonPayload(request, { maxBytes = MAX_BODY, allowArray = false } = {}) {
  const parts = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.byteLength
    if (size > maxBytes) return { error: "Request body too large", status: 413 }
    parts.push(part)
  }
  try {
    const data = await new Response(new Blob(parts)).json()
    if (!data || typeof data !== "object" || (!allowArray && Array.isArray(data))) {
      return { error: "Expected JSON object body", status: 400 }
    }
    return { data }
  } catch {
    return { error: "Invalid JSON body", status: 400 }
  }
}

const readJsonBody = (request, maxBytes = MAX_BODY) =>
  readJsonPayload(request, { maxBytes, allowArray: false })

function decorate(record, org) {
  return {
    ...enrichTicket(record, org),
    gitBranchName: branchSlugForTicket(record),
  }
}

function resolveRefs(data, org) {
  const out = { ...data }
  if (out.cycle !== undefined && out.cycleId === undefined) {
    out.cycleId = !out.cycle || out.cycle === "none" ? null : findCycle(org.cycles, String(out.cycle)).id
  }
  if (out.folder !== undefined && out.folderId === undefined) {
    out.folderId = !out.folder || out.folder === "none" ? null : findFolder(org.folders, String(out.folder)).id
  }
  return out
}

async function listIssuesData(db, params = {}) {
  await rolloverExpiredCycles(db)
  await ensureClustersFresh(db)
  const org = await loadOrgState(db)
  const query = String(params.query ?? "")
  const status = String(params.status ?? params.state ?? "")
  const project = String(params.project ?? "").trim()
  const assignee = String(params.assignee ?? "").trim()
  const cycleParam = String(params.cycle ?? "").trim()
  const folderParam = String(params.folder ?? "").trim()
  const clusterParam = String(params.cluster ?? "").trim()
  const rawTags = params.tags ?? params.labels ?? []
  const tagParams = (Array.isArray(rawTags) ? rawTags : String(rawTags).split(","))
    .map(s => String(s ?? "").trim()).filter(Boolean)
  const tagMode = params.tagMode === "any" ? "any" : "all"
  const includeArchived = typeof params.includeArchived === "boolean"
    ? params.includeArchived
    : ["1", "true"].includes(String(params.includeArchived ?? "").toLowerCase())
  const limitRaw = params.limit === undefined || params.limit === null ? 50 : Number(params.limit)
  const offsetRaw = params.offset === undefined || params.offset === null ? 0 : Number(params.offset)
  if (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 200) {
    const err = new Error("limit must be an integer between 1 and 200")
    err.status = 400
    throw err
  }
  if (!Number.isSafeInteger(offsetRaw) || offsetRaw < 0) {
    const err = new Error("offset must be a non-negative integer")
    err.status = 400
    throw err
  }

  const cycleId = cycleParam
    ? (cycleParam === "none" ? "none" : findCycle(org.cycles, cycleParam).id)
    : ""
  const folderId = folderParam
    ? (folderParam === "none" ? "none" : findFolder(org.folders, folderParam).id)
    : ""
  const clusterId = clusterParam
    ? (clusterParam === "none" ? "none" : findCluster(org.clusters, clusterParam).id)
    : ""
  const lane = status || "All tickets"
  let index = await listUnifiedIndex(db, query)
  if (!includeArchived && lane !== "Archived") {
    index = index.filter(row => !row.archived)
  }

  const firstPage = filterAndPage(index, org, {
    lane, cycleId, folderId, clusterId, tags: tagParams, tagMode, offset: 0,
  })
  const allMatched = []
  for (let off = 0; off < firstPage.total; off += 50) {
    const page = off === 0
      ? firstPage
      : filterAndPage(index, org, { lane, cycleId, folderId, clusterId, tags: tagParams, tagMode, offset: off })
    allMatched.push(...page.items)
  }

  let records
  let total
  if (project || assignee) {
    const loaded = await fetchTicketsByIndex(db, allMatched)
    const filtered = loaded.filter(t => {
      if (project && String(t.project ?? "").trim().toLowerCase() !== project.toLowerCase()) return false
      if (assignee) {
        if (assignee.toLowerCase() === "none") return !t.assignee
        const wanted = resolvePerson(org, assignee)?.username ?? assignee.replace(/^@+/u, "").trim()
        const actual = resolvePerson(org, t.assignee)?.username ?? String(t.assignee ?? "").trim()
        if (actual.toLowerCase() !== wanted.toLowerCase()) return false
      }
      return true
    })
    total = filtered.length
    records = filtered.slice(offsetRaw, offsetRaw + limitRaw)
  } else {
    total = allMatched.length
    records = await fetchTicketsByIndex(db, allMatched.slice(offsetRaw, offsetRaw + limitRaw))
  }

  return {
    total,
    offset: offsetRaw,
    limit: limitRaw,
    issues: records.map(r => decorate(r, org)),
  }
}

async function handleListIssues(db, searchParams) {
  const tags = [
    ...searchParams.getAll("tag"),
    ...(searchParams.get("tags") ? searchParams.get("tags").split(",") : []),
  ].map(s => s.trim()).filter(Boolean)
  const data = await listIssuesData(db, {
    query: searchParams.get("query") ?? "",
    status: searchParams.get("status") ?? searchParams.get("state") ?? "",
    project: searchParams.get("project") ?? "",
    assignee: searchParams.get("assignee") ?? "",
    cycle: searchParams.get("cycle") ?? "",
    folder: searchParams.get("folder") ?? "",
    cluster: searchParams.get("cluster") ?? "",
    tags,
    tagMode: searchParams.get("tagMode") ?? "all",
    includeArchived: searchParams.get("includeArchived") ?? "",
    limit: searchParams.has("limit") ? Number(searchParams.get("limit")) : 50,
    offset: searchParams.has("offset") ? Number(searchParams.get("offset")) : 0,
  })
  return reply(data)
}

function createWorkerMcpBackend(env, actor) {
  const db = env.DB
  const store = r2AttachmentStore(env.FILES)
  return {
    getIssue: async ref => {
      const record = await getAnyTicket(db, ref)
      if (!record) throw new Error("Ticket not found")
      await ensureClustersFresh(db)
      return decorate(record, await loadOrgState(db))
    },
    listIssues: (params = {}) => listIssuesData(db, params),
    createIssue: async input => {
      const org = await loadOrgState(db)
      const created = await createLocalTicket(db, resolveRefs(input, org))
      return decorate(created, await loadOrgState(db))
    },
    updateIssue: async (ref, input) => {
      const org = await loadOrgState(db)
      const updated = await updateLocalTicket(db, {
        ...resolveRefs(input, org),
        id: ref,
        commentAuthor: input.commentAuthor || input.author || actor.owner,
      })
      return decorate(updated, await loadOrgState(db))
    },
    deleteIssue: ref => deleteLocalTicket(db, ref, { store }),
    listComments: async ref => {
      const record = await getAnyTicket(db, ref)
      if (!record) throw new Error("Ticket not found")
      return { id: record.id, comments: record.comments ?? [] }
    },
    addComment: async (ref, body, author) => {
      const res = await addLocalComment(db, {
        id: ref,
        body,
        author: author || actor.owner,
      })
      return {
        id: res.id,
        uuid: res.uuid,
        comment: res.comment,
        ticket: decorate(res.ticket, await loadOrgState(db)),
      }
    },
    listAttachments: ref => listTicketAttachments(db, ref),
    uploadAttachment: (ref, { filename, contentType, bytes }) => createTicketAttachment(db, {
      ticketRef: ref,
      filename,
      contentType,
      bytes,
      uploadedBy: actor.owner,
      store,
    }),
    deleteAttachment: (attachmentId, ref) => deleteTicketAttachment(db, attachmentId, {
      ticketRef: ref,
      store,
    }),
    nextQueue: async () => {
      await rolloverExpiredCycles(db)
      return await livePickup(db, await loadOrgState(db))
    },
    claimNext: async (input = {}) => {
      await rolloverExpiredCycles(db)
      const result = await claimLocalTicket(db, {
        id: input.id,
        assignee: input.assignee,
        comment: input.comment,
        author: input.author || actor.owner,
      }, await loadOrgState(db))
      if (!result.claimed) return result
      return { claimed: true, ticket: decorate(result.ticket, await loadOrgState(db)) }
    },
    listStatuses: async () => {
      const items = await listStatuses(db)
      return { statuses: items.map(s => s.name), items }
    },
    statusAction: data => handleOrgAction(db, "/statuses", data),
    listPeople: async () => {
      await rolloverExpiredCycles(db)
      const org = await loadOrgState(db)
      return { people: filterAndPage(await listUnifiedIndex(db), org, {}).people }
    },
    personAction: data => handleOrgAction(db, "/people", data),
    listProjects: async () => ({ projects: await listProjects(db) }),
    listTags: async () => {
      await rolloverExpiredCycles(db)
      const org = await loadOrgState(db)
      return { tags: filterAndPage(await listUnifiedIndex(db), org, {}).tags }
    },
    listCycles: async () => {
      await rolloverExpiredCycles(db)
      const org = await loadOrgState(db)
      return { cycles: filterAndPage(await listUnifiedIndex(db), org, {}).cycles }
    },
    cycleAction: async data => {
      await rolloverExpiredCycles(db)
      return await handleOrgAction(db, "/cycles", data)
    },
    listFolders: async () => {
      await rolloverExpiredCycles(db)
      const org = await loadOrgState(db)
      return { folders: filterAndPage(await listUnifiedIndex(db), org, {}).folders }
    },
    folderAction: data => handleOrgAction(db, "/folders", data),
    listClusters: async () => {
      await rolloverExpiredCycles(db)
      await ensureClustersFresh(db)
      const org = await loadOrgState(db)
      const summary = filterAndPage(await listUnifiedIndex(db), org, {})
      return {
        meta: org.clusterMeta,
        clusters: summary.clusters,
        unclustered: summary.unassigned.cluster,
      }
    },
    getCluster: async ref => {
      await ensureClustersFresh(db)
      return await getClusterDetail(db, ref)
    },
    clusterAction: data => handleClusterAction(db, data),
  }
}

// Streamable HTTP MCP endpoint (/mcp). Accepts the same Bearer tokens as the
// REST API (device reader tokens or verified Aquilla account JWTs).
async function handleMcpHttp(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...headers, ...mcpCorsHeaders } })
  }
  if (request.method === "DELETE") {
    return new Response(null, { status: 204, headers: { ...headers, ...mcpCorsHeaders } })
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { ...headers, ...mcpCorsHeaders, Allow: "POST, DELETE, OPTIONS" },
    })
  }

  const actor = await authenticate(request, env)
  if (!actor) {
    return reply(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } },
      401,
      { ...mcpCorsHeaders, "WWW-Authenticate": "Bearer" },
    )
  }

  const parsed = await readJsonPayload(request, { maxBytes: MAX_JSON_UPLOAD_BODY, allowArray: true })
  if (parsed.error) {
    const code = parsed.status === 413 ? -32600 : -32700
    return reply(
      { jsonrpc: "2.0", id: null, error: { code, message: parsed.error } },
      parsed.status,
      mcpCorsHeaders,
    )
  }

  const handle = createMcpHandler(createWorkerMcpBackend(env, actor))
  const payload = parsed.data

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return reply(
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Empty JSON-RPC batch" } },
        400,
        mcpCorsHeaders,
      )
    }
    const responses = []
    for (const msg of payload) {
      const res = await handle(msg)
      if (res !== null) responses.push(res)
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: { ...headers, ...mcpCorsHeaders } })
    }
    return reply(responses, 200, mcpCorsHeaders)
  }

  const res = await handle(payload)
  if (res === null) {
    return new Response(null, { status: 202, headers: { ...headers, ...mcpCorsHeaders } })
  }
  return reply(res, 200, mcpCorsHeaders)
}

export default {
  async fetch(request, env) {
    try {
      const { pathname, searchParams } = new URL(request.url)

      if (pathname === "/mcp") {
        return await handleMcpHttp(request, env)
      }

      const actor = await authenticate(request, env)
      if (!actor) return reply({ error: "Denied" }, 401)
      const db = env.DB

      // Live Leisure ticket & organization API (/v1/issues, /v1/queue/next, /v1/queue/claim, /v1/cycles, /v1/folders, /v1/tags, /v1/projects, /v1/statuses)
      if (pathname === "/v1/issues") {
        if (request.method === "GET") return await handleListIssues(db, searchParams)
        if (request.method === "POST") {
          const parsed = await readJsonBody(request)
          if (parsed.error) return reply({ error: parsed.error }, parsed.status)
          const org = await loadOrgState(db)
          const created = await createLocalTicket(db, resolveRefs(parsed.data, org))
          return reply(decorate(created, await loadOrgState(db)), 201)
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      const issueAttachmentItemMatch = /^\/v1\/issues\/([^/]+)\/attachments\/([^/]+)$/.exec(pathname)
      if (issueAttachmentItemMatch) {
        const ref = decodeURIComponent(issueAttachmentItemMatch[1])
        const attachmentId = decodeURIComponent(issueAttachmentItemMatch[2])
        if (request.method === "DELETE") {
          return reply(await deleteTicketAttachment(db, attachmentId, {
            ticketRef: ref,
            store: r2AttachmentStore(env.FILES),
          }))
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      const issueAttachmentsMatch = /^\/v1\/issues\/([^/]+)\/attachments$/.exec(pathname)
      if (issueAttachmentsMatch) {
        const ref = decodeURIComponent(issueAttachmentsMatch[1])
        if (request.method === "GET") {
          return reply(await listTicketAttachments(db, ref))
        }
        if (request.method === "POST") {
          const store = r2AttachmentStore(env.FILES)
          const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase()
          let filename, fileType, bytes
          if (contentType.startsWith("multipart/form-data")) {
            const upload = await extractMultipartUpload(request)
            filename = upload.filename
            fileType = upload.contentType
            bytes = upload.bytes
          } else {
            const parsed = await readJsonBody(request, MAX_JSON_UPLOAD_BODY)
            if (parsed.error) return reply({ error: parsed.error }, parsed.status)
            filename = parsed.data.filename
            fileType = parsed.data.contentType || ""
            bytes = decodeBase64Bytes(parsed.data.dataBase64)
          }
          const saved = await createTicketAttachment(db, {
            ticketRef: ref,
            filename,
            contentType: fileType,
            bytes,
            uploadedBy: actor.owner,
            store,
          })
          return reply(saved, 201)
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      const attachmentRouteMatch = /^\/v1\/attachments\/([^/]+)(\/download)?$/.exec(pathname)
      if (attachmentRouteMatch) {
        const attachmentId = decodeURIComponent(attachmentRouteMatch[1])
        const isDownload = Boolean(attachmentRouteMatch[2])
        if (request.method === "GET") {
          const loaded = await readTicketAttachment(db, attachmentId, {
            store: r2AttachmentStore(env.FILES),
          })
          return buildAttachmentResponse(loaded, { download: isDownload })
        }
        if (request.method === "DELETE" && !isDownload) {
          return reply(await deleteTicketAttachment(db, attachmentId, {
            store: r2AttachmentStore(env.FILES),
          }))
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      const commentMatch = /^\/v1\/issues\/([^/]+)\/comments$/.exec(pathname)
      if (commentMatch) {
        const ref = decodeURIComponent(commentMatch[1])
        if (request.method === "GET") {
          const record = await getAnyTicket(db, ref)
          if (!record) return reply({ error: "Ticket not found" }, 404)
          return reply({ id: record.id, comments: record.comments ?? [] })
        }
        if (request.method === "POST") {
          const parsed = await readJsonBody(request)
          if (parsed.error) return reply({ error: parsed.error }, parsed.status)
          const res = await addLocalComment(db, {
            id: ref,
            body: parsed.data.body,
            author: parsed.data.author || actor.owner,
          })
          return reply({
            id: res.id,
            uuid: res.uuid,
            comment: res.comment,
            ticket: decorate(res.ticket, await loadOrgState(db)),
          }, 201)
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      const issueMatch = /^\/v1\/issues\/([^/]+)$/.exec(pathname)
      if (issueMatch) {
        const ref = decodeURIComponent(issueMatch[1])
        if (request.method === "GET") {
          const record = await getAnyTicket(db, ref)
          if (!record) return reply({ error: "Ticket not found" }, 404)
          await ensureClustersFresh(db)
          return reply(decorate(record, await loadOrgState(db)))
        }
        if (request.method === "PATCH") {
          const parsed = await readJsonBody(request)
          if (parsed.error) return reply({ error: parsed.error }, parsed.status)
          const org = await loadOrgState(db)
          const updated = await updateLocalTicket(db, {
            ...resolveRefs(parsed.data, org),
            id: ref,
            // `comment` is stored in the same write as the other changes.
            commentAuthor: parsed.data.commentAuthor || parsed.data.author || actor.owner,
          })
          return reply(decorate(updated, await loadOrgState(db)))
        }
        if (request.method === "DELETE") {
          return reply(await deleteLocalTicket(db, ref, { store: r2AttachmentStore(env.FILES) }))
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      if (pathname === "/v1/queue/next") {
        if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405)
        await rolloverExpiredCycles(db)
        const org = await loadOrgState(db)
        return reply(await livePickup(db, org))
      }

      if (pathname === "/v1/queue/claim") {
        if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405)
        const parsed = await readJsonBody(request)
        if (parsed.error) return reply({ error: parsed.error }, parsed.status)
        await rolloverExpiredCycles(db)
        const result = await claimLocalTicket(db, {
          id: parsed.data.id,
          assignee: parsed.data.assignee,
          comment: parsed.data.comment,
          author: parsed.data.author || actor.owner,
        }, await loadOrgState(db))
        if (!result.claimed) return reply(result)
        return reply({ claimed: true, ticket: decorate(result.ticket, await loadOrgState(db)) })
      }

      if (pathname === "/v1/statuses") {
        if (request.method === "GET") {
          const items = await listStatuses(db)
          return reply({ statuses: items.map(s => s.name), items })
        }
        if (request.method === "POST") {
          const parsed = await readJsonBody(request)
          if (parsed.error) return reply({ error: parsed.error }, parsed.status)
          return reply(await handleOrgAction(db, "/statuses", parsed.data))
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      if (pathname === "/v1/projects") {
        if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405)
        return reply({ projects: await listProjects(db) })
      }

      if (pathname === "/v1/clusters") {
        if (request.method === "GET") {
          await rolloverExpiredCycles(db)
          await ensureClustersFresh(db)
          const org = await loadOrgState(db)
          const summary = filterAndPage(await listUnifiedIndex(db), org, {})
          return reply({
            meta: org.clusterMeta,
            clusters: summary.clusters,
            unclustered: summary.unassigned.cluster,
          })
        }
        if (request.method === "POST") {
          const parsed = await readJsonBody(request)
          if (parsed.error) return reply({ error: parsed.error }, parsed.status)
          return reply(await handleClusterAction(db, parsed.data))
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      const clusterMatch = /^\/v1\/clusters\/([^/]+)$/.exec(pathname)
      if (clusterMatch) {
        if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405)
        await ensureClustersFresh(db)
        return reply(await getClusterDetail(db, decodeURIComponent(clusterMatch[1])))
      }

      if (["/v1/cycles", "/v1/folders", "/v1/tags", "/v1/people"].includes(pathname)) {
        const key = pathname.slice(4) // cycles | folders | tags | people
        if (request.method === "GET") {
          await rolloverExpiredCycles(db)
          const org = await loadOrgState(db)
          const summary = filterAndPage(await listUnifiedIndex(db), org, {})
          return reply({ [key]: summary[key] })
        }
        if (request.method === "POST") {
          const parsed = await readJsonBody(request)
          if (parsed.error) return reply({ error: parsed.error }, parsed.status)
          return reply(await handleOrgAction(db, "/" + key, parsed.data))
        }
        return reply({ error: "Method not allowed" }, 405)
      }

      // Pulse metrics. Any reader may report counts to /v1/pulse/metrics, so a
      // feed job needs no access to what is stored. Reading Pulse or changing
      // anything else needs a reader label named in PULSE_READERS.
      if (pathname === "/v1/pulse" || pathname === "/v1/pulse/metrics") {
        const feed = pathname === "/v1/pulse/metrics"
        if (!feed && !pulseAllowed(env.PULSE_READERS, actor.owner)) {
          return reply({ error: "Pulse is limited to the readers named in PULSE_READERS" }, 403)
        }
        if (request.method === "GET" && !feed) {
          return reply(await loadPulse(db, { year: searchParams.get("year") ?? undefined }))
        }
        if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405)
        const parsed = await readJsonBody(request)
        if (parsed.error) return reply({ error: parsed.error }, parsed.status)
        return reply(feed
          ? await recordMetrics(db, parsed.data, { source: actor.owner })
          : await handlePulseAction(db, parsed.data, { source: actor.owner }))
      }

      // Snapshot sync & file mirror endpoints (read-only)
      if (request.method !== "GET") return reply({ error: "Read only" }, 405)
      const meta = await db.prepare(
        "SELECT digest,captured,total FROM current_snapshot WHERE singleton=1"
      ).first()
      if (!meta) return reply({ error: "No published snapshot" }, 503)
      if (pathname === "/v1/snapshot") return reply(meta)

      const file = /^\/v1\/files\/([a-f0-9]{64})$/.exec(pathname)
      if (file) {
        const entry = await db.prepare(
          "SELECT bytes FROM uploads WHERE digest=?"
        ).bind(file[1]).first()
        if (!entry) return reply({ error: "Missing" }, 404)
        const object = await env.FILES.get(file[1])
        if (!object || object.size !== entry.bytes) {
          return reply({ error: "File unavailable" }, 503)
        }
        return new Response(object.body, { headers: {
          ...headers,
          "Content-Disposition": "attachment",
          "Content-Type": "application/octet-stream",
        } })
      }

      const match = /^\/v1\/tickets\/AQU-([1-9]\d{0,9})$/.exec(pathname)
      if (match) {
        const record = await getAnyTicket(db, `AQU-${match[1]}`)
        return record ? reply(record) : reply({ error: "Missing" }, 404)
      }
      if (pathname !== "/v1/tickets") return reply({ error: "Missing" }, 404)
      if (searchParams.get("snapshot") !== meta.digest) {
        return reply({ error: "Snapshot changed. Restart sync." }, 409)
      }
      const after = searchParams.get("after") ?? "0"
      if (!/^\d{1,10}$/.test(after)) return reply({ error: "Invalid cursor" }, 400)
      const page = await db.prepare(
        "SELECT payload FROM tickets WHERE snapshot=? AND number>? ORDER BY number LIMIT 50"
      ).bind(meta.digest, Number(after)).all()
      return reply({ ...meta, issues: page.results.map(r => JSON.parse(r.payload)) })
    } catch (err) {
      if (err?.status) return reply({ error: err.message }, err.status)
      return reply({ error: "Ledger unavailable" }, 503)
    }
  },
}
