import { DatabaseSync } from "node:sqlite"
import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import worker from "../leisure/worker.mjs"
import { dashboard } from "../leisure/dash.mjs"
import {
  createDeliverable, createRock, handlePulseAction, loadPulse, pulseAllowed, recordMetrics,
  updateDeliverable,
} from "../leisure/pulse.mjs"
import { schema, sha } from "../leisure/snapshot.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

const NOW = Date.parse("2027-03-15T12:00:00Z")

function memory() {
  const db = new DatabaseSync(":memory:")
  db.exec(schema)
  return db
}

// Same D1 shape the Worker tests use.
function d1(sqlite) {
  const result = res => ({ success: true, meta: { changes: Number(res.changes) } })
  const wrap = stmt => ({
    bind: (...args) => ({
      first: async () => stmt.get(...args) ?? null,
      all: async () => ({ results: stmt.all(...args) }),
      run: async () => result(stmt.run(...args)),
    }),
    first: async () => stmt.get() ?? null,
    all: async () => ({ results: stmt.all() }),
    run: async () => result(stmt.run()),
  })
  return { prepare: sql => wrap(sqlite.prepare(sql)), batch: async () => [] }
}

describe("Pulse metrics", () => {
  it("ranks partners by cells translated and keeps reports idempotent", async () => {
    const db = memory()
    try {
      const samples = [
        { partner: "Sample Partner A", product: "aquilla", metric: "cells_translated", month: "2027-01", value: 100 },
        { partner: "Sample Partner A", product: "aquilla", metric: "cells_translated", month: "2027-02", value: 300 },
        { partner: "Sample Partner B", product: "aquilla", metric: "cells_translated", month: "2027-02", value: 900 },
        { partner: "Sample Partner B", product: "codex", metric: "cells_translated", month: "2026-12", value: 50 },
        { partner: "Sample Partner A", product: "aquilla", metric: "projects_started", month: "2027-02", value: 2 },
        { product: "langquest", metric: "bible_projects_started", month: "2027-01", value: 4 },
        { product: "aquilla", metric: "bible_projects_started", month: "2027-03", value: 3 },
        { product: "aquilla", metric: "bible_projects_running", month: "2027-02", value: 10 },
        { product: "aquilla", metric: "bible_projects_running", month: "2027-03", value: 12 },
        { product: "codex", metric: "bible_projects_running", month: "2027-03", value: 5 },
      ]
      expect(await recordMetrics(db, { samples }, { source: "nightly", now: NOW })).toEqual({ saved: 10 })
      // A second report for the same month replaces the value. It does not add to it.
      await recordMetrics(db, { samples: [{ ...samples[0], value: 150 }] }, { now: NOW })

      const pulse = await loadPulse(db, { year: 2027, now: NOW })
      expect(pulse.ready).toBe(true)
      expect(pulse.cells.rows.map(row => [row.partner, row.yearTotal, row.allTime])).toEqual([
        ["Sample Partner B", 900, 950],
        ["Sample Partner A", 450, 450],
      ])
      expect(pulse.cells.rows[1].months.slice(0, 3)).toEqual([150, 300, 0])
      expect(pulse.cells.totals).toMatchObject({ yearTotal: 1350, allTime: 1400 })
      expect(pulse.projects.totals.months[1]).toBe(2)

      const byProduct = Object.fromEntries(pulse.bible.rows.map(row => [row.product, row]))
      expect(byProduct.langquest).toMatchObject({ yearTotal: 4, running: null })
      // Running is a point-in-time count, so the newest month wins.
      expect(byProduct.aquilla).toMatchObject({ yearTotal: 3, running: 12, runningAsOf: "2027-03" })
      expect(pulse.bible.totals).toMatchObject({ yearTotal: 7, running: 17 })
      expect(pulse.revenue).toEqual({ byCurrency: [], entries: [] })
    } finally {
      db.close()
    }
  })

  it("rejects bad samples without saving any of the batch", async () => {
    const db = memory()
    try {
      const good = { partner: "Sample Partner A", product: "aquilla", metric: "cells_translated", month: "2027-01", value: 1 }
      for (const bad of [
        { ...good, month: "2027-13" }, { ...good, value: -1 }, { ...good, value: 1.5 },
        { ...good, product: "paratext" }, { ...good, metric: "words" },
      ]) {
        await expect(recordMetrics(db, { samples: [good, bad] })).rejects.toMatchObject({ status: 400 })
      }
      await expect(recordMetrics(db, { samples: [] })).rejects.toMatchObject({ status: 400 })
      expect(db.prepare("SELECT COUNT(*) AS n FROM partner_metrics").get().n).toBe(0)
    } finally {
      db.close()
    }
  })

  it("tracks deliverables, on-time delivery and rocks", async () => {
    const db = memory()
    try {
      const late = await createDeliverable(db, {
        partner: "Sample Partner A", title: "Key terms import", owner: "Ada", due: "2027-03-01", ticket: "aqu-12",
      }, NOW)
      const onTime = await createDeliverable(db, {
        partner: "Sample Partner B", title: "Voice export", due: "2027-03-20",
      }, NOW)
      await createDeliverable(db, { partner: "Sample Partner B", title: "Checks", due: "2027-04-02" }, NOW)
      expect(late).toMatchObject({ overdue: true, ticket: "AQU-12", status: "open" })
      await expect(createDeliverable(db, { partner: "X", title: "No date" }, NOW)).rejects.toMatchObject({ status: 400 })

      await updateDeliverable(db, { id: late.id, status: "shipped" }, NOW)
      await updateDeliverable(db, { id: onTime.id, status: "shipped" }, NOW)
      await createRock(db, { year: 2027, quarter: 1, title: "Baseline live", owner: "Ada", doneMeans: "Counts in" }, NOW)
      const rock = await createRock(db, { year: 2027, quarter: 2, title: "Lead engine" }, NOW)
      await handlePulseAction(db, { action: "rock-update", id: rock.id, status: "off_track" })
      await createRock(db, { year: 2026, quarter: 4, title: "Last year" }, NOW)

      const pulse = await loadPulse(db, { year: 2027, now: NOW })
      expect(pulse.deliverables).toMatchObject({ overdue: 0, dueThisMonth: 2, shippedOnTimeThisMonth: 1 })
      expect(pulse.deliverables.open.map(d => d.title)).toEqual(["Checks"])
      expect(pulse.deliverables.closed.find(d => d.id === late.id)).toMatchObject({ onTime: false, shippedAt: "2027-03-15" })
      expect(pulse.rocks.map(r => [r.quarter, r.title, r.status])).toEqual([
        [1, "Baseline live", "on_track"], [2, "Lead engine", "off_track"],
      ])
      await expect(handlePulseAction(db, { action: "partner-delete", id: "Sample Partner A" }))
        .rejects.toMatchObject({ status: 409 })
    } finally {
      db.close()
    }
  })

  it("matches the reader list and reports revenue by currency", async () => {
    const db = memory()
    try {
      expect(pulseAllowed("", "ada@example.invalid")).toBe(false)
      expect(pulseAllowed(undefined, "ada@example.invalid")).toBe(false)
      expect(pulseAllowed("ada@example.invalid, bob", "", "Ada@Example.invalid")).toBe(true)
      expect(pulseAllowed("ada@example.invalid", "eve@example.invalid")).toBe(false)

      const add = { action: "revenue-add", partner: "Sample Partner A", month: "2027-02", amount: 1500.5, kind: "platform" }
      await handlePulseAction(db, add)
      await handlePulseAction(db, { ...add, month: "2027-03", amount: "250" })
      await handlePulseAction(db, { ...add, partner: "Sample Partner B", currency: "cad", amount: 99 })

      const { revenue } = await loadPulse(db, { year: 2027, now: NOW })
      // Currencies are reported side by side, never added together.
      expect(revenue.byCurrency.map(group => [group.currency, group.totals.yearTotal])).toEqual([
        ["CAD", 99], ["USD", 1750.5],
      ])
      expect(revenue.byCurrency[1].rows[0].months.slice(1, 3)).toEqual([1500.5, 250])
      expect(revenue.entries).toHaveLength(3)
    } finally {
      db.close()
    }
  })

  it("reports not ready before the schema migration has run", async () => {
    const db = new DatabaseSync(":memory:")
    try {
      expect(await loadPulse(db, { year: 2027, now: NOW })).toMatchObject({ ready: false, year: 2027 })
    } finally {
      db.close()
    }
  })
})

describe("Pulse API and dashboard routes", () => {
  it("accepts the metrics feed from any reader but closes everything else to unnamed readers", async () => {
    const sqlite = memory()
    const token = "leisure_" + randomBytes(32).toString("hex")
    sqlite.prepare("INSERT INTO readers VALUES('device', ?, 'metrics-bot')").run(sha(token))
    const env = {
      DB: d1(sqlite), FILES: { get: async () => null },
      IDENTITY: { fetch: async () => new Response(null, { status: 401 }) },
    }
    const call = (path, body, auth = token) => worker.fetch(new Request("https://leisure.test" + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }), env)
    try {
      expect((await call("/v1/pulse", null, "leisure_" + "0".repeat(64))).status).toBe(401)
      const fed = await call("/v1/pulse/metrics", { samples: [
        { partner: "Sample Partner A", product: "aquilla", metric: "cells_translated", month: "2027-02", value: 42 },
      ] })
      expect(await fed.json()).toEqual({ saved: 1 })
      expect(sqlite.prepare("SELECT source FROM partner_metrics").get().source).toBe("metrics-bot")
      expect((await call("/v1/pulse/metrics", { samples: [{ product: "aquilla" }] })).status).toBe(400)

      // The feed bot can report, but it cannot read Pulse or change anything else.
      const revenue = { action: "revenue-add", partner: "Sample Partner A", month: "2027-02", amount: 10 }
      const rock = { action: "rock-create", year: 2027, quarter: 1, title: "Baseline live" }
      expect((await call("/v1/pulse", revenue)).status).toBe(403)
      expect((await call("/v1/pulse", rock)).status).toBe(403)
      const closed = await call("/v1/pulse?year=2027")
      expect(closed.status).toBe(403)
      expect(Object.keys(await closed.json())).toEqual(["error"])
      env.PULSE_READERS = "someone-else"
      expect((await call("/v1/pulse?year=2027")).status).toBe(403)

      env.PULSE_READERS = "someone-else, metrics-bot"
      expect((await call("/v1/pulse", revenue)).status).toBe(200)
      const shown = await (await call("/v1/pulse?year=2027")).json()
      expect(shown.cells.totals.yearTotal).toBe(42)
      expect(shown.revenue.byCurrency[0].totals.yearTotal).toBe(10)
    } finally {
      sqlite.close()
    }
  })

  it("serves Pulse data on the dashboard only to signed-in accounts named in PULSE_READERS", async () => {
    const hosted = fixture([sample(1)])
    const post = (path, body, cookie) => dashboard(new Request(site + path, {
      method: "POST",
      headers: {
        Origin: site, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    }), hosted.env)
    try {
      const page = await dashboard(new Request(site + "/pulse"), hosted.env)
      expect(page.status).toBe(200)
      expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8")
      expect(await page.text()).toContain("/pulse.mjs")
      const script = await dashboard(new Request(site + "/pulse.mjs"), hosted.env)
      expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8")

      expect((await post("/pulse/data", { year: 2027 })).status).toBe(401)
      hosted.gate.status = 200
      const login = await post("/login", { username: "qa", password: "secret" })
      const cookie = login.headers.get("Set-Cookie").split(";")[0]

      // A signed-in ticket reader who is not on the list gets nothing from Pulse.
      const rock = { action: "rock-create", year: 2027, quarter: 1, title: "Baseline live" }
      const revenue = { action: "revenue-add", partner: "Sample Partner A", month: "2027-01", amount: 5 }
      for (const list of [undefined, "", "someone@example.invalid"]) {
        hosted.env.PULSE_READERS = list
        const denied = await post("/pulse/data", { year: 2027 }, cookie)
        expect(denied.status).toBe(403)
        expect(Object.keys(await denied.json())).toEqual(["error"])
        expect((await post("/pulse/save", rock, cookie)).status).toBe(403)
        expect((await post("/pulse/save", revenue, cookie)).status).toBe(403)
        expect((await (await post("/list", {}, cookie)).json()).pulse).toBe(false)
      }

      hosted.env.PULSE_READERS = "someone@example.invalid, QA@example.invalid"
      expect((await (await post("/list", {}, cookie)).json()).pulse).toBe(true)
      expect((await post("/pulse/save", rock, cookie)).status).toBe(200)
      expect((await post("/pulse/save", revenue, cookie)).status).toBe(200)
      expect((await post("/pulse/save", { action: "nope" }, cookie)).status).toBe(400)
      const open = await (await post("/pulse/data", { year: 2027 }, cookie)).json()
      expect(open.rocks.map(r => r.title)).toEqual(["Baseline live"])
      expect(open.revenue.entries).toHaveLength(1)
    } finally {
      hosted.close()
    }
  })
})
