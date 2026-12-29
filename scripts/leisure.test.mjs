import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomBytes, randomUUID } from "node:crypto"
import { formatBrief, formatList } from "../leisure/format.mjs"
import { describe, expect, it } from "vitest"
import worker from "../leisure/worker.mjs"
import { publishSQL, reconcile, schema, sha, snapshot, TEAM } from "../leisure/snapshot.mjs"
import { audit, download, install, openLedger, pickup, search, ticket } from "../leisure/local.mjs"
import { links, resolveFiles } from "../leisure/uploads.mjs"
import { uploadWorkspace } from "../leisure/deployment.mjs"
import { workspace } from "../leisure/web/site.mjs"
import { cacheFiles } from "../leisure/files.mjs"
import { collect } from "../leisure/linear.mjs"
import { loadExport } from "../leisure/snapshot.mjs"

describe("Leisure read-only mirror", () => {
  it("formats brief with body and list with id without description", () => {
    const issue = {
      id: "AQU-42",
      title: "Example report",
      labels: [],
      comments: [],
      folder: { name: "Leisure" },
      status: "Todo",
      description: "Example description",
      assignee: "Ada",
    }

    const brief = formatBrief(issue)
    const list = formatList([issue])

    expect(brief).toContain(issue.description)
    expect(list).toContain(issue.id)
    expect(list).not.toContain(issue.description)
  })

  it("reconciles all source pages and rereads changed issues on refresh", async () => {
    const home = mkdtempSync(join(tmpdir(), "leisure-"))
    const active = issue(27), archived = issue(9)
    archived.archivedAt = archived.updatedAt
    let reads = 0
    const read = async (name, params) => {
      if (name === "list_issues") {
        expect(params.includeArchived).toBe(true)
        expect(params.team).toBe(TEAM)
        const row = params.cursor ? archived : active
        const index = Object.fromEntries(Object.entries(row)
          .filter(([field]) => params.fields.includes(field)))
        return { issues: [index], hasNextPage: !params.cursor, cursor: "next" }
      }
      if (name === "get_issue") {
        reads++
        return params.id === active.uuid ? active : archived
      }
      expect(name).toBe("list_comments")
      return params.cursor ? { comments: [{ id: "2" }], hasNextPage: false }
        : { comments: [{ id: "1" }], hasNextPage: true, cursor: "more" }
    }
    const refresh = async name => {
      const output = join(home, name)
      await collect(read, output, join(home, "cache"), join(home, "files"))
      return loadExport(output)
    }
    try {
      const first = await refresh("initial")
      expect(first.rows.map(i => i.id)).toEqual(["AQU-9", "AQU-27"])
      expect(first.rows[0].comments.map(c => c.id)).toEqual(["1", "2"])
      active.updatedAt = "2026-12-14T10:00:00Z"
      active.status = "Dispatched"
      const updated = await refresh("second")
      expect(updated.rows[1].status).toBe("Dispatched")
      expect(reads).toBe(3)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("imports complete records through SQL, Worker and offline replica", async () => {
    const dir = mkdtempSync(join(tmpdir(), "leisure-"))
    const cloud = new DatabaseSync(":memory:")
    const local = openLedger(dir, true)
    const token = "leisure_" + randomBytes(32).toString("hex")
    const file = Buffer.from("recovery patch")
    const asset = "https://uploads.linear.app/" + uploadWorkspace + "/"
      + randomUUID() + "/" + randomUUID()
    const env = {
      DB: {
        prepare(sql) {
          const stmt = cloud.prepare(sql)
          return { bind: (...args) => ({
            first: () => stmt.get(...args),
            all: () => ({ results: stmt.all(...args) }),
          }), first: () => stmt.get() }
        },
      },
      FILES: { get: id => id === sha(file) ? { size: file.length, body: file } : null },
      IDENTITY: { fetch: async () => Response.json({ id: "dev-user" }) },
    }
    const request = (url, opts) => worker.fetch(new Request(url, opts), env)
    try {
      cloud.exec(schema)
      cloud.prepare("INSERT INTO readers VALUES('device',?, 'owner')").run(sha(token))
      const rows = Array.from({ length: 51 }, (_, n) => issue(n + 1))
      rows[0].description = "🧩".repeat(31000) + "'; DROP TABLE tickets; --"
      rows[0].comments = [{ id: "review", body: "unique regression finding" }]
      rows[0].attachments = [{ title: "fix", url: asset + "?signature=temporary" }]
      const foreign = asset.replace(uploadWorkspace, randomUUID()) + "?signature=temporary"
      expect(links({ url: foreign })).toEqual([])
      expect(() => resolveFiles([{ id: "AQU-1", url: foreign }], dir)).toThrow(/Unknown signed asset/)
      rows[0].archivedAt = rows[0].updatedAt
      const imported = reconcile(rows, [...rows, rows[0]])
      expect(imported.rows).toHaveLength(51)
      expect(() => reconcile(rows, rows.slice(1))).toThrow(/Missing/)
      expect(() => snapshot([{ ...rows[0], teamId: "other" }])).toThrow()
      expect(() => snapshot([...rows, { ...rows[0], title: "changed" }])).toThrow()
      expect(() => resolveFiles(rows, dir)).toThrow(/Unfetched/)
      writeFileSync(join(dir, sha(asset)), file)
      mkdirSync(join(dir, "uploaded"))
      writeFileSync(join(dir, "uploaded", sha(file)), sha(file))
      const data = snapshot(resolveFiles(imported.rows, dir))
      const sql = [...publishSQL(data, "empty")]
      expect(Math.max(...sql.map(s => Buffer.byteLength(s)))).toBeLessThan(100000)
      cloud.exec(sql.join("\n"))
      cloud.exec(sql.join("\n"))
      const url = "https://local/v1/snapshot"
      expect((await request(url)).status).toBe(401)
      const headers = { authorization: "Bearer " + token }
      expect((await request(url, { method: "POST", headers })).status).toBe(405)
      expect((await request("https://local/v1/tickets?snapshot=old", { headers })).status).toBe(409)
      const incoming = await download(token, request)
      expect(incoming.meta.digest).toBe(data.meta.digest)
      expect(JSON.stringify(incoming)).not.toContain("signature=")
      install(local, incoming)
      expect(audit(local)).toMatchObject({ total: 51, archived: 1, files: 1 })
      expect(ticket(local, "AQU-1").description).toBe(rows[0].description)
      const link = `https://linear.app/${workspace}/issue/AQU-1/old-title#comment`
      for (const ref of [link, "1", "aqu-1", rows[0].uuid]) {
        expect(ticket(local, ref).uuid).toBe(rows[0].uuid)
      }
      expect(() => ticket(local, link.replace(workspace, "other"))).toThrow()
      expect(search(local, "regression finding").map(i => i.id)).toEqual(["AQU-1"])
      const files = join(dir, "files")
      await cacheFiles(files, incoming.rows, token, request)
      expect(readFileSync(join(files, sha(file)))).toEqual(file)
      incoming.rows[0].title = "corrupt"
      expect(() => install(local, incoming, data.meta.digest)).toThrow(/corrupt/)
      expect(ticket(local, "AQU-1").title).toBe(rows[0].title)
      const stale = [...publishSQL(snapshot([issue(6)]), "empty")]
      cloud.exec("BEGIN")
      expect(() => cloud.exec(stale.join("\n"))).toThrow(/CHECK/)
      cloud.exec("ROLLBACK")
      expect((await download(token, request)).meta).toEqual(data.meta)
      cloud.exec("DELETE FROM readers")
      await expect(download(token, request)).rejects.toThrow(/401/)
      const login = { headers: { authorization: "Bearer eyJtest.payload.signature" } }
      expect((await request(url, login)).status).toBe(401)
      cloud.exec("INSERT INTO readers VALUES ('account','dev-user','user')")
      expect((await request(url, login)).status).toBe(200)
    } finally {
      cloud.close()
      local.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("previews only eligible work by priority and number without assigning it", () => {
    const dir = mkdtempSync(join(tmpdir(), "leisure-"))
    const db = openLedger(dir, true)
    try {
      const attempted = [
        { state: { name: "Dispatched" }, startedAt: "2026-12-14T08:00:00Z" },
        { state: { name: "Todo" }, startedAt: "2026-12-14T09:00:00Z" },
      ]
      const held = [
        { labels: ["HITL"], stateHistory: attempted },
        { title: "[HITL] Example", stateHistory: attempted },
        { description: "[qa-walk-failure:pr-2]" },
        { relations: { blockedBy: [{ id: "AQU-1" }] } },
        { status: "Triage" }, { archivedAt: new Date().toISOString() },
      ].map((patch, n) => ({ ...issue(n + 1), ...patch }))
      const first = snapshot(held)
      install(db, first)
      expect(pickup(db)).toMatchObject({ next: null, eligible: 0 })
      const next = snapshot([...held, issue(8), issue(9, 1), issue(10, 1), { ...issue(11, 2), labels: ["HITL"] }])
      install(db, next, first.meta.digest)
      expect(pickup(db)).toMatchObject({ next: "AQU-9", eligible: 4 })
      expect(audit(db).digest).toBe(next.meta.digest)
      expect(ticket(db, "AQU-9").status).toBe("Todo")
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function issue(n, priority = 0) {
  return {
    id: `AQU-${n}`, uuid: randomUUID(), teamId: TEAM, title: "Issue " + n,
    updatedAt: "2026-12-14T09:00:00Z", status: "Todo", archivedAt: null,
    description: "", labels: [], comments: [], documents: [], attachments: [],
    stateHistory: [], relations: { blockedBy: [] }, priority: { value: priority },
  }
}
