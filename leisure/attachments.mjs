// Ticket file & screenshot attachments (CRUD, validation, safe serving).
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { getAnyTicket } from "./tickets.mjs"

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_INLINE_BYTES = 512 * 1024
export const MAX_ATTACHMENTS_PER_TICKET = 50
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const SAFE_INLINE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
])

// eslint-disable-next-line no-control-regex -- Strip control chars from filenames and metadata.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/gu

const EXT_TO_MIME = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["avif", "image/avif"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain"],
  ["log", "text/plain"],
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
  ["json", "application/json"],
  ["csv", "text/csv"],
  ["tsv", "text/tab-separated-values"],
  ["xml", "application/xml"],
  ["yaml", "text/yaml"],
  ["yml", "text/yaml"],
  ["zip", "application/zip"],
  ["gz", "application/gzip"],
  ["tar", "application/x-tar"],
  ["mp4", "video/mp4"],
  ["mov", "video/quicktime"],
  ["webm", "video/webm"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["doc", "application/msword"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xls", "application/vnd.ms-excel"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ppt", "application/vnd.ms-powerpoint"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
])

function attachmentError(message, status = 400) {
  const err = new Error(message)
  err.status = status
  return err
}

function adapter(db) {
  if (typeof db.batch === "function") {
    return {
      all: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        const res = await (args.length ? stmt.bind(...args) : stmt).all()
        return res.results ?? []
      },
      first: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        return (await (args.length ? stmt.bind(...args) : stmt).first()) ?? null
      },
      run: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        return await (args.length ? stmt.bind(...args) : stmt).run()
      },
    }
  }
  return {
    all: async (sql, ...args) => db.prepare(sql).all(...args),
    first: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    run: async (sql, ...args) => db.prepare(sql).run(...args),
  }
}

async function safeAll(io, sql, ...args) {
  try {
    return await io.all(sql, ...args)
  } catch (err) {
    if (/no such table/i.test(err?.message ?? "")) return []
    throw err
  }
}

export function cleanFilename(raw) {
  if (typeof raw !== "string") return "attachment"
  const base = raw
    .replace(/\\/gu, "/")
    .split("/")
    .pop()
    ?.replace(CONTROL_RE, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^\.+/u, "")
  if (!base) return "attachment"
  return base.slice(0, 200)
}

function cleanUploader(raw) {
  if (typeof raw !== "string") return ""
  return raw.replace(CONTROL_RE, " ").trim().slice(0, 100)
}

function extensionOf(filename) {
  const idx = filename.lastIndexOf(".")
  if (idx <= 0 || idx === filename.length - 1) return ""
  return filename.slice(idx + 1).toLowerCase()
}

export function detectSafeImageType(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png"
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  // GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif"
  }
  // WebP: RIFF....WEBP
  if (bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp"
  }
  // AVIF: ....ftypavif / ....ftypavis
  if (bytes.byteLength >= 12 &&
      bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
      bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69 &&
      (bytes[11] === 0x66 || bytes[11] === 0x73)) {
    return "image/avif"
  }
  return null
}

export function normalizeContentType(declared, filename, bytes) {
  const verifiedImage = detectSafeImageType(bytes)
  if (verifiedImage) return verifiedImage

  const rawType = typeof declared === "string"
    ? declared.split(";", 1)[0].trim().toLowerCase()
    : ""
  const cleanType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(rawType) ? rawType : ""

  // Never trust a declared raster image MIME type when magic bytes do not match.
  if (SAFE_INLINE_IMAGE_TYPES.has(cleanType)) {
    return "application/octet-stream"
  }
  if (cleanType && cleanType !== "application/octet-stream") {
    return cleanType
  }
  const byExt = EXT_TO_MIME.get(extensionOf(filename))
  if (byExt && !SAFE_INLINE_IMAGE_TYPES.has(byExt)) return byExt
  return "application/octet-stream"
}

export async function sha256Hex(bytes) {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", copy))
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("")
}

export function contentDisposition(filename, inline = false) {
  const safe = cleanFilename(filename)
  const ascii = safe
    .replace(/[^\x20-\x7e]/gu, "_")
    .replace(/["\\;]/gu, "_")
    .trim() || "attachment"
  const encoded = encodeURIComponent(safe).replace(/['()*]/gu, ch =>
    "%" + ch.charCodeAt(0).toString(16).toUpperCase())
  const mode = inline ? "inline" : "attachment"
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

export function formatAttachmentRow(row) {
  const contentType = String(row.content_type || "application/octet-stream")
  const filename = String(row.filename || "attachment")
  return {
    id: row.id,
    ticketUuid: row.ticket_uuid,
    kind: "file",
    title: filename,
    filename,
    contentType,
    size: Number(row.size ?? 0),
    sha256: row.sha256,
    isImage: SAFE_INLINE_IMAGE_TYPES.has(contentType),
    uploadedBy: row.uploaded_by || null,
    createdAt: row.created_at,
    url: `/attachments/${row.id}`,
    downloadUrl: `/attachments/${row.id}/download`,
  }
}

export function r2AttachmentStore(bucket) {
  if (!bucket || typeof bucket.put !== "function" || typeof bucket.get !== "function") {
    return null
  }
  return {
    kind: "r2",
    async put(key, bytes, { contentType } = {}) {
      await bucket.put(key, bytes, {
        httpMetadata: { contentType: contentType || "application/octet-stream" },
      })
    },
    async get(key) {
      const object = await bucket.get(key)
      if (!object) return null
      return {
        body: object.body,
        size: object.size,
      }
    },
    async delete(key) {
      if (typeof bucket.delete === "function") {
        await bucket.delete(key)
      }
    },
  }
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  if (Array.isArray(input)) return new Uint8Array(input)
  return null
}

export async function listTicketAttachments(db, ref) {
  const ticket = await getAnyTicket(db, ref)
  if (!ticket) throw attachmentError("Ticket not found", 404)
  const io = adapter(db)
  const rows = await safeAll(io,
    `SELECT id, ticket_uuid, filename, content_type, size, sha256, uploaded_by, created_at
     FROM ticket_attachments
     WHERE ticket_uuid=?
     ORDER BY created_at ASC`,
    ticket.uuid,
  )
  return {
    id: ticket.id,
    uuid: ticket.uuid,
    attachments: rows.map(formatAttachmentRow),
  }
}

export async function createTicketAttachment(db, {
  ticketRef,
  filename,
  contentType = "",
  bytes,
  uploadedBy = "",
  store = null,
  now = Date.now(),
}) {
  const ticket = await getAnyTicket(db, ticketRef)
  if (!ticket) throw attachmentError("Ticket not found", 404)
  const rawBytes = toBytes(bytes)
  if (!rawBytes || rawBytes.byteLength === 0) {
    throw attachmentError("Attachment file is empty", 400)
  }
  const maxBytes = store ? MAX_ATTACHMENT_BYTES : MAX_INLINE_BYTES
  if (rawBytes.byteLength > maxBytes) {
    const mb = maxBytes >= 1024 * 1024
      ? `${Math.round(maxBytes / (1024 * 1024))} MB`
      : `${Math.round(maxBytes / 1024)} KB`
    throw attachmentError(`Attachment exceeds maximum size (${mb})`, 413)
  }

  const io = adapter(db)
  const existing = await io.first(
    "SELECT COUNT(*) AS n FROM ticket_attachments WHERE ticket_uuid=?",
    ticket.uuid,
  )
  if (Number(existing?.n ?? 0) >= MAX_ATTACHMENTS_PER_TICKET) {
    throw attachmentError(`At most ${MAX_ATTACHMENTS_PER_TICKET} file attachments per ticket`, 400)
  }

  const cleanName = cleanFilename(filename)
  const normalizedType = normalizeContentType(contentType, cleanName, rawBytes)
  const sha256 = await sha256Hex(rawBytes)
  const id = globalThis.crypto.randomUUID()
  const iso = new Date(now).toISOString()
  const uploader = cleanUploader(uploadedBy)
  const storageKind = store?.kind === "r2" || store?.kind === "local" ? store.kind : "inline"
  const storageKey = storageKind === "inline" ? "" : `attachments/${id}`

  if (store && storageKind !== "inline") {
    await store.put(storageKey, rawBytes, { contentType: normalizedType })
  }

  try {
    await io.run(
      `INSERT INTO ticket_attachments
        (id, ticket_uuid, filename, content_type, size, sha256, storage, storage_key, data, uploaded_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      ticket.uuid,
      cleanName,
      normalizedType,
      rawBytes.byteLength,
      sha256,
      storageKind,
      storageKey,
      storageKind === "inline" ? rawBytes : null,
      uploader,
      iso,
    )
  } catch (err) {
    if (store && storageKind !== "inline") {
      try {
        await store.delete(storageKey)
      } catch { /* best-effort cleanup */ }
    }
    throw err
  }

  return {
    id: ticket.id,
    uuid: ticket.uuid,
    attachment: formatAttachmentRow({
      id,
      ticket_uuid: ticket.uuid,
      filename: cleanName,
      content_type: normalizedType,
      size: rawBytes.byteLength,
      sha256,
      uploaded_by: uploader,
      created_at: iso,
    }),
  }
}

export async function readTicketAttachment(db, attachmentId, { store = null } = {}) {
  if (typeof attachmentId !== "string" || !UUID_RE.test(attachmentId)) {
    throw attachmentError("Attachment not found", 404)
  }
  const io = adapter(db)
  const row = await io.first(
    `SELECT id, ticket_uuid, filename, content_type, size, sha256, storage, storage_key, data, uploaded_by, created_at
     FROM ticket_attachments
     WHERE id=?`,
    attachmentId,
  )
  if (!row) throw attachmentError("Attachment not found", 404)

  let body
  if (row.storage === "inline") {
    body = toBytes(row.data)
    if (!body || body.byteLength !== Number(row.size)) {
      throw attachmentError("Attachment file unavailable", 503)
    }
  } else {
    if (!store || typeof store.get !== "function" || !row.storage_key) {
      throw attachmentError("Attachment storage unavailable", 503)
    }
    const obj = await store.get(row.storage_key)
    if (!obj || (obj.size != null && Number(obj.size) !== Number(row.size))) {
      throw attachmentError("Attachment file unavailable", 503)
    }
    body = obj.body
  }

  const attachment = formatAttachmentRow(row)
  return {
    attachment,
    body,
    contentType: attachment.contentType,
    inlineSafe: attachment.isImage,
  }
}

export async function deleteTicketAttachment(db, attachmentId, { ticketRef = null, store = null } = {}) {
  if (typeof attachmentId !== "string" || !UUID_RE.test(attachmentId)) {
    throw attachmentError("Attachment not found", 404)
  }
  const io = adapter(db)
  const row = await io.first(
    "SELECT id, ticket_uuid, storage, storage_key FROM ticket_attachments WHERE id=?",
    attachmentId,
  )
  if (!row) throw attachmentError("Attachment not found", 404)
  if (ticketRef) {
    const ticket = await getAnyTicket(db, ticketRef)
    if (!ticket || ticket.uuid !== row.ticket_uuid) {
      throw attachmentError("Attachment not found", 404)
    }
  }
  await io.run("DELETE FROM ticket_attachments WHERE id=?", attachmentId)
  if (store && typeof store.delete === "function" && row.storage !== "inline" && row.storage_key) {
    try {
      await store.delete(row.storage_key)
    } catch { /* ignore storage cleanup errors after DB delete */ }
  }
  return { id: row.id, ticketUuid: row.ticket_uuid, deleted: true }
}

export async function deleteAllTicketAttachments(db, ticketUuid, { store = null } = {}) {
  const io = adapter(db)
  const rows = await safeAll(io,
    "SELECT id, storage, storage_key FROM ticket_attachments WHERE ticket_uuid=?",
    ticketUuid,
  )
  if (!rows.length) return 0
  await io.run("DELETE FROM ticket_attachments WHERE ticket_uuid=?", ticketUuid)
  if (store && typeof store.delete === "function") {
    for (const row of rows) {
      if (row.storage !== "inline" && row.storage_key) {
        try {
          await store.delete(row.storage_key)
        } catch { /* ignore best-effort cleanup */ }
      }
    }
  }
  return rows.length
}

export function attachmentResponseHeaders(loaded, { download = false, extra = {} } = {}) {
  const inline = !download && loaded.inlineSafe
  return {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Type": inline ? loaded.contentType : "application/octet-stream",
    "Content-Disposition": contentDisposition(loaded.attachment.filename, inline),
    "Content-Length": String(loaded.attachment.size),
    ...extra,
  }
}

export function buildAttachmentResponse(loaded, { download = false, extraHeaders = {} } = {}) {
  return new Response(loaded.body, {
    status: 200,
    headers: attachmentResponseHeaders(loaded, { download, extra: extraHeaders }),
  })
}

export async function extractMultipartUpload(request, { maxBytes = MAX_ATTACHMENT_BYTES } = {}) {
  const declaredLen = Number(request.headers.get("Content-Length") ?? "")
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes + 65536) {
    throw attachmentError("Upload payload too large", 413)
  }
  let form
  try {
    form = await request.formData()
  } catch {
    throw attachmentError("Invalid multipart upload", 400)
  }
  const file = form.get("file")
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    throw attachmentError("Missing file field", 400)
  }
  if (file.size === 0) throw attachmentError("Attachment file is empty", 400)
  if (file.size > maxBytes) {
    throw attachmentError(`Attachment exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB)`, 413)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength === 0) throw attachmentError("Attachment file is empty", 400)
  if (bytes.byteLength > maxBytes) {
    throw attachmentError(`Attachment exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB)`, 413)
  }
  const rawTicketId = form.get("ticketId") ?? form.get("id")
  const rawName = form.get("filename")
  const filename = typeof rawName === "string" && rawName.trim() ? rawName : (file.name || "attachment")
  return {
    ticketId: typeof rawTicketId === "string" ? rawTicketId.trim() : "",
    filename,
    contentType: file.type || "",
    bytes,
  }
}

export function decodeBase64Bytes(raw, maxBytes = MAX_ATTACHMENT_BYTES) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw attachmentError("dataBase64 is required", 400)
  }
  const compact = raw.replace(/\s+/gu, "")
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw attachmentError("Invalid base64 attachment data", 400)
  }
  const estimated = Math.floor((compact.length * 3) / 4)
  if (estimated > maxBytes + 4) {
    throw attachmentError(`Attachment exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB)`, 413)
  }
  let binary
  try {
    binary = globalThis.atob(compact)
  } catch {
    throw attachmentError("Invalid base64 attachment data", 400)
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  if (bytes.byteLength === 0) throw attachmentError("Attachment file is empty", 400)
  if (bytes.byteLength > maxBytes) {
    throw attachmentError(`Attachment exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB)`, 413)
  }
  return bytes
}
