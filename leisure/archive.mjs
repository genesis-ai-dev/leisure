// Operator-only. R2 objects are private and immutable by content digest.
// No Linear or account token is sent to Wrangler.
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { privateDir } from "./local.mjs"
import { sha } from "./snapshot.mjs"
import { capture, inputFiles } from "./uploads.mjs"

const resources = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8"))
const bucket = resources.r2_buckets.find(b => b.binding === "FILES").bucket_name
process.umask(0o077)
const [dir, input, extra] = process.argv.slice(2)
if (!dir || !input) throw new Error("Usage: archive.mjs <assets> <export> [refreshed-pages]")
const result = await capture(dir, [
  ...inputFiles(input), ...extra ? inputFiles(extra) : [],
])
console.log(result)
const receipts = join(dir, "uploaded")
privateDir(receipts)
const files = readdirSync(dir).filter(f => /^[a-f0-9]{64}$/.test(f))
const call = promisify(execFile)
let failed = 0, uploaded = 0

async function run() {
  while (files.length) {
    const path = join(dir, files.pop())
    const key = sha(readFileSync(path))
    const receipt = join(receipts, key)
    if (existsSync(receipt)) continue
    try {
      await call("wrangler", [
        "r2", "object", "put", bucket + "/" + key, "--remote",
        "--config", join(import.meta.dirname, "wrangler.jsonc"),
        "--file", path, "--content-type", "application/octet-stream",
      ], { timeout: 300000 })
      writeFileSync(receipt, key + "\n", { mode: 0o600 })
      uploaded++
    } catch {
      console.error("R2 upload failed for", key)
      failed++
    }
  }
}

await Promise.all([run(), run()])
console.log({ uploaded, failed })
if (failed || result.missing) process.exitCode = 1
