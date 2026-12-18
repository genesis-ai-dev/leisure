import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { audit, indexRows, install, openLedger } from "../leisure/local.mjs"
import { snapshot } from "../leisure/snapshot.mjs"
import { explorer } from "../leisure/explorer.mjs"
import { dashboard } from "../leisure/dash.mjs"
import {
  addTicketTag, createCycle, createFolder, createTag, deleteCycle, deleteFolder, deleteTag,
  enrichTicket, filterAndPage, loadOrgState, removeTicketTag, rolloverCycle,
  setTicketCycle, setTicketFolder, updateCycle, updateFolder, updateTag,
} from "../leisure/organize.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

const temp = () => mkdtempSync(join(tmpdir(), "leisure-org-"))
const cleanup = dir => rmSync(dir, { recursive: true, force: true })
const cli = fileURLToPath(new URL("../leisure/aq.mjs", import.meta.url))

function postClient(url) {
  const { origin, hash } = new URL(url)
  return (path, data = {}) => fetch(origin + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { authorization: "Bearer " + hash.slice(1), "content-type": "application/json" },
  })
}

describe("Cycles, Folders and Unified Tags", () => {
  it("manages cycles with dates, progress, rollover and survives snapshot syncs", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      const t1 = sample(1, { status: "Todo" })
      const t2 = sample(2, { status: "Done" })
      const t3 = sample(3, { status: "Dispatched" })
      const t4 = sample(4, { status: "Canceled" })
      const first = snapshot([t1, t2, t3, t4])
      install(db, first)

      await expect(createCycle(db, { startsAt: "2026-02-31", endsAt: "2026-03-10" }))
        .rejects.toThrow(/Invalid start date/)
      await expect(createCycle(db, { startsAt: "2026-12-20", endsAt: "2026-12-10" }))
        .rejects.toThrow(/on or after/)

      const now = Date.parse("2026-12-18T12:00:00Z")
      const c1 = await createCycle(db, {
        name: "Sprint 1", description: "Core launch",
        startsAt: "2026-12-10", endsAt: "2026-12-24",
      }, now)
      const c2 = await createCycle(db, {
        startsAt: "2026-12-25", endsAt: "2027-01-07",
      }, now)
      const c0 = await createCycle(db, {
        name: "Past sprint", startsAt: "2026-11-01", endsAt: "2026-11-14",
      }, now)
      expect(c1).toMatchObject({ number: 1, name: "Sprint 1", status: "active" })
      expect(c2).toMatchObject({ number: 2, name: "Cycle 2", status: "upcoming" })
      expect(c0).toMatchObject({ number: 3, status: "completed" })

      await setTicketCycle(db, "AQU-1", c1.id)
      await setTicketCycle(db, "AQU-2", c1.id)
      await setTicketCycle(db, "AQU-3", c1.id)
      await setTicketCycle(db, "AQU-4", c1.id)

      const org = await loadOrgState(db, "2026-12-18")
      // Active first, upcoming next, completed last
      expect(org.cycles.map(c => c.id)).toEqual([c1.id, c2.id, c0.id])
      const page = filterAndPage(indexRows(db), org, { cycleId: c1.id })
      expect(page.total).toBe(4)
      expect(page.cycles[0]).toMatchObject({ total: 4, completed: 1, inProgress: 1, percent: 25 })

      // Roll over incomplete tickets (AQU-1 Todo, AQU-3 Dispatched) to c2
      const rolled = await rolloverCycle(db, { fromId: c1.id, toId: c2.id })
      expect(rolled.moved).toBe(2)

      const afterRoll = await loadOrgState(db, "2026-12-18")
      expect(filterAndPage(indexRows(db), afterRoll, { cycleId: c1.id }).numbers).toEqual([4, 2])
      expect(filterAndPage(indexRows(db), afterRoll, { cycleId: c2.id }).numbers).toEqual([3, 1])

      // Updating cycle and refreshing snapshot preserves cycle membership and passes audit
      const renamed = await updateCycle(db, { id: c2.id, name: "Sprint 2" }, now)
      expect(renamed.name).toBe("Sprint 2")
      const refreshed = snapshot([
        { ...t1, title: "Updated title", updatedAt: "2026-12-19T00:00:00Z" },
        t2, t3, t4,
      ], "2026-12-19T00:00:00Z")
      install(db, refreshed, first.meta.digest)
      expect(audit(db).digest).toBe(refreshed.meta.digest)
      const persisted = await loadOrgState(db, "2026-12-18")
      expect(enrichTicket(t1, persisted).cycle?.name).toBe("Sprint 2")

      // Deleting cycle cleanly unassigns tickets without deleting them
      await deleteCycle(db, c2.id)
      const afterDelete = await loadOrgState(db, "2026-12-18")
      expect(enrichTicket(t1, afterDelete).cycle).toBeNull()
      expect(audit(db).total).toBe(4)
    } finally {
      db.close()
      cleanup(dir)
    }
  })

  it("groups tickets into flat folders and unifies Linear labels with custom tags", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      const t1 = sample(1, { labels: ["HITL", "Backend"] })
      const t2 = sample(2, { labels: ["Backend"] })
      const t3 = sample(3, { labels: [] })
      install(db, snapshot([t1, t2, t3]))

      const auth = await createFolder(db, { name: "Auth", description: "Login & tokens", color: "teal" })
      const billing = await createFolder(db, { name: "Billing", color: "amber" })
      await expect(createFolder(db, { name: "auth" })).rejects.toThrow(/already exists/)

      // One folder per ticket: reassigning moves cleanly
      await setTicketFolder(db, "AQU-1", auth.id)
      await setTicketFolder(db, "AQU-2", auth.id)
      await setTicketFolder(db, "AQU-2", billing.id)
      await updateFolder(db, { id: auth.id, name: "Authentication" })

      // Unified tags: custom tags + mirrored Linear labels
      await createTag(db, { name: "urgent", color: "coral" })
      await addTicketTag(db, "AQU-1", "urgent")
      await addTicketTag(db, "AQU-2", "URGENT")
      await addTicketTag(db, "AQU-3", "frontend", "indigo")
      await addTicketTag(db, "AQU-1", "backend") // overlaps Linear "Backend"

      const org = await loadOrgState(db)
      expect(enrichTicket(t1, org).tags).toEqual([
        { name: "backend", color: "slate", source: "both" },
        { name: "HITL", color: "slate", source: "linear" },
        { name: "urgent", color: "coral", source: "custom" },
      ])

      // Filter by folder
      expect(filterAndPage(indexRows(db), org, { folderId: auth.id }).numbers).toEqual([1])
      expect(filterAndPage(indexRows(db), org, { folderId: "none" }).numbers).toEqual([3])

      // Filter by single tag (matches both Linear label and custom tag)
      expect(filterAndPage(indexRows(db), org, { tags: ["backend"] }).numbers).toEqual([2, 1])
      expect(filterAndPage(indexRows(db), org, { tags: ["urgent"] }).numbers).toEqual([2, 1])

      // Multi-tag AND vs OR filtering
      expect(filterAndPage(indexRows(db), org, {
        tags: ["HITL", "urgent"], tagMode: "all",
      }).numbers).toEqual([1])
      expect(filterAndPage(indexRows(db), org, {
        tags: ["HITL", "frontend"], tagMode: "any",
      }).numbers).toEqual([3, 1])

      // Combined folder + tag filter
      expect(filterAndPage(indexRows(db), org, {
        folderId: billing.id, tags: ["urgent", "backend"], tagMode: "all",
      }).numbers).toEqual([2])

      // Rename custom tag, remove from ticket, delete folder and tag
      await updateTag(db, { name: "urgent", newName: "priority-now", color: "plum" })
      const renamedOrg = await loadOrgState(db)
      expect(filterAndPage(indexRows(db), renamedOrg, { tags: ["priority-now"] }).numbers)
        .toEqual([2, 1])
      await removeTicketTag(db, "AQU-2", "priority-now")
      await deleteTag(db, "priority-now")
      await deleteFolder(db, auth.id)

      const finalOrg = await loadOrgState(db)
      expect(enrichTicket(t1, finalOrg).folder).toBeNull()
      // Linear labels remain intact even after custom tags are deleted
      expect(enrichTicket(t1, finalOrg).tags.map(t => t.name)).toEqual(["backend", "HITL"])
    } finally {
      db.close()
      cleanup(dir)
    }
  })

  it("exposes organization endpoints on both local explorer and hosted dashboard", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    const rows = [
      sample(1, { labels: ["API"] }),
      sample(2, { labels: ["UI"], status: "Done" }),
    ]
    install(db, snapshot(rows))
    const { url, server } = await explorer({ dir })
    const post = postClient(url)
    try {
      const cycle = await (await post("/cycles", {
        action: "create", name: "Cycle A", startsAt: "2026-12-01", endsAt: "2026-12-31",
      })).json()
      const folder = await (await post("/folders", {
        action: "create", name: "Platform", color: "teal",
      })).json()
      expect((await post("/ticket", { action: "set-cycle", id: "AQU-1", cycleId: cycle.id })).status).toBe(200)
      expect((await post("/ticket", { action: "set-folder", id: "AQU-1", folderId: folder.id })).status).toBe(200)
      expect((await post("/ticket", { action: "add-tag", id: "AQU-1", tag: "release-blocker" })).status).toBe(200)

      const filtered = await (await post("/list", {
        cycleId: cycle.id, folderId: folder.id, tags: ["api", "release-blocker"], tagMode: "all",
      })).json()
      expect(filtered.editable).toBe(true)
      expect(filtered.rows.map(r => r.id)).toEqual(["AQU-1"])
      expect(filtered.rows[0].folderName).toBe("Platform")
      expect(filtered.rows[0].cycleNumber).toBe(1)

      const brief = await (await post("/brief", { id: "AQU-1" })).json()
      expect(brief.cycle.id).toBe(cycle.id)
      expect(brief.folder.name).toBe("Platform")
      expect(brief.tags.map(t => t.name)).toEqual(["API", "release-blocker"])
    } finally {
      server.close()
      db.close()
      cleanup(dir)
    }

    // Hosted Cloudflare D1 dashboard
    const hosted = fixture(rows)
    hosted.gate.status = 200
    let cookie = ""
    const call = (path, body = {}) => dashboard(new Request(site + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { Origin: site, "Content-Type": "application/json", cookie },
    }), hosted.env)
    try {
      expect((await call("/folders", { action: "create", name: "Blocked" })).status).toBe(401)
      const login = await call("/login", { username: "qa", password: "secret" })
      cookie = login.headers.get("set-cookie").split(";")[0]
      const folder = await (await call("/folders", {
        action: "create", name: "Core", color: "sage",
      })).json()
      expect((await call("/ticket", {
        action: "set-folder", id: "AQU-2", folderId: folder.id,
      })).status).toBe(200)
      expect((await call("/ticket", {
        action: "add-tag", id: "AQU-2", tag: "shipped",
      })).status).toBe(200)
      const page = await (await call("/list", {
        folderId: folder.id, tags: ["UI", "shipped"],
      })).json()
      expect(page.total).toBe(1)
      expect(page.rows[0].id).toBe("AQU-2")
      expect(page.editable).toBe(true)
    } finally {
      hosted.close()
    }
  })

  it("supports CLI commands for cycles, folders, tags and filtered listing", () => {
    const dir = temp()
    const db = openLedger(dir, true)
    install(db, snapshot([
      sample(10, { labels: ["API"] }),
      sample(11, { labels: ["UI"] }),
    ]))
    db.close()
    const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
      env: { ...process.env, LEISURE_HOME: dir, NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
    })
    try {
      expect(run("cycle", "create", "Sprint Alpha", "--start", "2026-12-01", "--end", "2026-12-31"))
        .toContain("Sprint Alpha")
      expect(run("cycle", "assign", "AQU-10", "1")).toContain("Assigned AQU-10")
      expect(run("folder", "create", "Backend", "--color", "teal")).toContain("Backend")
      expect(run("folder", "assign", "AQU-10", "Backend")).toContain("Backend")
      expect(run("tag", "add", "AQU-10", "urgent")).toContain("#urgent")
      const filtered = JSON.parse(run("list", "--cycle", "1", "--folder", "Backend", "--tag", "API", "--tag", "urgent", "--json"))
      expect(filtered.result.map(t => t.id)).toEqual(["AQU-10"])
      const brief = run("brief", "AQU-10")
      expect(brief).toContain("Sprint Alpha")
      expect(brief).toContain("Backend")
      expect(brief).toContain("urgent")
    } finally {
      cleanup(dir)
    }
  })
})
