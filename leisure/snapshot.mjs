import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { TEAM } from "./connector.mjs"

export { TEAM }
export const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8")
export const numberOf = issue => Number(issue.id.slice(4))
export const sha = value => createHash("sha256").update(value).digest("hex")

// Canonical JSON makes the fingerprint independent of key and page order.
export function encode(obj) {
  return JSON.stringify(obj, (_, v) => {
    if (!v || Array.isArray(v) || typeof v !== "object") return v
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
  })
}

function validate(i) {
  if (!i || i.teamId !== TEAM || !/^AQU-[1-9]\d{0,9}$/.test(i.id)
    || !/^[a-f0-9-]{36}$/.test(i.uuid) || !i.title || !i.status
    || !Number.isFinite(Date.parse(i.updatedAt))
    || !(typeof i.description === "string" || i.description === null)
    || i.description?.includes("(truncated, use ")
    || !i.relations || !Array.isArray(i.relations.blockedBy)
    || !["labels", "comments", "attachments", "documents", "stateHistory"]
      .every(k => Array.isArray(i[k]))) {
    throw new Error(`Incomplete or foreign record: ${i?.id}`)
  }
  const ids = new Set()
  for (const comment of i.comments) {
    if (!comment.id || ids.has(comment.id)) {
      throw new Error(`Invalid comment identity on ${i.id}`)
    }
    ids.add(comment.id)
  }
}

export function snapshot(issues, captured = new Date().toISOString()) {
  if (!issues.length || !Number.isFinite(Date.parse(captured))) {
    throw new Error("Empty or undated snapshot")
  }
  const byId = new Map(), byUuid = new Map()
  for (const i of issues) {
    validate(i)
    const payload = encode(i)
    if (byId.has(i.id) || byUuid.has(i.uuid)) {
      if (byId.get(i.id) === payload) continue
      throw new Error(`Conflicting versions or IDs for ${i.id}`)
    }
    byId.set(i.id, payload)
    byUuid.set(i.uuid, i)
  }
  const hash = createHash("sha256")
  const rows = [...byUuid.values()].sort((a,b) => numberOf(a) - numberOf(b))
  for (const issue of rows) hash.update(byId.get(issue.id) + "\n")
  return {
    rows,
    meta: { digest: hash.digest("hex"), captured, total: rows.length },
  }
}

// An independent index is required. Never mistake a stopped download for
// a complete snapshot. Both inputs are arrays of Linear connector objects.
export function reconcile(index, details) {
  const expected = new Map()
  for (const i of index) {
    if (i.teamId !== TEAM || expected.has(i.uuid)) {
      throw new Error("Invalid source inventory")
    }
    expected.set(i.uuid, i)
  }
  const result = snapshot(details)
  const seen = new Set()
  for (const i of result.rows) {
    const src = expected.get(i.uuid)
    if (!src || Object.keys(src).some(k => encode(src[k]) !== encode(i[k]))) {
      throw new Error(`Source drift: ${i.id}`)
    }
    seen.add(i.uuid)
  }
  if (seen.size !== expected.size) {
    throw new Error(`Missing ${expected.size - seen.size} source issues`)
  }
  return result
}

export function loadExport(dir) {
  function pages(prefix) {
    return readdirSync(dir).filter(f => f.startsWith(prefix + "-")
      && f.endsWith(".json")).flatMap(f =>
      JSON.parse(readFileSync(join(dir, f), "utf8")))
  }
  return reconcile(pages("index"), pages("detail"))
}

export function summary(rows) {
  const statuses = Object.create(null)
  const files = new Map()
  let comments = 0, history = 0, attachments = 0, archived = 0, docs = 0
  for (const i of rows) {
    statuses[i.status] = (statuses[i.status] ?? 0) + 1
    comments += i.comments.length
    history += i.stateHistory.length
    attachments += i.attachments.length
    docs += i.documents.length
    for (const file of i.files ?? []) files.set(file.digest, file.bytes)
    if (i.archivedAt) archived++
  }
  const bytes = [...files.values()].reduce((sum, size) => sum + size, 0)
  return { archived, statuses, comments, history, attachments, docs,
    files: files.size, bytes }
}

// D1 limits individual SQL statements. Hex-encode every untrusted value
// (including newlines, SQL syntax and multibyte text) and split large rows
// only on UTF-8 code point boundaries.
function literal(v) {
  return `CAST(X'${Buffer.from(v).toString("hex")}' AS TEXT)`
}
function* chunks(payload) {
  const buf = Buffer.from(payload)
  for (let start = 0; start < buf.length;) {
    let end = Math.min(start + 32000, buf.length)
    while (end < buf.length && (buf[end] & 192) === 128) end--
    yield literal(buf.subarray(start, end))
    start = end
  }
}

// Send in one D1 file import, which rolls back on failure. The conditional
// pointer update prevents overwriting a newer import with an old export.
export function* publishSQL({ meta, rows }, previous, base) {
  const check = snapshot(rows, meta.captured)
  if (check.meta.digest !== meta.digest || check.meta.total !== meta.total) {
    throw new Error("Snapshot integrity check failed")
  }
  if (previous !== "empty" && !/^[a-f0-9]{64}$/.test(previous)) {
    throw new Error("Specify the current digest or empty for first import")
  }
  const key = literal(meta.digest)
  const reuse = new Set()
  if (base && previous !== meta.digest) {
    if (snapshot(base).meta.digest !== previous) throw new Error("Wrong publication base")
    const known = new Map(base.map(i => [i.uuid, encode(i)]))
    for (const row of rows) {
      if (known.get(row.uuid) === encode(row)) reuse.add(numberOf(row))
    }
  }
  yield "CREATE TABLE leisure_guard(ok INTEGER NOT NULL CHECK (ok=1));"
  yield `INSERT INTO leisure_guard SELECT COALESCE((SELECT digest FROM current_snapshot),'empty') IN (${literal(previous)},${key});`
  // Copy stable rows inside D1. On replay the old digest is gone and the
  // unchanged rows already exist. Rebuild only the changed rows in that case.
  if (!reuse.size) yield `DELETE FROM tickets WHERE snapshot=${key};`
  const numbers = [...reuse]
  for (let offset = 0; offset < numbers.length; offset += 1000) {
    const ids = numbers.slice(offset, offset + 1000).join(",")
    yield `INSERT INTO tickets SELECT ${key},number,uuid,status,archived,payload
      FROM tickets WHERE snapshot=${literal(previous)} AND number IN (${ids});`
  }
  yield "DELETE FROM uploads;"
  for (const i of rows) {
    for (const f of i.files ?? []) {
      if (!/^[0-9a-f]{64}$/.test(f.digest) || !Number.isSafeInteger(f.bytes)) {
        throw new Error("Invalid upload metadata")
      }
      yield `INSERT OR IGNORE INTO uploads VALUES(${literal(f.digest)},${f.bytes});`
    }
    const num = numberOf(i)
    if (reuse.has(num)) continue
    if (reuse.size) yield `DELETE FROM tickets WHERE snapshot=${key} AND number=${num};`
    const parts = chunks(encode(i))
    yield `INSERT INTO tickets VALUES(${key},${num},${literal(i.uuid)},${literal(i.status)},${i.archivedAt ? 1 : 0},${parts.next().value});`
    for (const part of parts) {
      yield `UPDATE tickets SET payload=payload||${part} WHERE snapshot=${key} AND number=${num};`
    }
  }
  yield `INSERT INTO leisure_guard SELECT COUNT(*)=${rows.length} FROM tickets WHERE snapshot=${key} AND json_valid(payload);`
  // A lost permission or a shortened inventory must never retire tickets.
  yield `INSERT INTO leisure_guard SELECT NOT EXISTS (
    SELECT 1 FROM tickets old WHERE old.snapshot<>${key}
    AND NOT EXISTS (SELECT 1 FROM tickets n
      WHERE n.snapshot=${key} AND n.uuid=old.uuid)
  );`
  yield `INSERT OR REPLACE INTO current_snapshot VALUES(1,${key},${literal(meta.captured)},${meta.total});`
  yield `DELETE FROM tickets WHERE snapshot<>${key};`
  yield "DROP TABLE leisure_guard;"
}
