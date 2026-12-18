// Scheduled private operator. Never accepts a Linear credential or an arbitrary
// SQL statement. Only a reconciled snapshot can reach the dedicated database.
import { execFileSync } from "node:child_process"
import { appendFileSync, closeSync, copyFileSync, existsSync, openSync, readFileSync,
  renameSync, rmSync, writeFileSync } from "node:fs"
import { join, delimiter } from "node:path"
import { randomUUID } from "node:crypto"
import { audit, download, home, install, openLedger, origin, privateDir } from "./local.mjs"
import { publishSQL, sha, snapshot } from "./snapshot.mjs"
import { cacheFiles } from "./files.mjs"
import { links, resolveFiles, stable } from "./uploads.mjs"
import { select, combine, compare } from "./shadow.mjs"
import { observe } from "./cycle.mjs"

const resources = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8"))
const database = resources.d1_databases.find(d => d.binding === "DB").database_name
process.umask(0o077)
const [action, dir] = process.argv.slice(2)
if (!/^\/private\/tmp\/leisure-shadow\.[a-zA-Z0-9]{8}$/.test(dir)) {
  throw new Error("Invalid exchange directory")
}
privateDir(dir)
const file = name => join(dir, name + ".json")
const read = path => JSON.parse(readFileSync(path, "utf8"))
const save = (path, data) => writeFileSync(path, JSON.stringify(data), { flag: "wx" })
const state = join(home, "shadow.json")
const current = () => existsSync(state) ? read(state) : { run: 0, flags: [] }
const now = () => new Date().toISOString()

function run(command, args) {
  const bin = join(import.meta.dirname, "../node_modules/.bin")
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH,
    WRANGLER_LOG_PATH: join(dir, "wrangler.log") }
  delete env.LINEAR_READ_TOKEN
  delete env.CLOUDFLARE_API_TOKEN
  try {
    execFileSync(command, args, { cwd: dir, stdio: "pipe", timeout: 300000, env })
  } catch {
    throw new Error(command === "wrangler" ? "D1 publication failed" : "Private upload failed")
  }
}

function archive(rows, detail) {
  const assets = join(dir, "assets")
  const receipts = join(assets, "uploaded")
  privateDir(assets)
  privateDir(receipts)
  const known = new Map(rows.flatMap(i => i.files.map(f => [f.url, f])))
  const urls = new Set(detail.flatMap(i => links(i).map(stable)))
  let upload = false
  for (const url of urls) {
    const entry = known.get(url)
    if (!entry) {
      upload = true
      continue
    }
    const path = join(home, "files", entry.digest)
    if (sha(readFileSync(path)) !== entry.digest) throw new Error("Corrupt local attachment")
    copyFileSync(path, join(assets, sha(url)))
    writeFileSync(join(receipts, entry.digest), entry.digest)
  }
  if (upload) run(process.execPath, [join(import.meta.dirname, "archive.mjs"), assets, dir])
  return resolveFiles(detail, assets)
}

async function manifest(token) {
  const res = await fetch(origin + "/v1/snapshot", { redirect: "error",
    headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error("Worker read failed " + res.status)
  return res.json()
}

function plan(info, rows, previous) {
  let cycle = previous.cycle
  const warnings = []
  const gap = previous.checked && Date.now() - Date.parse(previous.checked) > 30 * 60000
  if (gap) warnings.push("monitoring-gap")
  if (!cycle?.complete) {
    try {
      // After a long outage start over from today's live references. A tag
      // seen after sleeping through the rollout is not a witnessed cycle.
      cycle = observe(gap ? undefined : cycle)
      for (const branch of cycle.missed ?? []) warnings.push("missed." + branch)
    } catch {
      if (gap) cycle = undefined
      warnings.push("release-observation-unavailable")
    }
  }
  const justTagged = !!cycle?.complete && !previous.cycle?.complete
  const again = previous.flags.map(f => f.split(".")[0]).filter(s => /^AQU-\d+$/.test(s))
  const tracked = cycle?.complete && !justTagged ? [] : cycle?.ids ?? []
  const selection = select(read(file("index")), rows, previous.run, [...tracked, ...again])
  const data = { ...selection, run: previous.run + 1, digest: info.digest,
    cycle, warnings, justTagged, started: now() }
  save(file("plan"), data)
  return selection
}

async function publish(db, info, rows, pending) {
  if (pending.digest !== info.digest) throw new Error("Local snapshot changed. Retry.")
  const detail = read(file("detail-live"))
  const fresh = archive(rows, detail)
  const { result, unexpected } = combine(read(file("index")), rows, fresh, pending.refresh)
  const token = readFileSync(join(home, "device.token"), "utf8").trim()
  const remote = await manifest(token)
  const changed = info.digest !== result.meta.digest
  if (remote.digest !== result.meta.digest) {
    if (remote.digest !== info.digest) {
      // Recover from an interrupted publish. Never overwrite a different head.
      const data = await download(token)
      await cacheFiles(join(home, "files"), data.rows, token)
      install(db, data, info.digest)
      throw new Error("Recovered a different Worker version. Retry from Linear.")
    }
    const path = join(dir, "publish.sql")
    const fd = openSync(path, "wx", 0o600)
    try {
      for (const stmt of publishSQL(result, info.digest, rows)) writeFileSync(fd, stmt + "\n")
    } finally {
      closeSync(fd)
    }
    run("wrangler", ["d1", "execute", database, "--remote", "--config",
      join(import.meta.dirname, "wrangler.jsonc"), "--file", path, "--yes", "--json"])
  }
  if (changed) {
    const live = await download(token)
    if (live.meta.digest !== result.meta.digest) throw new Error("Worker fingerprint mismatch")
    await cacheFiles(join(home, "files"), live.rows, token)
    install(db, live, info.digest)
  } else {
    await cacheFiles(join(home, "files"), rows)
  }
  const verified = audit(db)
  if (verified.digest !== result.meta.digest) throw new Error("Local fingerprint mismatch")
  save(file("published"), { digest: verified.digest, unexpected })
  return { changed, total: verified.total, files: verified.files, digest: verified.digest }
}

async function verify(db, info, pending, previous) {
  const published = read(file("published"))
  const cloud = await manifest(readFileSync(join(home, "device.token"), "utf8").trim())
  if (info.digest !== published.digest || cloud.digest !== info.digest ||
      cloud.total !== info.total) throw new Error("Snapshot changed before comparison")
  db.exec("BEGIN IMMEDIATE")
  if (current().run !== previous.run ||
      db.prepare("SELECT digest FROM current_snapshot").get().digest !== info.digest) {
    throw new Error("Concurrent refresh. Retry.")
  }
  const result = compare(db, read(file("review")), read(file("check")),
    { ...pending, previousFlags: previous.flags,
      unexpected: [...published.unexpected, ...pending.warnings] })
  const cycle = pending.cycle
  const checked = now()
  const flags = result.flags
  const newFlags = flags.filter(f => !previous.flags.includes(f))
  const resolved = previous.flags.filter(f => !flags.includes(f))
  const report = { ...result, checked, run: pending.run, digest: info.digest,
    branch: cycle?.branch ?? null, baseline: cycle?.latest ?? null,
    samples: cycle?.samples ?? 0, tag: cycle?.tag ?? null,
    deployed: cycle?.deployed ?? null, releaseTickets: cycle?.ids ?? [],
    flaggedRuns: (previous.flaggedRuns ?? 0) + Number(flags.length > 0),
    justTagged: pending.justTagged, newFlags, resolved }
  const tmp = state + "." + randomUUID()
  save(tmp, { ...report, cycle })
  appendFileSync(join(home, "shadow-events.ndjson"), JSON.stringify(report) + "\n")
  renameSync(tmp, state)
  db.exec("COMMIT")
  return report
}

async function main() {
  if (action === "clean") {
    rmSync(dir, { recursive: true })
    return {}
  }
  const db = openLedger(home, action === "publish" || action === "verify")
  try {
    const previous = current()
    const info = audit(db)
    const rows = db.prepare("SELECT payload FROM tickets ORDER BY number")
      .all().map(r => JSON.parse(r.payload))
    if (snapshot(rows, info.captured).meta.digest !== info.digest) throw new Error("Retry sync")
    if (action === "plan") return plan(info, rows, previous)
    const pending = read(file("plan"))
    if (previous.run + 1 !== pending.run) throw new Error("Superseded run. Retry.")
    if (action === "publish") return await publish(db, info, rows, pending)
    if (action === "verify") return await verify(db, info, pending, previous)
    throw new Error("Unknown operation")
  } finally {
    db.close()
  }
}

main().then(report => console.log(JSON.stringify(report))).catch(error => {
  console.error(error.message.slice(0, 250))
  process.exitCode = 1
})
