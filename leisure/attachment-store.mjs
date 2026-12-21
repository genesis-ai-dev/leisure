// Local filesystem blob store for Leisure ticket attachments (Node.js only).
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { privateDir } from "./local.mjs"

const KEY_RE = /^attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

function resolvePath(root, key) {
  const match = KEY_RE.exec(String(key ?? ""))
  if (!match) throw new Error("Invalid attachment storage key")
  return join(root, match[1].toLowerCase())
}

export function localAttachmentStore(dir) {
  const root = join(dir, "attachments")
  return {
    kind: "local",
    async put(key, bytes) {
      privateDir(dir)
      privateDir(root)
      const target = resolvePath(root, key)
      const tmp = join(root, `.tmp-${randomUUID()}`)
      writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 })
      renameSync(tmp, target)
    },
    async get(key) {
      const target = resolvePath(root, key)
      if (!existsSync(target)) return null
      const buf = readFileSync(target)
      return {
        body: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        size: buf.byteLength,
      }
    },
    async delete(key) {
      const target = resolvePath(root, key)
      try {
        unlinkSync(target)
      } catch (err) {
        if (err?.code !== "ENOENT") throw err
      }
    },
  }
}
