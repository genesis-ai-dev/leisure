import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { origin as defaultOrigin } from "./deployment.mjs"
import { home } from "./local.mjs"

export function resolveBaseUrl(override) {
  const raw = (override || process.env.LEISURE_API_URL || defaultOrigin).trim()
  return raw.replace(/\/+$/u, "")
}

export function resolveToken(dir = home, override) {
  const direct = (override ?? process.env.LEISURE_TOKEN ?? "").trim()
  if (direct) return direct
  const tokenPath = join(dir, "device.token")
  if (existsSync(tokenPath)) return readFileSync(tokenPath, "utf8").trim()
  return ""
}

export function hasRemoteCredentials(dir = home) {
  return Boolean(resolveToken(dir))
}

export function createRemoteClient({
  baseUrl,
  token,
  dir = home,
  request = fetch,
} = {}) {
  const base = resolveBaseUrl(baseUrl)
  const getToken = () => {
    const t = resolveToken(dir, token)
    if (!t) {
      throw new Error(
        "No Leisure token found. Set LEISURE_TOKEN or provision a device token under LEISURE_HOME/device.token.",
      )
    }
    return t
  }

  async function call(path, { method = "GET", body, query } = {}) {
    let url = base + path
    if (query) {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === "") continue
        if (Array.isArray(v)) {
          for (const item of v) {
            if (item !== undefined && item !== null && String(item).trim()) {
              qs.append(k, String(item))
            }
          }
        } else {
          qs.set(k, String(v))
        }
      }
      const str = qs.toString()
      if (str) url += "?" + str
    }
    const headers = { Authorization: "Bearer " + getToken() }
    const init = {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }
    const res = await request(url, init)
    const text = await res.text()
    let parsed = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = { raw: text }
      }
    }
    if (!res.ok) {
      const msg = parsed?.error || `HTTP ${res.status}`
      const err = new Error(`Leisure API error (${res.status}): ${msg}`)
      err.status = res.status
      throw err
    }
    return parsed
  }

  return {
    baseUrl: base,
    listIssues: (params = {}) => call("/v1/issues", { query: {
      query: params.query,
      status: params.status ?? params.state,
      project: params.project,
      assignee: params.assignee,
      cycle: params.cycle,
      folder: params.folder,
      cluster: params.cluster,
      tag: params.tags ?? params.labels,
      tagMode: params.tagMode ?? (params.anyTag ? "any" : undefined),
      includeArchived: params.includeArchived ? "true" : undefined,
      hideDone: params.hideDone ? "true" : undefined,
      limit: params.limit,
      offset: params.offset,
    } }),
    getIssue: ref => call(`/v1/issues/${encodeURIComponent(ref)}`),
    createIssue: input => call("/v1/issues", { method: "POST", body: input }),
    updateIssue: (ref, input) => call(`/v1/issues/${encodeURIComponent(ref)}`, { method: "PATCH", body: input }),
    deleteIssue: ref => call(`/v1/issues/${encodeURIComponent(ref)}`, { method: "DELETE" }),
    listComments: ref => call(`/v1/issues/${encodeURIComponent(ref)}/comments`),
    addComment: (ref, body, author) => call(`/v1/issues/${encodeURIComponent(ref)}/comments`, {
      method: "POST",
      body: { body, ...(author ? { author } : {}) },
    }),
    listAttachments: ref => call(`/v1/issues/${encodeURIComponent(ref)}/attachments`),
    uploadAttachment: async (ref, { filename, contentType, bytes }) => {
      const form = new FormData()
      const blob = new Blob([bytes], { type: contentType || "application/octet-stream" })
      form.append("file", blob, filename || "attachment")
      if (filename) form.append("filename", filename)
      const res = await request(`${base}/v1/issues/${encodeURIComponent(ref)}/attachments`, {
        method: "POST",
        headers: { Authorization: "Bearer " + getToken() },
        body: form,
        redirect: "error",
        signal: AbortSignal.timeout(60000),
      })
      const text = await res.text()
      let parsed = null
      if (text) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = { raw: text }
        }
      }
      if (!res.ok) {
        const msg = parsed?.error || `HTTP ${res.status}`
        const err = new Error(`Leisure API error (${res.status}): ${msg}`)
        err.status = res.status
        throw err
      }
      return parsed
    },
    downloadAttachment: async attachmentId => {
      const res = await request(`${base}/v1/attachments/${encodeURIComponent(attachmentId)}/download`, {
        method: "GET",
        headers: { Authorization: "Bearer " + getToken() },
        redirect: "error",
        signal: AbortSignal.timeout(60000),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        let msg = `HTTP ${res.status}`
        try {
          msg = JSON.parse(text)?.error || msg
        } catch { /* ignore */ }
        const err = new Error(`Leisure API error (${res.status}): ${msg}`)
        err.status = res.status
        throw err
      }
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get("Content-Type") || "application/octet-stream",
        contentDisposition: res.headers.get("Content-Disposition") || "",
      }
    },
    deleteAttachment: (attachmentId, ref) => call(
      ref
        ? `/v1/issues/${encodeURIComponent(ref)}/attachments/${encodeURIComponent(attachmentId)}`
        : `/v1/attachments/${encodeURIComponent(attachmentId)}`,
      { method: "DELETE" },
    ),
    nextQueue: () => call("/v1/queue/next"),
    claimNext: (input = {}) => call("/v1/queue/claim", { method: "POST", body: input }),
    listStatuses: () => call("/v1/statuses"),
    statusAction: data => call("/v1/statuses", { method: "POST", body: data }),
    listPeople: () => call("/v1/people"),
    personAction: data => call("/v1/people", { method: "POST", body: data }),
    listProjects: () => call("/v1/projects"),
    listTags: () => call("/v1/tags"),
    tagAction: data => call("/v1/tags", { method: "POST", body: data }),
    listCycles: () => call("/v1/cycles"),
    cycleAction: data => call("/v1/cycles", { method: "POST", body: data }),
    listFolders: () => call("/v1/folders"),
    folderAction: data => call("/v1/folders", { method: "POST", body: data }),
    listClusters: () => call("/v1/clusters"),
    getCluster: ref => call(`/v1/clusters/${encodeURIComponent(ref)}`),
    clusterAction: (data = { action: "recompute" }) => call("/v1/clusters", { method: "POST", body: data }),
  }
}
