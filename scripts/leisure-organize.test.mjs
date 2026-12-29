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
  addTicketTag, createCycle, createFolder, createPerson, createStatus, createTag,
  deleteCycle, deleteFolder, deletePerson, deleteStatus, deleteTag,
  enrichTicket, filterAndPage, listPeople, listStatuses, loadOrgState, nextCycleFor,
  removeTicketTag, reorderStatuses, rolloverCycle, rolloverExpiredCycles,
  setTicketCycle, setTicketFolder, updateCycle, updateFolder, updatePerson,
  updateStatus, updateTag,
} from "../leisure/organize.mjs"
import { createLocalTicket, getLocalTicket, localIndexRows, mergeIndexRows } from "../leisure/tickets.mjs"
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
      const first = snapshot([t1, t2, t3, t4], "2026-12-18T00:00:00Z")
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

      // Removing a tag with both Linear and custom sources promotes the ticket and removes it completely
      await removeTicketTag(db, "AQU-1", "backend")
      const afterRemoveBoth = await loadOrgState(db)
      const localT1 = JSON.parse(db.prepare("SELECT payload FROM local_tickets WHERE number=1").get().payload)
      expect(enrichTicket(localT1, afterRemoveBoth).tags.map(t => t.name)).toEqual(["HITL"])
      // Removing the remaining tag leaves the ticket with no tags while other tickets stay intact
      await removeTicketTag(db, "AQU-1", "HITL")
      expect(enrichTicket(localT1, await loadOrgState(db)).tags).toEqual([])
      expect(enrichTicket(t2, await loadOrgState(db)).tags.map(t => t.name)).toEqual(["backend"])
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

      // Removing a Linear-synced label from AQU-1 via /ticket remove-tag removes it from brief & list
      expect((await post("/ticket", { action: "remove-tag", id: "AQU-1", tag: "API" })).status).toBe(200)
      const briefAfterRemove = await (await post("/brief", { id: "AQU-1" })).json()
      expect(briefAfterRemove.tags.map(t => t.name)).toEqual(["release-blocker"])
      const listByApi = await (await post("/list", { tags: ["API"] })).json()
      expect(listByApi.rows).toEqual([])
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

      // Hosted dashboard can also remove a Linear-synced label directly from a ticket
      expect((await call("/ticket", {
        action: "remove-tag", id: "AQU-2", tag: "UI",
      })).status).toBe(200)
      const afterRemove = await (await call("/list", { folderId: folder.id })).json()
      expect(afterRemove.rows[0].tags.map(t => t.name)).toEqual(["shipped"])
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

  it("automatically rolls incomplete tickets from expired cycles into the next cycle", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      const t1 = sample(1, { status: "Todo" })
      const t2 = sample(2, { status: "Dispatched" })
      const t3 = sample(3, { status: "Done" })
      const t4 = sample(4, { status: "Canceled" })
      const t5 = sample(5, { status: "Todo", archivedAt: "2026-12-01T00:00:00Z" })
      install(db, snapshot([t1, t2, t3, t4, t5]))

      const day1 = Date.parse("2026-12-10T12:00:00Z")
      const expired1 = await createCycle(db, {
        name: "Past 1", startsAt: "2026-11-01", endsAt: "2026-11-14",
      }, day1)
      const expired2 = await createCycle(db, {
        name: "Past 2", startsAt: "2026-11-15", endsAt: "2026-11-28",
      }, day1)

      // Assign tickets while no next cycle exists yet
      await setTicketCycle(db, "AQU-1", expired1.id, day1)
      await setTicketCycle(db, "AQU-2", expired2.id, day1)
      await setTicketCycle(db, "AQU-3", expired1.id, day1)
      await setTicketCycle(db, "AQU-4", expired1.id, day1)
      await setTicketCycle(db, "AQU-5", expired1.id, day1)

      // With no active/upcoming cycle, nothing rolls over yet
      expect((await rolloverExpiredCycles(db, day1)).moved).toBe(0)

      // Creating an upcoming cycle automatically rolls both expired cycles' incomplete tickets into it
      const upcoming = await createCycle(db, {
        name: "Upcoming Sprint", startsAt: "2026-12-20", endsAt: "2026-12-31",
      }, day1)
      expect(upcoming.rolledOver).toBe(2)
      expect(upcoming.rollovers).toHaveLength(2)

      const afterUpcoming = await loadOrgState(db, "2026-12-10")
      expect(filterAndPage(indexRows(db), afterUpcoming, { cycleId: upcoming.id }).numbers)
        .toEqual([2, 1])
      // Done, Canceled, and Archived tickets stay in Past 1
      expect(filterAndPage(indexRows(db), afterUpcoming, { cycleId: expired1.id }).numbers)
        .toEqual([5, 4, 3])
      expect(filterAndPage(indexRows(db), afterUpcoming, { cycleId: expired2.id }).numbers)
        .toEqual([])

      // Idempotent on repeat run
      expect((await rolloverExpiredCycles(db, day1)).moved).toBe(0)

      // When time advances past Upcoming Sprint and a newer cycle exists, incomplete tickets roll again
      const later = Date.parse("2027-01-03T12:00:00Z")
      const nextActive = await createCycle(db, {
        name: "January Sprint", startsAt: "2027-01-01", endsAt: "2027-01-14",
      }, later)
      expect(nextActive.rolledOver).toBe(2)

      const afterJan = await loadOrgState(db, "2027-01-03")
      expect(filterAndPage(indexRows(db), afterJan, { cycleId: nextActive.id }).numbers)
        .toEqual([2, 1])
      expect(filterAndPage(indexRows(db), afterJan, { cycleId: upcoming.id }).numbers)
        .toEqual([])

      // nextCycleFor prefers active cycle starting at/after expiry over broader overlapping active cycles
      const sampleCycles = [
        { id: "old", number: 1, startsAt: "2026-12-01", endsAt: "2026-12-14", status: "completed" },
        { id: "quarter", number: 2, startsAt: "2026-12-01", endsAt: "2027-02-28", status: "active" },
        { id: "sprint2", number: 3, startsAt: "2026-12-15", endsAt: "2026-12-28", status: "active" },
        { id: "sprint3", number: 4, startsAt: "2026-12-29", endsAt: "2027-01-11", status: "upcoming" },
      ]
      expect(nextCycleFor(sampleCycles, sampleCycles[0], "2026-12-18")?.id).toBe("sprint2")
    } finally {
      db.close()
      cleanup(dir)
    }
  })

  it("rolls expired cycles automatically on hosted dashboard reads and supports Linear label color updates", async () => {
    const rows = [
      sample(1, { status: "Todo", labels: ["Backend"] }),
      sample(2, { status: "Done", labels: ["Backend"] }),
    ]
    const hosted = fixture(rows)
    hosted.gate.status = 200
    let cookie = ""
    const call = (path, body = {}) => dashboard(new Request(site + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { Origin: site, "Content-Type": "application/json", cookie },
    }), hosted.env)
    try {
      const login = await call("/login", { username: "qa", password: "secret" })
      cookie = login.headers.get("set-cookie").split(";")[0]

      // Create an expired cycle and assign both tickets to it
      const past = await (await call("/cycles", {
        action: "create", name: "Old Sprint", startsAt: "2020-01-01", endsAt: "2020-01-14",
      })).json()
      expect((await call("/ticket", { action: "set-cycle", id: "AQU-1", cycleId: past.id })).status).toBe(200)
      expect((await call("/ticket", { action: "set-cycle", id: "AQU-2", cycleId: past.id })).status).toBe(200)

      // Creating a future/active cycle automatically rolls AQU-1 (Todo) while keeping AQU-2 (Done)
      const next = await (await call("/cycles", {
        action: "create", name: "Current Sprint", startsAt: "2026-01-01", endsAt: "2099-12-31",
      })).json()
      expect(next.rolledOver).toBe(1)

      const inNext = await (await call("/list", { cycleId: next.id })).json()
      expect(inNext.rows.map(r => r.id)).toEqual(["AQU-1"])
      const inPast = await (await call("/list", { cycleId: past.id })).json()
      expect(inPast.rows.map(r => r.id)).toEqual(["AQU-2"])

      // Assign AQU-1 back into expired cycle directly, then confirm /list auto-rolls it back into next
      expect((await call("/ticket", { action: "set-cycle", id: "AQU-1", cycleId: past.id })).status).toBe(200)
      const autoList = await (await call("/list", { cycleId: next.id })).json()
      expect(autoList.rows.map(r => r.id)).toEqual(["AQU-1"])
      expect(autoList.rollovers).toHaveLength(1)
      expect(autoList.rollovers[0]).toMatchObject({ fromId: past.id, toId: next.id, moved: 1 })

      // Customize color on a Linear-only label and reset it without removing Linear label
      const recolored = await call("/tags", { action: "update", name: "Backend", color: "teal" })
      expect(recolored.status).toBe(200)
      expect(await recolored.json()).toMatchObject({ name: "Backend", color: "teal" })

      const tagList = await (await call("/list")).json()
      const backendTag = tagList.tags.find(t => t.name === "Backend")
      expect(backendTag).toMatchObject({ color: "teal", source: "linear", defined: true, count: 2 })

      // Cannot rename a non-existent tag
      const badRename = await call("/tags", { action: "update", name: "NoSuchTag", newName: "Other" })
      expect(badRename.status).toBe(404)

      // Deleting color override restores default slate while Linear label persists
      expect((await call("/tags", { action: "delete", name: "Backend" })).status).toBe(200)
      const afterReset = await (await call("/list")).json()
      expect(afterReset.tags.find(t => t.name === "Backend"))
        .toMatchObject({ color: "slate", source: "linear", defined: false, count: 2 })
    } finally {
      hosted.close()
    }
  })

  it("auto-rolls expired cycles via CLI and supports aq cycle rollover without args", () => {
    const dir = temp()
    const db = openLedger(dir, true)
    install(db, snapshot([
      sample(20, { status: "Todo" }),
      sample(21, { status: "Done" }),
    ]))
    db.close()
    const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
      env: { ...process.env, LEISURE_HOME: dir, NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
    })
    try {
      run("cycle", "create", "Expired Sprint", "--start", "2020-01-01", "--end", "2020-01-14")
      run("cycle", "assign", "AQU-20", "1")
      run("cycle", "assign", "AQU-21", "1")
      run("cycle", "create", "Active Sprint", "--start", "2026-01-01", "--end", "2099-12-31")
      const inActive = JSON.parse(run("list", "--cycle", "2", "--json"))
      expect(inActive.result.map(t => t.id)).toEqual(["AQU-20"])
      const inExpired = JSON.parse(run("list", "--cycle", "1", "--json"))
      expect(inExpired.result.map(t => t.id)).toEqual(["AQU-21"])
      expect(run("cycle", "rollover")).toContain("No expired cycles needed rollover")
    } finally {
      cleanup(dir)
    }
  })

  it("manages custom workflow statuses (create, rename, reorder, delete) and drives ticket validation & cycles", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      install(db, snapshot([sample(1, { status: "Todo" })]))

      // Built-in defaults are active before customization
      const initial = await listStatuses(db)
      const initialNames = initial.map(s => s.name)
      expect(initialNames).toContain("Todo")
      expect(initialNames).toContain("Done")
      expect(initialNames).toContain("Dev Shaped Task")
      expect(initialNames.indexOf("Dev Shaped Task")).toBe(initialNames.indexOf("Backlog") + 1)
      expect(initialNames.indexOf("Todo")).toBe(initialNames.indexOf("Dev Shaped Task") + 1)
      expect(initial.find(s => s.name === "Dev Shaped Task")).toMatchObject({
        category: "todo", color: "indigo",
      })

      // Reserved names rejected
      await expect(createStatus(db, { name: "Archived" })).rejects.toThrow(/reserved/i)
      await expect(createStatus(db, { name: "All tickets" })).rejects.toThrow(/reserved/i)

      // Create custom status and assign a ticket to it
      const review = await createStatus(db, { name: "In Review", category: "in_progress", color: "indigo" })
      expect(review).toMatchObject({ name: "In Review", category: "in_progress", color: "indigo" })

      const ticket = await createLocalTicket(db, { title: "Check custom status", status: "In Review" })
      expect(ticket.status).toBe("In Review")

      // Cycle progress recognizes custom in_progress and done categories
      const cycle = await createCycle(db, {
        name: "Custom Sprint", startsAt: "2026-12-01", endsAt: "2026-12-31",
      }, Date.parse("2026-12-15T12:00:00Z"))
      await setTicketCycle(db, ticket.id, cycle.id)
      const org1 = await loadOrgState(db, "2026-12-15")
      const merged1 = mergeIndexRows(indexRows(db), await localIndexRows(db))
      const page1 = filterAndPage(merged1, org1, { cycleId: cycle.id })
      expect(page1.cycles[0]).toMatchObject({ total: 1, inProgress: 1, completed: 0, incomplete: 1 })

      // Rename status updates existing local_tickets in that status
      const renamed = await updateStatus(db, { id: review.id, name: "Code Review", category: "done", color: "pine" })
      expect(renamed).toMatchObject({ name: "Code Review", category: "done", color: "pine" })
      expect((await getLocalTicket(db, ticket.id)).status).toBe("Code Review")

      const org2 = await loadOrgState(db, "2026-12-15")
      const merged2 = mergeIndexRows(indexRows(db), await localIndexRows(db))
      const page2 = filterAndPage(merged2, org2, { cycleId: cycle.id })
      expect(page2.cycles[0]).toMatchObject({ total: 1, inProgress: 0, completed: 1, incomplete: 0 })

      // Reorder status upward and verify lane order
      const beforeOrder = (await listStatuses(db)).map(s => s.name)
      const idxBefore = beforeOrder.indexOf("Code Review")
      const afterReorder = await reorderStatuses(db, { id: review.id, direction: "up" })
      expect(afterReorder.map(s => s.name).indexOf("Code Review")).toBe(idxBefore - 1)

      // Delete status with reassignTo migrates local_tickets cleanly
      const del = await deleteStatus(db, { id: review.id, reassignTo: "Done" })
      expect(del).toMatchObject({ id: review.id, deleted: true })
      expect((await getLocalTicket(db, ticket.id)).status).toBe("Done")
      expect((await listStatuses(db)).some(s => s.id === review.id)).toBe(false)
    } finally {
      db.close()
      cleanup(dir)
    }
  })

  it("manages assignable people with usernames and avatars and resolves them across tickets and comments", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    const pngAvatar = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    try {
      const mirrored = sample(1, { assignee: "ada@example.com" })
      install(db, snapshot([mirrored]))

      // Rejects unsafe avatar formats
      await expect(createPerson(db, { username: "bad", avatar: "data:image/svg+xml;base64,PHN2Zz4=" }))
        .rejects.toThrow(/avatar/i)
      await expect(createPerson(db, { username: "bad2", avatar: "http://example.com/a.png" }))
        .rejects.toThrow(/https/i)

      // Create people with username (leading @ stripped), optional email, and avatar
      const ada = await createPerson(db, {
        username: "@ada",
        displayName: "Ada Lovelace",
        email: "ada@example.com",
        avatar: pngAvatar,
        color: "teal",
      })
      expect(ada).toMatchObject({
        username: "ada",
        displayName: "Ada Lovelace",
        email: "ada@example.com",
        avatar: pngAvatar,
        color: "teal",
      })

      const matt = await createPerson(db, {
        username: "mthomas",
        email: "matt@example.com",
        avatar: "https://example.com/matt.png",
        color: "pine",
      })
      expect(matt.username).toBe("mthomas")

      // Creating a ticket with email normalizes assignee to canonical username
      const created = await createLocalTicket(db, { title: "Avatar ticket", assignee: "matt@example.com" })
      expect(created.assignee).toBe("mthomas")

      const org = await loadOrgState(db)
      // Mirrored ticket assigned by email resolves to Ada's username & avatar
      const enrichedMirrored = enrichTicket(mirrored, org)
      expect(enrichedMirrored.assigneePerson).toMatchObject({
        id: ada.id, username: "ada", avatar: pngAvatar, color: "teal",
      })

      // Filtering by assignee username matches both mirrored email-assigned and native username-assigned tickets
      const merged = mergeIndexRows(indexRows(db), await localIndexRows(db))
      expect(filterAndPage(merged, org, { assignee: "ada" }).numbers).toEqual([1])
      expect(filterAndPage(merged, org, { assignee: "mthomas" }).numbers).toEqual([2])

      // Renaming username updates local_tickets assigned to that person
      await updatePerson(db, { id: matt.id, username: "matt" })
      expect((await getLocalTicket(db, created.id)).assignee).toBe("matt")
      expect((await listPeople(db)).map(p => p.username)).toEqual(["ada", "matt"])

      // Deleting person removes them from directory without deleting tickets
      await deletePerson(db, matt.id)
      expect((await listPeople(db)).map(p => p.username)).toEqual(["ada"])
      expect((await getLocalTicket(db, created.id)).assignee).toBe("matt")
    } finally {
      db.close()
      cleanup(dir)
    }

    // Hosted dashboard resolves authenticated email to registered username on comments and supports /statuses & /people
    const hosted = fixture([sample(10)])
    hosted.gate.status = 200
    let cookie = ""
    const call = (path, body = {}) => dashboard(new Request(site + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { Origin: site, "Content-Type": "application/json", cookie },
    }), hosted.env)
    try {
      const login = await call("/login", { username: "qa", password: "secret" })
      cookie = login.headers.get("set-cookie").split(";")[0]

      const personRes = await call("/people", {
        action: "create", username: "qa_lead", email: "qa@example.invalid", avatar: pngAvatar,
      })
      expect(personRes.status).toBe(200)
      const statusRes = await call("/statuses", {
        action: "create", name: "QA Signoff", category: "in_progress", color: "teal",
      })
      expect(statusRes.status).toBe(200)

      const cmt = await (await call("/ticket", {
        action: "comment", id: "AQU-10", body: "Signed off!",
      })).json()
      expect(cmt.comment.author).toBe("qa_lead")

      const moved = await (await call("/ticket", {
        action: "update", id: "AQU-10", status: "QA Signoff", assignee: "qa_lead",
      })).json()
      expect(moved).toMatchObject({ status: "QA Signoff", assignee: "qa_lead" })

      const page = await (await call("/list", { assignee: "qa_lead" })).json()
      expect(page.total).toBe(1)
      expect(page.rows[0].assigneePerson).toMatchObject({ username: "qa_lead", avatar: pngAvatar })
      expect(page.statuses.map(s => s.name)).toContain("QA Signoff")

      // Hosted D1 batched status reorder by explicit ids persists cleanly
      const origIds = page.statuses.map(s => s.id)
      const swappedIds = [origIds[1], origIds[0], ...origIds.slice(2)]
      const reorderRes = await call("/statuses", { action: "reorder", ids: swappedIds })
      expect(reorderRes.status).toBe(200)
      const reordered = await reorderRes.json()
      expect(reordered.map(s => s.id)).toEqual(swappedIds)
      const pageAfter = await (await call("/list", {})).json()
      expect(pageAfter.statuses.map(s => s.id)).toEqual(swappedIds)

      // Priority filtering, sort order, and custom page limit on /list
      const pHigh = await (await call("/ticket", {
        action: "create", title: "Urgent follow-up", priority: 1,
      })).json()
      // Update AQU-10 after pHigh is created so AQU-10 has an older createdAt but a newer updatedAt
      await new Promise(resolve => setTimeout(resolve, 5))
      await call("/ticket", {
        action: "comment", id: "AQU-10", body: "Follow-up after urgent ticket",
      })
      const urgentOnly = await (await call("/list", { priority: "1" })).json()
      expect(urgentOnly.rows.map(r => r.id)).toEqual([pHigh.id])
      const oldestFirst = await (await call("/list", { sort: "oldest", limit: 1 })).json()
      expect(oldestFirst.total).toBe(2)
      expect(oldestFirst.rows.map(r => r.id)).toEqual(["AQU-10"])
      const oldestDateFirst = await (await call("/list", { sort: "oldest_date" })).json()
      expect(oldestDateFirst.rows.map(r => r.id)).toEqual(["AQU-10", pHigh.id])
      expect(oldestDateFirst.rows[0].createdAt).toBe("2026-12-14T09:00:00Z")
      const newestCreatedFirst = await (await call("/list", { sort: "newest_date" })).json()
      expect(newestCreatedFirst.rows.map(r => r.id)).toEqual([pHigh.id, "AQU-10"])
      const updatedDateFirst = await (await call("/list", { sort: "updated" })).json()
      expect(updatedDateFirst.rows.map(r => r.id)).toEqual(["AQU-10", pHigh.id])
      const byPriority = await (await call("/list", { sort: "priority" })).json()
      expect(byPriority.rows.map(r => r.id)).toEqual([pHigh.id, "AQU-10"])
    } finally {
      hosted.close()
    }
  })

  it("sorts by created date and updated date independently of ticket number", () => {
    const emptyOrg = {
      statuses: [],
      cycles: [],
      folders: [],
      tags: [],
      people: [],
      clusters: [],
      ticketCycle: new Map(),
      ticketFolder: new Map(),
      ticketTags: new Map(),
      ticketCluster: new Map(),
      tagByKey: new Map(),
      personByKey: new Map(),
    }
    const items = [
      {
        number: 100, uuid: "u-100", status: "Triage", archived: 0,
        createdAt: "2026-10-01T12:00:00Z", updatedAt: "2026-10-01T12:00:00Z",
      },
      {
        number: 105, uuid: "u-105", status: "Triage", archived: 0,
        createdAt: "2026-07-15T08:00:00Z", updatedAt: "2026-12-20T08:00:00Z",
      },
      {
        number: 102, uuid: "u-102", status: "Triage", archived: 0,
        createdAt: "2026-07-15T08:00:00Z", updatedAt: "2026-11-10T08:00:00Z",
      },
      {
        number: 101, uuid: "u-101", status: "Triage", archived: 0,
        createdAt: null, updatedAt: null,
      },
    ]
    const byOldestTicket = filterAndPage(items, emptyOrg, { sort: "oldest" })
    expect(byOldestTicket.items.map(i => i.number)).toEqual([100, 101, 102, 105])

    const byOldestDate = filterAndPage(items, emptyOrg, { sort: "oldest_date" })
    expect(byOldestDate.items.map(i => i.number)).toEqual([102, 105, 100, 101])

    const byNewestDate = filterAndPage(items, emptyOrg, { sort: "newest_date" })
    expect(byNewestDate.items.map(i => i.number)).toEqual([100, 105, 102, 101])

    const byUpdatedDate = filterAndPage(items, emptyOrg, { sort: "updated" })
    expect(byUpdatedDate.items.map(i => i.number)).toEqual([105, 102, 100, 101])
  })

  it("filters out Done, Deployed, Cancelled, Duplicate and Archived tickets with hideDone and uses Cancelled spelling", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      const seed = [
        sample(1, { status: "Triage" }),
        sample(2, { status: "Todo" }),
        sample(3, { status: "Dispatched" }),
        sample(4, { status: "Awaiting Deployment" }),
        sample(5, { status: "Deployed" }),
        sample(6, { status: "Done" }),
        sample(7, { status: "Cancelled" }),
        sample(8, { status: "Canceled" }), // legacy single-l mirrored Linear ticket
        sample(9, { status: "Duplicate" }),
        sample(10, { status: "Todo", archivedAt: "2026-12-18T00:00:00Z" }),
      ]
      install(db, snapshot(seed))

      // Default statuses use Canadian/British "Cancelled" spelling
      const statuses = await listStatuses(db)
      expect(statuses.map(s => s.name)).toContain("Cancelled")
      expect(statuses.map(s => s.name)).not.toContain("Canceled")

      const org = await loadOrgState(db)
      // Legacy "Canceled" mirrored ticket is normalized to "Cancelled" with no duplicate lane
      const allPage = filterAndPage(indexRows(db), org, {})
      expect(allPage.total).toBe(10)
      expect(allPage.lanes.find(l => l.name === "Cancelled")?.count).toBe(2)
      expect(allPage.lanes.find(l => l.name === "Canceled")).toBeUndefined()
      expect(enrichTicket(seed[7], org).status).toBe("Cancelled")

      // hideDone excludes Done, Deployed, Cancelled, legacy Canceled, Duplicate, and Archived
      const openPage = filterAndPage(indexRows(db), org, { hideDone: true })
      expect(openPage.numbers).toEqual([4, 3, 2, 1])
      expect(openPage.total).toBe(4)
      // Sidebar lane counts remain visible so users can still inspect terminal lanes
      expect(openPage.lanes.find(l => l.name === "Done")?.count).toBe(1)
      expect(openPage.lanes.find(l => l.name === "Deployed")?.count).toBe(1)
      expect(openPage.lanes.find(l => l.name === "Cancelled")?.count).toBe(2)
      expect(openPage.lanes.find(l => l.name === "Duplicate")?.count).toBe(1)
      expect(openPage.lanes.find(l => l.name === "Archived")?.count).toBe(1)

      // Custom status in "done" or "canceled" category is also hidden by hideDone
      await createStatus(db, { name: "Shipped", category: "done", color: "pine" })
      await createStatus(db, { name: "Won't Do", category: "cancelled", color: "slate" })
      await createLocalTicket(db, { title: "Shipped item", status: "Shipped" })
      await createLocalTicket(db, { title: "Dropped item", status: "Won't Do" })
      await createLocalTicket(db, { title: "Legacy spelling write", status: "Canceled" })
      const localCancelled = await getLocalTicket(db, "AQU-13")
      expect(localCancelled.status).toBe("Cancelled")

      const orgCustom = await loadOrgState(db)
      const combined = mergeIndexRows(indexRows(db), await localIndexRows(db))
      const openCustom = filterAndPage(combined, orgCustom, { hideDone: true })
      expect(openCustom.numbers).toEqual([4, 3, 2, 1])
    } finally {
      db.close()
    }

    // CLI --hide-done flag excludes terminal & archived tickets
    const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
      env: { ...process.env, LEISURE_HOME: dir, NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
    })
    try {
      const cliRes = JSON.parse(run("list", "--hide-done", "--json"))
      expect(cliRes.result.map(t => t.id)).toEqual(["AQU-4", "AQU-3", "AQU-2", "AQU-1"])
    } finally {
      cleanup(dir)
    }

    // Hosted dashboard /list supports hideDone and normalizes legacy "Canceled" to "Cancelled"
    const hosted = fixture([
      sample(20, { status: "Todo" }),
      sample(21, { status: "Done" }),
      sample(22, { status: "Deployed" }),
      sample(23, { status: "Canceled" }),
      sample(24, { status: "Duplicate" }),
      sample(25, { status: "Todo", archivedAt: "2026-12-18T00:00:00Z" }),
    ])
    hosted.gate.status = 200
    let cookie = ""
    const call = (path, body = {}) => dashboard(new Request(site + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { Origin: site, "Content-Type": "application/json", cookie },
    }), hosted.env)
    try {
      const login = await call("/login", { username: "qa", password: "secret" })
      cookie = login.headers.get("set-cookie").split(";")[0]
      const all = await (await call("/list", {})).json()
      expect(all.total).toBe(6)
      expect(all.rows.find(r => r.id === "AQU-23")?.status).toBe("Cancelled")
      const openOnly = await (await call("/list", { hideDone: true })).json()
      expect(openOnly.total).toBe(1)
      expect(openOnly.rows.map(r => r.id)).toEqual(["AQU-20"])
      expect((await call("/list", { hideDone: "yes" })).status).toBe(400)
    } finally {
      hosted.close()
    }
  })
})
