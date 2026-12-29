import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DatabaseSync } from "node:sqlite"
import { publishSQL, schema, snapshot, TEAM } from "../leisure/snapshot.mjs"
import { advance, annotated, refs, releaseIds } from "../leisure/cycle.mjs"
import { fields, runAgent, TEAM as connected } from "../leisure/connector.mjs"
import { combine, compare, select } from "../leisure/shadow.mjs"
import { install, openLedger, search } from "../leisure/local.mjs"
import { workspace } from "../leisure/web/site.mjs"

const index = rows => rows.map(i => Object.fromEntries(fields.map(k => [k, i[k]])))

describe("Leisure release comparisons", () => {
  it("reuses unchanged rows in D1 and checks the base before replaying a delta", () => {
    const cloud = new DatabaseSync(":memory:")
    try {
      cloud.exec(schema)
      const quiet = issue(27)
      quiet.description = "preserved ".repeat(9000)
      const old = snapshot([quiet, issue(5)])
      cloud.exec([...publishSQL(old, "empty")].join("\n"))
      const next = snapshot([quiet, { ...issue(5), title: "Changed" }, issue(9)])
      expect(() => [...publishSQL(next, old.meta.digest, [quiet])]).toThrow(/base/)
      const patch = [...publishSQL(next, old.meta.digest, old.rows)].join("\n")
      expect(patch.length).toBeLessThan(10000)
      cloud.exec(patch)
      cloud.exec(patch)
      const rows = cloud.prepare("SELECT payload FROM tickets").all().map(r => JSON.parse(r.payload))
      expect(snapshot(rows).meta.digest).toBe(next.meta.digest)
      const missing = snapshot([quiet])
      cloud.exec("BEGIN")
      expect(() => cloud.exec([...publishSQL(missing, next.meta.digest, next.rows)]
        .join("\n"))).toThrow(/CHECK/)
      cloud.exec("ROLLBACK")
      expect(cloud.prepare("SELECT digest FROM current_snapshot").get().digest).toBe(next.meta.digest)
    } finally {
      cloud.close()
    }
  })

  it("refreshes a changed board and detects drift through actual offline reads", () => {
    const dir = mkdtempSync(join(tmpdir(), "shadow-"))
    const db = openLedger(dir, true)
    try {
      const rows = Array.from({ length: 36 }, (_, i) => issue(i + 1))
      for (const r of rows) r.status = "Done"
      const old = snapshot(rows)
      install(db, old)
      const live = structuredClone(rows)
      live[0].comments.push({ id: "note", body: "comment without a timestamp bump" })
      live[14].status = "Todo"
      live[14].updatedAt = "2026-12-14T12:00:00Z"
      live[22].status = "Ready for QA"
      live[23].status = "Awaiting Deployment"
      live.push(issue(150, 1))
      live.at(-1).labels = ["HITL"]
      live.at(-1).stateHistory = [{ state: { name: "Dispatched" }, startedAt: "2026-12-14T08:00:00Z" }]
      const source = index(live)
      expect(() => select(source.slice(1), rows, 0)).toThrow(/AQU-1/)
      expect(() => select([...source, source[0]], rows, 0)).toThrow(/Invalid/)
      const plan = select(source, rows, 0, ["AQU-29"])
      const detail = live.filter(i => plan.refresh.includes(i.uuid))
      expect(detail.some(i => i.id === "AQU-29")).toBe(true)
      expect(() => combine(source, rows, detail.slice(1), plan.refresh)).toThrow()
      const { result, unexpected } = combine(source, rows, detail, plan.refresh)
      expect(unexpected).toContain("AQU-1.comments")
      install(db, result, old.meta.digest)
      expect(search(db, "aqu-15", 1)[0].id).toBe("AQU-15")
      const audit = () => compare(db, index(live), detail, plan)
      expect(audit()).toMatchObject({ eligible: 1, next: "AQU-15", flags: [] })
      const review = "AQU-23.production-status-review"
      const tagged = { ...plan, cycle: { ids: ["AQU-23"] }, justTagged: true }
      expect(compare(db, index(live), detail, tagged).flags).toContain(review)
      expect(compare(db, index(live), detail, {
        ...tagged, justTagged: false, previousFlags: [review],
      }).flags).toContain(review)
      expect(combine(source, result.rows, detail, plan.refresh).result.meta.digest)
        .toBe(result.meta.digest)
      live[14].relations.blockedBy.push({ id: "AQU-12" })
      live[22].status = "Awaiting Deployment"
      live[0].comments[0].body = "another edit"
      expect(audit().flags).toEqual(expect.arrayContaining(["AQU-1.comments",
        "AQU-15.relations", "pickup", "lane.Ready for QA", "lane.Awaiting Deployment"]))
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("requires an observed new cut and matching annotated production commit", () => {
    const base = "a".repeat(40), head = "b".repeat(40), hash = "c".repeat(40)
    const tag = "2026.12.14.08", branch = "release/2026/12/14-06"
    const live = refs(`${base}\trefs/tags/2026.12.14.04\n${head}\trefs/heads/release/2026/12/14-05`)
    const start = advance(null, live)
    const record = { tag, sha: hash, object: { sha: head, type: "commit" },
      message: `Release branch: ${branch}\nDeployed commit: bbbbbbbb (${head})` }
    const api = path => path.startsWith("git/") ? record : {
      status: "ahead", total_commits: 1,
      commits: [{ commit: { message: "AQU-19 ship\nreferences AQU-20" } }],
    }
    live.branches[branch] = head
    const opened = advance(start, live, api)
    expect(opened).toMatchObject({ branch, samples: 1, ids: ["AQU-19"] })
    live.tags[tag] = hash
    expect(advance(start, live, api)).toMatchObject({ missed: [branch], samples: 0 })
    expect(advance(opened, live, api)).toMatchObject({ complete: true, tag, deployed: head })
    expect(() => annotated(tag, hash, { ...record, message: record.message.replace(head, base) })).toThrow()
    expect(() => releaseIds({ status: "ahead", total_commits: 2, commits: [] })).toThrow()
  })

  it("runs independent connector reads and cleans the private exchange even on failure", async () => {
    expect(connected).toBe(TEAM)
    const actions = [], pages = {}, row = issue(1)
    let inventories = 0, reads = 0
    const tools = {
      exec_command: async ({ cmd }) => {
        if (cmd.startsWith("mktemp")) return { output: "/private/tmp/leisure-shadow.ABCD1234" }
        const name = cmd.split(" ")[2]
        actions.push(name)
        const output = name === "plan" ? { refresh: [row.uuid], check: [row.uuid] } : {}
        return { exit_code: 0, output: JSON.stringify(output) }
      },
      apply_patch: async raw => {
        const [, key, data] = raw.match(/\/([\w-]+)\.json\n\+(.+)\n/)
        pages[key] = JSON.parse(data)
      },
      mcp__codex_apps__linear_list_issues: async () => {
        inventories++
        return { structuredContent: { issues: index([row]), hasNextPage: false } }
      },
      mcp__codex_apps__linear_get_issue: async () =>
        ({ structuredContent: { ...row, description: String(++reads) } }),
      mcp__codex_apps__linear_list_comments: async () =>
        ({ structuredContent: { comments: [], hasNextPage: false } }),
    }
    await runAgent(tools, "/fixture", false)
    expect(inventories).toBe(2)
    expect(pages.check[0].description).not.toBe(pages["detail-live"][0].description)
    expect(actions).toEqual(["plan", "publish", "verify", "clean"])
    tools.mcp__codex_apps__linear_list_issues = async () => ({ isError: true })
    await expect(runAgent(tools, "/fixture", false)).rejects.toThrow()
    expect(actions.at(-1)).toBe("clean")
  })
})

function issue(n, priority = 0) {
  return {
    ...Object.fromEntries(fields.map(k => [k, null])),
    url: `https://linear.app/${workspace}/issue/AQU-${n}/title`,
    id: `AQU-${n}`,
    uuid: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    teamId: TEAM,
    title: "Issue " + n,
    updatedAt: "2026-12-14T09:00:00Z",
    status: "Todo",
    archivedAt: null,
    description: "",
    labels: [],
    comments: [],
    documents: [],
    attachments: [],
    stateHistory: [],
    relations: { blockedBy: [] },
    priority: { value: priority },
  }
}
