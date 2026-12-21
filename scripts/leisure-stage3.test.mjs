import { describe, expect, it } from "vitest"
import { execFile } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { authority } from "../leisure/ledger.mjs"
import { outbox, rehearse } from "../leisure/lab.mjs"
import { context, route } from "../leisure/client.mjs"
import { explorer } from "../leisure/explorer.mjs"
import { install, openLedger, origin } from "../leisure/local.mjs"
import { publishSQL, schema, snapshot } from "../leisure/snapshot.mjs"
import worker from "../leisure/worker.mjs"
import { dashboard } from "../leisure/dash.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

const temp = () => mkdtempSync(join(tmpdir(), "leisure-lab-"))
const cleanup = dir => rmSync(dir, { recursive: true, force: true })
const a = "agent-a", b = "agent-b"
const command = (type, fields) => ({ type, id: randomUUID(), ...fields })
const proposed = () => command("propose", { title: "Test" })
function work(ledger) {
  const { ticket } = ledger.send(a, proposed())
  const view = () => ledger.view(ticket)
  const send = (actor, type, fields) => ledger.send(actor, command(type,
    { ticket, expected: view().version, ...fields }))
  return { ticket, view, send }
}
function race(dir, actor, cmd) {
  const cli = fileURLToPath(new URL("../leisure/aq.mjs", import.meta.url))
  return new Promise(resolve => {
    const child = execFile(process.execPath, [cli, "lab", "send", actor, "--json"],
      { env: { LEISURE_HOME: dir } }, (err, stdout, stderr) =>
        resolve({ actor, ok: !err, output: stdout + stderr }))
    child.stdin.end(JSON.stringify(cmd))
  })
}

describe("Rehearsal authority", () => {
  it("serializes competing CLI processes, preserves ownership and fences stale updates", async () => {
    const dir = temp()
    const path = join(dir, "rehearsal")
    const ledger = authority(path)
    try {
      const { ticket, view, send } = work(ledger)
      expect(() => send(a, "claim")).toThrow(/status/)
      expect(() => send(a, "promote")).toThrow(/role/)
      send("human", "promote", { criteria: "Specified", assignee: "Ada" })
      for (const flag of ["hitl", "blocked"]) {
        send("human", "hold", { hitl: false, blocked: false, [flag]: true })
        expect(() => send(a, "claim")).toThrow(/Held/)
      }
      send("human", "hold", { hitl: false, blocked: false })
      const claim = command("claim", { ticket, expected: view().version })
      const results = await Promise.all([race(dir, a, claim), race(dir, b, claim)])
      expect(results.filter(r => r.ok)).toHaveLength(1)
      expect(results.find(r => !r.ok).output).toMatch(/Version conflict/)
      const winner = results.find(r => r.ok)
      const other = winner.actor === a ? b : a
      const receipt = ledger.send(winner.actor, claim)
      expect(receipt).toEqual(JSON.parse(winner.output).result)
      expect(view()).toMatchObject({ assignee: "Ada", claim: { actor: winner.actor } })
      expect(() => ledger.send(winner.actor, { ...claim, expected: 99 })).toThrow(/reused/)
      expect(() => send(other, "renew", { generation: 1 })).toThrow(/Another/)
      expect(() => send("human", "recover", { inspection: "Checked" })).toThrow(/Live claim/)
      ledger.send("human", command("revoke", { target: winner.actor }))
      expect(() => ledger.send(winner.actor, claim)).toThrow(/revoked/)
      send("human", "recover", { inspection: "No pending work" })
      send(other, "claim")
      expect(view().generation).toBe(2)
      expect(() => send(other, "fixed", { generation: 1 })).toThrow(/claim/)
      const head = "a".repeat(40), newer = "b".repeat(40)
      const proof = { generation: 2, head, tests: "Vitest" }
      expect(() => send(other, "fixed", { ...proof, head: [head] })).toThrow(/commit/)
      send(other, "fixed", proof)
      const walk = { generation: 2, head, pr: 1, base: "dev", verdict: "PASS" }
      send("qa", "walk", walk)
      send(other, "fixed", { ...proof, head: newer })
      expect(() => send("qa", "walk", walk)).toThrow(/current head/)
      expect(() => send("release", "merged", { ...walk, merge: head })).toThrow(/status/)
      send("qa", "walk", { ...walk, head: newer })
      send("release", "merged", { ...walk, head: newer, merge: head })
      for (const evidence of [
        { tag: "2026.12.14.06", contains: newer },
        { tag: "2026.02.31.06", contains: head },
      ]) expect(() => send("release", "deployed", evidence)).toThrow(/production/)
      const before = view()
      const db = new DatabaseSync(join(path, "journal.sqlite"))
      try {
        expect(() => db.exec("DELETE FROM journal")).toThrow(/Immutable/)
        expect(() => db.exec("UPDATE journal SET at=0")).toThrow(/Immutable/)
        db.exec("DELETE FROM views")
      } finally { db.close() }
      ledger.replay()
      expect(view()).toEqual(before)
      expect(ledger.events().filter(row => JSON.parse(row.body).type === "claim")).toHaveLength(2)
    } finally {
      ledger.close()
      cleanup(dir)
    }
  })

  it("checks expiry against the authority clock, rejects holds and replays the full lifecycle", () => {
    let now = 100
    const ledger = authority(null, () => now)
    try {
      const { view, send } = work(ledger)
      send("human", "promote", { criteria: "Test" })
      send(a, "claim")
      now = view().claim.expires
      expect(() => send(a, "renew", { generation: 1 })).toThrow(/claim/)
      send("human", "recover", { inspection: "No branch" })
      send(b, "claim")
      send("human", "hold", { hitl: true, blocked: false })
      expect(() => send(b, "fixed", { generation: 2 })).toThrow(/Held/)
      expect(rehearse()).toMatchObject({ status: "Deployed", events: 7, replayMatched: true })
    } finally { ledger.close() }
  })

  it("keeps private drafts out of delivery and survives a lost receipt across restarts", () => {
    const dir = temp()
    const ledger = authority()
    let box = outbox(dir)
    try {
      const { ticket, view } = work(ledger)
      const note = { type: "observe", ticket, body: "local note" }
      box.draft(a, { ...note, body: "PRIVATE CANARY" })
      for (const fields of [{ ...note, type: "claim" }, { ...note, ticket: "AQU-1" },
        { ...note, approved: true }]) expect(() => box.draft(a, fields)).toThrow()
      const approved = box.draft(a, note)
      expect(() => box.approve(b, approved)).toThrow()
      box.approve(a, approved)
      expect(() => box.flush(a, (actor, c) => {
        ledger.send(actor, c)
        throw new Error("Lost response")
      })).toThrow(/Lost/)
      box.close()
      box = outbox(dir)
      ledger.send(b, command("comment", { ticket, body: "other note" }))
      expect(box.flush(a, ledger.send)).toHaveLength(1)
      expect(box.flush(a, ledger.send)).toHaveLength(0)
      expect(box.list(a)).toHaveLength(1)
      expect(view().notes.map(item => item.body)).toEqual(["local note", "other note"])
      expect(JSON.stringify(ledger.events())).not.toContain("CANARY")
    } finally {
      box.close()
      ledger.close()
      cleanup(dir)
    }
  })
})

function client(url) {
  const { origin, hash } = new URL(url)
  return (path, data = {}, headers = {}) => fetch(origin + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { authorization: "Bearer " + hash.slice(1), "content-type": "application/json",
      ...headers },
  })
}

describe("Browser and agent reads", () => {
  it("checks the same snapshot, enforces launch access and offers only Linear write routes", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    const data = snapshot([sample(4), sample(5, { archivedAt: "2026-01-01" })])
    install(db, data)
    const { url, server } = await explorer({ dir, request: () => { throw new Error("offline") } })
    const post = client(url)
    try {
      expect(context("brief", "4", 1, dir).provider).toBe("linear")
      const shadow = fields => writeFileSync(join(dir, "shadow.json"), JSON.stringify({
        ...data.meta, checked: new Date().toISOString(), flags: [], ...fields,
      }))
      for (const bad of [{ flags: ["drift"] }, { checked: "invalid" },
        { digest: "old" }, { total: 1 }, { checked: "2020-01-01" }]) {
        shadow(bad)
        expect(context("brief", "4", 1, dir).provider).toBe("linear")
      }
      shadow({})
      expect(context("brief", "4", 1, dir).result).toEqual(data.rows[0])
      expect(context("brief", "9", 1, dir).provider).toBe("linear")
      for (const action of ["create", "claim", "transition", "comment"]) {
        expect(route(action)).toEqual({ provider: "leisure",
          tool: { comment: "save_comment", claim: "claim_issue" }[action] ?? "save_issue" })
      }
      expect(() => route("__proto__")).toThrow()
      for (const headers of [{ authorization: "" }, { origin: "https://elsewhere.test" },
        { "sec-fetch-site": "cross-site" }]) {
        expect((await post("/list", {}, headers)).status).toBe(403)
      }
      expect((await post("/claim")).status).toBe(404)
      const list = await (await post("/list", { query: "notebook", lane: "Archived" })).json()
      expect(list.rows.map(r => r.id)).toEqual(["AQU-5"])
      expect(list.rows[0]).not.toHaveProperty("comments")
      expect((await post("/brief", { id: "4", digest: "old" })).status).toBe(409)
      const detail = await post("/brief", { id: "4" })
      expect(detail.headers.get("cache-control")).toBe("no-store")
      expect(await detail.json()).toMatchObject(data.rows[0])
    } finally {
      server.close()
      db.close()
      cleanup(dir)
    }
  })

  it("requires a Worker grant for account reads and drops access on revocation", async () => {
    const cloud = new DatabaseSync(":memory:")
    cloud.exec(schema)
    const data = snapshot([sample(9)])
    cloud.exec([...publishSQL(data, "empty")].join("\n"))
    const env = {
      DB: { prepare(sql) {
        const stmt = cloud.prepare(sql)
        return { first: () => stmt.get(), bind: (...args) => ({
          first: () => stmt.get(...args), all: () => ({ results: stmt.all(...args) }),
        }) }
      } },
      IDENTITY: { fetch: () => Response.json({ id: "reader" }) },
    }
    const request = async (url, options) => {
      const path = new URL(url).pathname
      if (path === "/api/v2/auth/token") return Response.json({ access_token: "eyJtest.payload.sig" })
      if (path === "/api/v2/auth/logout") return Response.json({ success: true })
      expect(url.startsWith(origin + "/v1/")).toBe(true)
      return worker.fetch(new Request(url, options), env)
    }
    const { server, url } = await explorer({ account: true, request })
    const post = client(url)
    const signIn = () => post("/login", { username: "Test", password: randomUUID() })
    try {
      expect((await post("/list")).status).toBe(401)
      expect((await signIn()).status).toBe(401)
      cloud.exec("INSERT INTO readers VALUES ('account','reader','synthetic')")
      expect((await signIn()).status).toBe(200)
      expect(await (await post("/list")).json()).toMatchObject({ total: 1, account: true })
      expect((await post("/logout")).status).toBe(200)
      expect((await post("/brief", { id: "9" })).status).toBe(401)
      const keepLogin = await post("/login", { username: "Test", password: randomUUID(), keepSignedIn: true })
      expect(keepLogin.status).toBe(200)
      expect(await keepLogin.json()).toEqual({ keepSignedIn: true })
      expect(await (await post("/list")).json()).toMatchObject({ total: 1, account: true, keepSignedIn: true })
      expect((await post("/logout")).status).toBe(200)
      expect((await signIn()).status).toBe(200)
      expect((await (await post("/list")).json()).keepSignedIn).toBeUndefined()
      cloud.exec("DELETE FROM readers")
      expect((await post("/list")).status).toBe(401)
      expect((await post("/brief", { id: "9" })).status).toBe(401)
    } finally {
      server.close()
      cloud.close()
    }
  })
})

describe("Hosted explorer", () => {
  it("gates every read on dev, pins pages to a snapshot and revokes the session", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => sample(i + 1))
    rows.push(sample(52, { archivedAt: rows[0].updatedAt, comments: [{ id: randomUUID(), body: "Distinctive" }] }))
    const { gate, env, data, close } = fixture(rows)
    const { digest } = data.meta
    const id = "AQU-52"
    const links = { [id]: [{ title: "Decision" }] }
    const login = { username: "qa", password: randomUUID() }
    let cookie = ""
    const call = (path, body = {}, headers = {}) => dashboard(new Request(site + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { Origin: site, "Content-Type": "application/json", cookie, ...headers },
    }), env, links)
    try {
      const html = await dashboard(new Request(site), env)
      expect(html.headers.get("cache-control")).toContain("no-transform")
      expect(html.headers.get("content-security-policy")).toContain("script-src 'self';")
      const deepLink = await dashboard(new Request(site + "/AQU-52"), env)
      expect(deepLink.status).toBe(200)
      expect(deepLink.headers.get("content-type")).toContain("text/html")
      expect(deepLink.headers.get("content-security-policy")).toContain("script-src 'self';")
      expect((await dashboard(new Request(site + "/aqu-52"), env)).status).toBe(200)
      expect((await dashboard(new Request(site + "/AQU-0"), env)).status).toBe(404)
      expect((await dashboard(new Request(site + "/AQU-52?extra=1"), env)).status).toBe(404)
      const settings = await dashboard(new Request(site + "/site.mjs"), env)
      expect(settings.headers.get("content-type")).toContain("javascript")
      expect(await settings.text()).toContain(site)
      expect((await dashboard(new Request(site + "/deployment.mjs"), env)).status).toBe(404)
      for (const path of ["/list", "/brief"]) expect((await call(path)).status).toBe(401)
      expect((await call("/login", login)).headers.has("set-cookie")).toBe(false)
      gate.status = 200
      const session = await call("/login", login)
      expect(session.status).toBe(200)
      expect(await session.json()).toEqual({})
      const grant = session.headers.get("set-cookie")
      expect(grant).toMatch(/^__Host-leisure=.*; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=1800$/)
      cookie = grant.split(";")[0]
      for (const headers of [{ Origin: "https://other.example.invalid" }, { Origin: "" },
        { Authorization: "Bearer device" }, { "Sec-Fetch-Site": "same-site" },
        { "Content-Type": "text/plain" }]) {
        expect((await call("/list", {}, headers)).status).toBe(403)
      }
      for (const path of ["/claim", "/v1/snapshot", "/__dev__/login", "/.wrangler/decision-links.json"]) {
        expect((await call(path)).status).toBe(404)
      }
      const before = gate.checks
      const first = await call("/list")
      expect(first.headers.get("cache-control")).toContain("no-store")
      const page = await first.json()
      expect(page.snapshot.digest).toBe(digest)
      expect(page.rows).toHaveLength(50)
      expect(page.rows[0]).not.toHaveProperty("comments")
      const next = await (await call("/list", { digest, offset: 50 })).json()
      expect(next.rows.map(row => row.id)).toEqual(["AQU-2", "AQU-1"])
      const search = { query: "notebook distinctive", lane: "Archived" }
      expect(await (await call("/list", search)).json()).toMatchObject({ total: 1, rows: [{ id }] })
      expect(await (await call("/list", { query: "aqu-5" })).json()).toMatchObject({ total: 1 })
      expect(await (await call("/brief", { id, digest })).json())
        .toMatchObject({ ...rows.at(-1), decisions: links[id] })
      expect(gate.checks - before).toBe(5)
      expect((await call("/list", { offset: 50, digest: "old" })).status).toBe(409)
      expect((await call("/brief", { id, digest: "old" })).status).toBe(409)
      gate.status = 403
      expect((await call("/brief", { id, digest })).status).toBe(401)
      gate.status = 503
      expect((await call("/list")).status).toBe(503)
      gate.status = 200
      expect((await call("/logout")).headers.get("set-cookie")).toContain("Max-Age=0")
      expect(gate.signedOut).toBe(true)
      expect((await call("/list")).status).toBe(401)
      expect((await call("/login", { ...login, keepSignedIn: "yes" })).status).toBe(400)
      const persistent = await call("/login", { ...login, keepSignedIn: true })
      expect(persistent.status).toBe(200)
      expect(await persistent.json()).toEqual({ keepSignedIn: true })
      const keepGrant = persistent.headers.get("set-cookie")
      expect(keepGrant).toMatch(/^__Host-leisure=keep\..*; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/)
      cookie = keepGrant.split(";")[0]
      const keepList = await call("/list")
      expect(keepList.status).toBe(200)
      expect(keepList.headers.get("set-cookie")).toMatch(/^__Host-leisure=keep\..*; Max-Age=2592000$/)
      expect(await keepList.json()).toMatchObject({ keepSignedIn: true, account: true })
      expect((await call("/brief", { id, digest })).status).toBe(200)
      expect((await call("/logout")).headers.get("set-cookie")).toContain("Max-Age=0")
      expect(gate.signedOut).toBe(true)
      expect((await call("/list")).status).toBe(401)
    } finally { close() }
  })
})
