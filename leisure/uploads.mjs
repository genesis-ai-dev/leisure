import { existsSync, readFileSync, writeFileSync, renameSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { privateDir } from "./local.mjs"
import { sha } from "./snapshot.mjs"
import { uploadWorkspace } from "./deployment.mjs"

// Only fetch signed Linear uploads from the configured workspace. Never follow
// user-authored external links, forward credentials or execute file contents.
if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uploadWorkspace)) {
  throw new Error("Expected a Linear workspace UUID")
}
const upload = new RegExp("https://uploads\\.linear\\.app/" + uploadWorkspace +
  "(?:/[a-f0-9-]{36}){2}\\?signature=[A-Za-z0-9._~-]+", "g")
export const links = obj => JSON.stringify(obj).match(upload) ?? []
export const stable = url => url.split("?")[0]
export const unsigned = obj => JSON.parse(JSON.stringify(obj).replace(upload, stable))

async function save(dir, url) {
  const path = join(dir, sha(stable(url)))
  if (existsSync(path)) return true
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000) })
  if (!res.ok || Number(res.headers.get("content-length")) > 128 * 1024 * 1024) {
    await res.body?.cancel()
    return false
  }
  const parts = []
  let size = 0
  for await (const part of res.body) {
    size += part.length
    if (size > 128 * 1024 * 1024) return false
    parts.push(part)
  }
  const tmp = join(dir, randomUUID())
  writeFileSync(tmp, Buffer.concat(parts), { flag: "wx", mode: 0o600 })
  renameSync(tmp, path)
  return true
}

export async function capture(dir, files) {
  privateDir(dir)
  const urls = new Map()
  for (const file of files) {
    const records = JSON.parse(readFileSync(file, "utf8"))
    for (const record of records) {
      for (const url of links(record)) urls.set(stable(url), url)
    }
  }
  const pending = [...urls.values()]
  let missing = 0
  async function run() {
    while (pending.length) {
      const url = pending.pop()
      try {
        if (!await save(dir, url)) missing++
      } catch {
        missing++
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, run))
  return { referenced: urls.size, missing }
}

export function inputFiles(dir) {
  return readdirSync(dir).filter(f => /^detail-.*\.json$/.test(f))
    .map(f => join(dir, f))
}

// Do not commit short-lived credentials or inaccessible attachments.
export function resolveFiles(rows, dir) {
  const byUrl = new Map()
  return rows.map(row => {
    const files = []
    for (const url of new Set(links(row).map(stable))) {
      if (!byUrl.has(url)) {
        const path = join(dir, sha(url))
        if (!existsSync(path)) throw new Error("Unfetched upload on " + row.id)
        const content = readFileSync(path)
        const digest = sha(content)
        if (!existsSync(join(dir, "uploaded", digest))) {
          throw new Error("Upload missing its R2 receipt on " + row.id)
        }
        byUrl.set(url, { url, digest, bytes: content.length })
      }
      files.push(byUrl.get(url))
    }
    const clean = JSON.stringify(row).replace(upload, stable)
    if (/uploads\.linear\.app\/[^"\s]*[?&]signature=/i.test(clean)) {
      throw new Error("Unknown signed asset on " + row.id)
    }
    return { ...JSON.parse(clean), files }
  })
}
