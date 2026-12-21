import { auth } from "./deployment.mjs"
import {
  buildAttachmentResponse, createTicketAttachment, decodeBase64Bytes, deleteTicketAttachment,
  extractMultipartUpload, listTicketAttachments, MAX_ATTACHMENT_BYTES, r2AttachmentStore,
  readTicketAttachment,
} from "./attachments.mjs"
import {
  ensureClustersFresh, findCluster, getClusterDetail, handleClusterAction,
} from "./clusters.mjs"
import {
  enrichTicket, filterAndPage, findCycle, findFolder, handleOrgAction,
  listStatuses, loadOrgState, resolvePerson, rolloverExpiredCycles,
} from "./organize.mjs"
import {
  addLocalComment, branchSlugForTicket, claimLocalTicket, createLocalTicket, deleteLocalTicket,
  fetchTicketsByIndex, getAnyTicket, listProjects, listUnifiedIndex, livePickup,
  updateLocalTicket,
} from "./tickets.mjs"

const MAX_BODY = 131072
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'",
}
const reply = (body, status = 200) => Response.json(body, { status, headers })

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

async function readJsonBody(request, maxBytes = MAX_BODY) {
  const parts = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.byteLength
    if (size > maxBytes) return { error: "Request body too large", status: 413 }
    parts.push(part)
  }
  try {
    const data = await new Response(new Blob(parts)).json()
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { error: "Expected JSON object body", status: 400 }
    }
    return { data }
  } catch {
    return { error: "Invalid JSON body", status: 400 }
  }
}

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

async function handleListIssues(db, searchParams) {
  await rolloverExpiredCycles(db)
  await ensureClustersFresh(db)
  const org = await loadOrgState(db)
  const query = searchParams.get("query") ?? ""
  const status = searchParams.get("status") ?? searchParams.get("state") ?? ""
  const project = (searchParams.get("project") ?? "").trim()
  const assignee = (searchParams.get("assignee") ?? "").trim()
  const cycleParam = (searchParams.get("cycle") ?? "").trim()
  const folderParam = (searchParams.get("folder") ?? "").trim()
  const clusterParam = (searchParams.get("cluster") ?? "").trim()
  const tagParams = [
    ...searchParams.getAll("tag"),
    ...(searchParams.get("tags") ? searchParams.get("tags").split(",") : []),
  ].map(s => s.trim()).filter(Boolean)
  const tagMode = searchParams.get("tagMode") === "any" ? "any" : "all"
  const includeArchived = ["1", "true"].includes((searchParams.get("includeArchived") ?? "").toLowerCase())
  const limitRaw = Number(searchParams.get("limit") ?? 50)
  const offsetRaw = Number(searchParams.get("offset") ?? 0)
  if (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 200) {
    return reply({ error: "limit must be an integer between 1 and 200" }, 400)
  }
  if (!Number.isSafeInteger(offsetRaw) || offsetRaw < 0) {
    return reply({ error: "offset must be a non-negative integer" }, 400)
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

  return reply({
    total,
    offset: offsetRaw,
    limit: limitRaw,
    issues: records.map(r => decorate(r, org)),
  })
}

export default {
  async fetch(request, env) {
    try {
      const actor = await authenticate(request, env)
      if (!actor) return reply({ error: "Denied" }, 401)
      const { pathname, searchParams } = new URL(request.url)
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
            const maxJson = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 65536
            const parsed = await readJsonBody(request, maxJson)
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
