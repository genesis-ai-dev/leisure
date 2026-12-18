// Read-only incremental mirror. The Worker never receives a Linear key.
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs"
import { join } from "node:path"
import { TEAM, reconcile, sha } from "./snapshot.mjs"
import { privateDir } from "./local.mjs"
import { capture, links, stable } from "./uploads.mjs"
import { detail, inventory } from "./connector.mjs"
export { detail, inventory, documentFor } from "./connector.mjs"

function save(path, records) {
  const tmp = path + "." + randomUUID()
  writeFileSync(tmp, JSON.stringify(records), { mode: 0o600, flag: "wx" })
  renameSync(tmp, path)
}

// Use a new output directory per run. A private cache survives interruptions.
// A full pass also retrieves changes that did not bump issue.updatedAt.
export async function collect(read, dir, cache, assets, full = false) {
  if (existsSync(dir)) throw new Error("Choose a new export directory")
  for (const path of [dir, cache, assets]) privateDir(path)
  const list = await inventory(read)
  if (!list.length) throw new Error("Empty source inventory")
  const records = []
  for (const src of list) {
    if (src.teamId !== TEAM || !/^AQU-\d+$/.test(src.id)) throw new Error("Wrong team")
    const path = join(cache, src.id + ".json")
    const old = !full && existsSync(path) && JSON.parse(readFileSync(path, "utf8"))[0]
    let current = old
    if (!old || old.uuid !== src.uuid || old.updatedAt !== src.updatedAt
      || old.documents.length
      || links(old).some(u => !existsSync(join(assets, sha(stable(u)))))) {
      current = await detail(read, src.uuid)
      save(path, [current])
      if ((await capture(assets, [path])).missing) {
        throw new Error("Unfetched upload on " + src.id)
      }
    }
    records.push(current)
  }
  const end = await inventory(read)
  reconcile(end, records)
  save(join(dir, "detail-all.json"), records)
  save(join(dir, "index-all.json"), end)
  return records.length
}
