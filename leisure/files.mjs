import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { origin, privateDir } from "./local.mjs"
import { sha } from "./snapshot.mjs"

export async function cacheFiles(dir, rows, token, request = fetch) {
  privateDir(dir)
  const files = new Map()
  for (const row of rows) {
    for (const f of row.files ?? []) {
      if (!/^[0-9a-f]{64}$/.test(f.digest) || !Number.isSafeInteger(f.bytes)
        || f.bytes < 0 || f.bytes > 128 * 1024 * 1024) {
        throw new Error("Invalid file metadata")
      }
      files.set(f.digest, f.bytes)
    }
  }
  const pending = [...files]
  async function run() {
    while (pending.length) {
      const [digest, size] = pending.pop()
      const path = join(dir, digest)
      if (existsSync(path) && sha(readFileSync(path)) === digest) continue
      if (!token) throw new Error("Missing or corrupt file " + digest)
      const res = await request(origin + "/v1/files/" + digest, {
        redirect: "error", headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(180000),
      })
      if (!res.ok) throw new Error("File sync failed with HTTP " + res.status)
      const data = Buffer.from(await res.arrayBuffer())
      if (data.length !== size || sha(data) !== digest) {
        throw new Error("File integrity check failed for " + digest)
      }
      const tmp = join(dir, randomUUID())
      writeFileSync(tmp, data, { mode: 0o600, flag: "wx" })
      renameSync(tmp, path)
    }
  }
  await Promise.all([run(), run()])
  return files.size
}
