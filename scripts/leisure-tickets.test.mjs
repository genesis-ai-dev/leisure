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
  createCycle, createFolder, enrichTicket, filterAndPage, loadOrgState, rolloverExpiredCycles,
} from "../leisure/organize.mjs"
import {
  addLocalComment, createLocalTicket, deleteLocalTicket, getLocalTicket,
  localIndexRows, mergeIndexRows, searchLocalIndexRows, updateLocalTicket,
} from "../leisure/tickets.mjs"
import { priorityValue } from "../leisure/web/views.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

const temp = () => mkdtempSync(join(tmpdir(), "leisure-tickets-"))
const cleanup = dir => rmSync(dir, { recursive: true, force: true })
const cli = fileURLToPath(new URL("../leisure/aq.mjs", import.meta.url))

function postClient(url) {
  const { origin, hash } = new URL(url)
  return (path, data = {}) => fetch(origin + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { authorization: "Bearer " + hash.slice(1), "content-type": "application/json" },
  })
}

describe("Native Leisure tickets (AQU-###)", () => {
  it("creates sequential AQU-### tickets, survives Linear snapshot refreshes, and rolls over in cycles", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      const first = snapshot([sample(10), sample(25)], "2026-12-18T00:00:00Z")
      install(db, first)

      const expired = await createCycle(db, {
        name: "Past Sprint", startsAt: "2026-11-01", endsAt: "2026-11-14",
      }, Date.parse("2026-12-18T12:00:00Z"))
      const active = await createCycle(db, {
        name: "Active Sprint", startsAt: "2026-12-10", endsAt: "2026-12-24",
      }, Date.parse("2026-12-18T12:00:00Z"))
      const folder = await createFolder(db, { name: "Roadmap", color: "teal" })

      const t1 = await createLocalTicket(db, {
        title: "Build ticket creation",
        description: "## Details\n\n- [ ] Add modal\n- [x] Add schema",
        status: "Todo",
        priority: "High",
        assignee: "Ada",
        project: "Leisure",
        cycleId: expired.id,
        folderId: folder.id,
        tags: ["feature", "ui"],
      })
      expect(t1.id).toBe("AQU-26")
      expect(t1.source).toBe("leisure")
      expect(t1.priority).toEqual({ value: 2, name: "High" })

      const t2 = await createLocalTicket(db, { title: "Follow-up polish" })
      expect(t2.id).toBe("AQU-27")
      expect(t2.status).toBe("Todo")

      // Editing a mirrored snapshot ticket promotes it into local_tickets without duplicating it;
      // deleting a historical snapshot ticket is still disallowed.
      const promoted = await updateLocalTicket(db, { id: "AQU-10", status: "Dispatched" })
      expect(promoted.id).toBe("AQU-10")
      expect(promoted.status).toBe("Dispatched")
      expect(promoted.source).toBe("leisure")
      await expect(deleteLocalTicket(db, "AQU-10"))
        .rejects.toThrow(/cannot be deleted/i)

      // Update status, verify stateHistory transition
      const moved = await updateLocalTicket(db, { id: "AQU-26", status: "Dispatched" })
      expect(moved.status).toBe("Dispatched")
      expect(moved.stateHistory).toHaveLength(2)
      expect(moved.stateHistory[0].endedAt).toBeTruthy()
      expect(moved.stateHistory[1].state).toBe("Dispatched")

      // Add a Markdown comment
      const commented = await addLocalComment(db, {
        id: "AQU-26", author: "Grace", body: "Verified **locally**.",
      })
      expect(commented.ticket.comments).toHaveLength(1)
      expect(commented.comment.author).toBe("Grace")

      // Auto-rollover moves incomplete Leisure ticket from expired cycle to active cycle
      const rolled = await rolloverExpiredCycles(db, Date.parse("2026-12-18T12:00:00Z"))
      expect(rolled.moved).toBe(1)
      const org = await loadOrgState(db, "2026-12-18")
      const enriched = enrichTicket(await getLocalTicket(db, "AQU-26"), org)
      expect(enriched.cycle?.id).toBe(active.id)
      expect(enriched.folder?.id).toBe(folder.id)
      expect(enriched.tags.map(t => t.name)).toEqual(["feature", "ui"])

      // Search finds local ticket by body, comment, tag, or exact ID
      expect((await searchLocalIndexRows(db, "AQU-26")).map(r => r.number)).toEqual([26])
      expect((await searchLocalIndexRows(db, "verified locally")).map(r => r.number)).toEqual([26])
      expect((await searchLocalIndexRows(db, "feature")).map(r => r.number)).toEqual([26])

      // Snapshot sync preserves Leisure tickets and passes Linear audit()
      const next = snapshot([sample(10), sample(25), sample(28)], "2026-12-19T00:00:00Z")
      install(db, next, first.meta.digest)
      expect(audit(db)).toMatchObject({ total: 3, digest: next.meta.digest })
      expect((await getLocalTicket(db, "AQU-26"))?.title).toBe("Build ticket creation")

      // Next created ticket continues after the new max (28 -> 29)
      const t3 = await createLocalTicket(db, { title: "After sync" })
      expect(t3.id).toBe("AQU-29")

      // Merging linear + local index rows feeds filterAndPage cleanly
      const merged = mergeIndexRows(indexRows(db), await localIndexRows(db))
      const page = filterAndPage(merged, await loadOrgState(db, "2026-12-18"), {})
      expect(page.total).toBe(6)
      expect(page.numbers).toEqual([29, 28, 27, 26, 25, 10])

      // Delete cleanly removes ticket and its org assignments
      await deleteLocalTicket(db, "AQU-27")
      expect(await getLocalTicket(db, "AQU-27")).toBeNull()
    } finally {
      db.close()
      cleanup(dir)
    }
  })

  it("supports creating, reading, searching, updating, commenting, and deleting tickets via hosted dashboard and local explorer", async () => {
    // 1. Hosted dashboard (D1 adapter)
    const { gate, env, data, close } = fixture([sample(1), sample(42)])
    gate.status = 200
    let cookie = ""
    const call = (path, body = {}) => dashboard(new Request(site + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { Origin: site, "Content-Type": "application/json", cookie },
    }), env)
    try {
      const login = await call("/login", { username: "qa", password: "secret" })
      cookie = login.headers.get("set-cookie").split(";")[0]

      const created = await (await call("/ticket", {
        action: "create",
        title: "Hosted Leisure ticket",
        description: "Created in **hosted** dashboard.",
        status: "Backlog",
        priority: 1,
        tags: ["hosted", "urgent"],
      })).json()
      expect(created.id).toBe("AQU-43")
      expect(created.source).toBe("leisure")

      // Appears in /list and /brief
      const listed = await (await call("/list", { query: "hosted" })).json()
      expect(listed.total).toBe(1)
      expect(listed.rows[0]).toMatchObject({ id: "AQU-43", source: "leisure", status: "Backlog" })

      // Comment defaults author to authenticated email
      const commentRes = await (await call("/ticket", {
        action: "comment", id: "AQU-43", body: "Looks *solid*!",
      })).json()
      expect(commentRes.comment.author).toBe("qa@example.invalid")

      const detail = await (await call("/brief", { id: "AQU-43", digest: data.meta.digest })).json()
      expect(detail.title).toBe("Hosted Leisure ticket")
      expect(detail.comments).toHaveLength(1)
      expect(detail.tags.map(t => t.name)).toEqual(["hosted", "urgent"])

      // Updating a mirrored snapshot ticket promotes it cleanly; deleting it stays forbidden
      const promoted = await (await call("/ticket", { action: "update", id: "AQU-42", status: "Dispatched" })).json()
      expect(promoted).toMatchObject({ id: "AQU-42", status: "Dispatched", source: "leisure" })
      const denied = await call("/ticket", { action: "delete", id: "AQU-42" })
      expect(denied.status).toBe(403)

      // Update and delete Leisure ticket
      const updated = await (await call("/ticket", {
        action: "update", id: "AQU-43", status: "Done", archived: true,
      })).json()
      expect(updated.status).toBe("Done")
      expect(updated.archivedAt).toBeTruthy()

      const deleted = await (await call("/ticket", { action: "delete", id: "AQU-43" })).json()
      expect(deleted).toMatchObject({ id: "AQU-43", deleted: true })
    } finally {
      close()
    }

    // 2. Local explorer HTTP server
    const dir = temp()
    const db = openLedger(dir, true)
    install(db, snapshot([sample(5)]))
    db.close()
    const { url, server } = await explorer({ dir })
    const post = postClient(url)
    try {
      const created = await (await post("/ticket", {
        action: "create", title: "Local explorer ticket", description: "Hello",
      })).json()
      expect(created.id).toBe("AQU-6")

      const listed = await (await post("/list", {})).json()
      expect(listed.rows.map(r => r.id)).toEqual(["AQU-6", "AQU-5"])

      const brief = await (await post("/brief", { id: "AQU-6" })).json()
      expect(brief).toMatchObject({ id: "AQU-6", source: "leisure", title: "Local explorer ticket" })
    } finally {
      server.close()
      cleanup(dir)
    }
  })

  it("supports aq create, aq ticket update/comment/delete, and aq brief/list/search via CLI", () => {
    const dir = temp()
    const db = openLedger(dir, true)
    install(db, snapshot([sample(7)]))
    db.close()
    const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
      env: { ...process.env, LEISURE_HOME: dir }, encoding: "utf8",
    })
    try {
      const created = JSON.parse(run(
        "create", "CLI created ticket",
        "--description", "Some **markdown**",
        "--status", "Triage",
        "--priority", "Urgent",
        "--tag", "cli",
        "--json",
      )).result
      expect(created.id).toBe("AQU-8")
      expect(created.status).toBe("Triage")

      expect(run("brief", "AQU-8")).toContain("CLI created ticket")
      expect(run("list", "Triage")).toContain("AQU-8")
      expect(run("search", "markdown")).toContain("AQU-8")

      run("ticket", "update", "AQU-8", "--status", "Done", "--title", "CLI updated ticket")
      run("ticket", "comment", "AQU-8", "Shipped it", "--author", "Matt")
      const briefAfter = JSON.parse(run("brief", "AQU-8", "--json")).result
      expect(briefAfter.title).toBe("CLI updated ticket")
      expect(briefAfter.status).toBe("Done")
      expect(briefAfter.comments[0]).toMatchObject({ author: "Matt", body: "Shipped it" })

      expect(run("ticket", "delete", "AQU-8")).toContain("Deleted AQU-8")
      expect(run("list", "Done")).not.toContain("AQU-8")
    } finally {
      cleanup(dir)
    }
  })

  it("normalizes object, numeric, and named priority values for the web UI", () => {
    expect(priorityValue({ value: 0, name: "None" })).toBe(0)
    expect(priorityValue({ value: 1, name: "Urgent" })).toBe(1)
    expect(priorityValue({ value: 2, name: "High" })).toBe(2)
    expect(priorityValue({ value: 3, name: "Medium" })).toBe(3)
    expect(priorityValue({ value: 4, name: "Low" })).toBe(4)
    expect(priorityValue({ value: 2 })).toBe(2)
    expect(priorityValue({ name: "High" })).toBe(2)
    expect(priorityValue({ value: "", name: "Low" })).toBe(4)
    expect(priorityValue("Urgent")).toBe(1)
    expect(priorityValue("3")).toBe(3)
    expect(priorityValue(4)).toBe(4)
    expect(priorityValue(null)).toBe(0)
    expect(priorityValue(undefined)).toBe(0)
    expect(priorityValue("")).toBe(0)
    expect(priorityValue(99)).toBe(0)
  })
})
