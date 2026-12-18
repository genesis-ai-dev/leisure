// Offline operator tooling. This module never talks to Linear or Cloudflare.
// Treat the export directory and SQL file as private ticket data.
import { randomBytes } from "node:crypto"
import { closeSync, openSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { home, privateDir } from "./local.mjs"
import { loadExport, publishSQL, sha, snapshot, summary } from "./snapshot.mjs"
import { resolveFiles } from "./uploads.mjs"

process.umask(0o077)
const [cmd, input, previous, destination, assets] = process.argv.slice(2)

function admin() {
  if (cmd === "device" && input && previous) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(input)) throw new Error("Invalid device name")
    privateDir(home)
    const token = "leisure_" + randomBytes(32).toString("hex")
    const grant = `INSERT INTO readers VALUES('device','${sha(token)}','${input}');\n`
    writeFileSync(join(home, "device.token"), token + "\n", { flag: "wx", mode: 0o600 })
    writeFileSync(previous, grant, { flag: "wx", mode: 0o600 })
    return
  }
  if ((cmd === "check" || cmd === "prepare") && input) {
    privateDir(resolve(input))
    const raw = loadExport(input)
    const result = cmd === "check" ? raw : snapshot(resolveFiles(raw.rows, assets))
    console.log(JSON.stringify({ ...result.meta, ...summary(result.rows) }, null, 2))
    if (cmd === "check") return
    if (!previous || !destination) throw new Error("Supply previous digest and SQL path")
    const fd = openSync(destination, "wx", 0o600)
    try {
      for (const stmt of publishSQL(result, previous)) writeFileSync(fd, stmt + "\n")
    } finally {
      closeSync(fd)
    }
    return
  }
  throw new Error(`Usage: node admin.mjs
    check <export-directory>
    prepare <export-directory> <previous-digest|empty> <output.sql> <assets>
    device <device-name> <grant.sql>`)
}

try {
  admin()
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
