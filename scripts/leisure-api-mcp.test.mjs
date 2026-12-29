import { DatabaseSync } from "node:sqlite"
import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import worker from "../leisure/worker.mjs"
import { createRemoteClient } from "../leisure/remote.mjs"
import { createMcpHandler } from "../leisure/mcp.mjs"
import { publishSQL, schema, sha, snapshot } from "../leisure/snapshot.mjs"
import { addLocalComment, claimLocalTicket, updateLocalTicket } from "../leisure/tickets.mjs"
import { loadOrgState } from "../leisure/organize.mjs"
import { sample } from "./leisure-sample.mjs"

// In-memory SQLite answers at once, so one request would finish before the next begins.
// With `interleave`, every query first yields to the event loop, as a network round trip
// to D1 does, so concurrent requests really take turns query by query.
function d1Adapter(sqlite, interleave = false) {
  const turn = () => interleave ? new Promise(resolve => setImmediate(resolve)) : null
  // D1 reports a write as { success, meta: { changes } }, not node:sqlite's { changes }.
  const d1Result = res => ({ success: true, meta: { changes: Number(res.changes) } })
  const wrap = stmt => ({
    bind: (...args) => ({
      first: async () => { await turn(); return stmt.get(...args) ?? null },
      all: async () => { await turn(); return { results: stmt.all(...args) } },
      run: async () => { await turn(); return d1Result(stmt.run(...args)) },
      _exec: () => ({ results: stmt.all(...args) }),
    }),
    first: async () => { await turn(); return stmt.get() ?? null },
    all: async () => { await turn(); return { results: stmt.all() } },
    run: async () => { await turn(); return d1Result(stmt.run()) },
    _exec: () => ({ results: stmt.all() }),
  })
  return {
    prepare: sql => wrap(sqlite.prepare(sql)),
    batch: async stmts => stmts.map(s => s._exec()),
  }
}

function makeHarness(seedRows = [], { interleave = false } = {}) {
  const sqlite = new DatabaseSync(":memory:")
  sqlite.exec(schema)
  const token = "leisure_" + randomBytes(32).toString("hex")
  sqlite.prepare("INSERT INTO readers VALUES('device', ?, 'bot-tester')").run(sha(token))
  if (seedRows.length) {
    const snap = snapshot(seedRows, "2026-12-18T00:00:00Z")
    sqlite.exec([...publishSQL(snap, "empty")].join("\n"))
  }
  const env = {
    DB: d1Adapter(sqlite, interleave),
    FILES: { get: async () => null },
    IDENTITY: { fetch: async () => new Response(null, { status: 401 }) },
  }
  const request = (url, opts) => worker.fetch(new Request(url, opts), env)
  const client = createRemoteClient({ baseUrl: "https://leisure.test", token, request })
  return { sqlite, token, env, request, client }
}

describe("Leisure Worker remote CRUD API + MCP server", () => {
  it("supports full ticket CRUD, promotion of snapshot tickets, filtering, queue, and org endpoints", async () => {
    const seed = [
      { ...sample(10), status: "Todo", labels: ["Bug", "Editor"], project: "Prototype Debugging", priority: { value: 2, name: "High" } },
      {
        ...sample(11), status: "Todo", labels: ["HITL", "Editor"], project: "Editor V1", priority: { value: 1, name: "Urgent" },
        stateHistory: [
          { state: "Todo", startedAt: "2026-12-14T09:00:00Z", endedAt: "2026-12-14T10:00:00Z" },
          { state: "Dispatched", startedAt: "2026-12-14T10:00:00Z", endedAt: "2026-12-14T11:00:00Z" },
          { state: "Todo", startedAt: "2026-12-14T11:00:00Z" },
        ],
      },
    ]
    const { sqlite, client } = makeHarness(seed)
    try {
      // Queue skips already-attempted HITL AQU-11 and selects AQU-10
      const q0 = await client.nextQueue()
      expect(q0.next).toBe("AQU-10")
      expect(q0.eligible).toBe(1)
      expect(q0.held).toEqual([{ id: "AQU-11", reason: "HITL" }])

      // Create a new Leisure ticket (gets AQU-12)
      const created = await client.createIssue({
        title: "Switch all ticketing to Leisure",
        description: "## Summary\n\nAll tickets live in Leisure.",
        status: "Triage",
        priority: "Urgent",
        project: "Prototype Debugging",
        labels: ["Improvement", "Agent"],
      })
      expect(created.id).toBe("AQU-12")
      expect(created.status).toBe("Triage")
      expect(created.priority).toEqual({ value: 1, name: "Urgent" })
      expect(created.assignee).toBeNull()
      expect(created.gitBranchName).toBe("aqu-12-switch-all-ticketing-to-leisure")
      expect(created.tags.map(t => t.name)).toEqual(["Agent", "Improvement"])

      // Promote AQU-12 to Todo and verify it jumps ahead of AQU-10 in live queue
      const promoted = await client.updateIssue("AQU-12", { status: "Todo" })
      expect(promoted.status).toBe("Todo")
      expect((await client.nextQueue()).next).toBe("AQU-12")

      // Edit mirrored snapshot ticket AQU-10 -> promotes seamlessly, no duplicate in list
      const updatedOld = await client.updateIssue("AQU-10", {
        status: "Dispatched",
        assignee: "Ada",
        addTags: ["in-progress-note"],
      })
      expect(updatedOld.id).toBe("AQU-10")
      expect(updatedOld.status).toBe("Dispatched")
      expect(updatedOld.assignee).toBe("Ada")
      expect(updatedOld.tags.map(t => t.name)).toContain("Bug")
      expect(updatedOld.tags.map(t => t.name)).toContain("in-progress-note")

      const all = await client.listIssues({})
      expect(all.total).toBe(3)
      expect(all.issues.map(i => i.id)).toEqual(["AQU-12", "AQU-11", "AQU-10"])

      // Unassign via assignee: null
      const unassigned = await client.updateIssue("AQU-10", { assignee: null })
      expect(unassigned.assignee).toBeNull()

      // Comment defaults author to authenticated reader owner ("bot-tester")
      const commented = await client.addComment("AQU-10", "Fixed on branch `aqu-10`.")
      expect(commented.comment.author).toBe("bot-tester")
      const comments = await client.listComments("AQU-10")
      expect(comments.comments.at(-1).body).toBe("Fixed on branch `aqu-10`.")

      // Projects, tags, statuses, people, folders, cycles
      const { statuses } = await client.listStatuses()
      expect(statuses).toContain("Triage")
      expect(statuses).toContain("Dev Shaped Task")
      expect(statuses).toContain("Awaiting Deployment")
      expect(statuses.indexOf("Dev Shaped Task")).toBe(statuses.indexOf("Backlog") + 1)
      const customStatus = await client.statusAction({
        action: "create", name: "In Review", category: "in_progress", color: "indigo",
      })
      expect(customStatus.name).toBe("In Review")
      expect((await client.listStatuses()).statuses).toContain("In Review")
      await client.statusAction({ action: "delete", id: customStatus.id })

      const person = await client.personAction({
        action: "create", username: "ada", displayName: "Ada Lovelace", email: "ada@example.com",
      })
      expect(person.username).toBe("ada")
      expect((await client.listPeople()).people.map(p => p.username)).toContain("ada")
      await client.personAction({ action: "delete", id: person.id })

      const { projects } = await client.listProjects()
      expect(projects.map(p => p.name)).toEqual(["Prototype Debugging", "Editor V1"])

      const folder = await client.folderAction({ action: "create", name: "Core", color: "teal" })
      const assignedFolder = await client.updateIssue("AQU-12", { folder: "Core" })
      expect(assignedFolder.folder?.id).toBe(folder.id)

      const filtered = await client.listIssues({ project: "Prototype Debugging", status: "Todo", tags: ["Agent"] })
      expect(filtered.issues.map(i => i.id)).toEqual(["AQU-12"])

      // Delete native ticket works; deleting historical snapshot ticket fails with 403
      await expect(client.deleteIssue("AQU-10")).rejects.toThrow(/403/)
      const del = await client.deleteIssue("AQU-12")
      expect(del.deleted).toBe(true)
    } finally {
      sqlite.close()
    }
  })

  it("works cleanly on a fresh database with no Linear snapshot", async () => {
    const { sqlite, client } = makeHarness([])
    try {
      const created = await client.createIssue({ title: "First native ticket", status: "Triage" })
      expect(created.id).toBe("AQU-1")
      const fetched = await client.getIssue("AQU-1")
      expect(fetched.title).toBe("First native ticket")
      const list = await client.listIssues({ status: "Triage" })
      expect(list.total).toBe(1)
    } finally {
      sqlite.close()
    }
  })

  it("handles MCP JSON-RPC protocol and all core ticket tools", async () => {
    const { sqlite, client } = makeHarness([sample(5)])
    const handle = createMcpHandler(client)
    try {
      const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
      expect(init.result.serverInfo.name).toBe("leisure")

      const toolsRes = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
      const toolNames = toolsRes.result.tools.map(t => t.name)
      expect(toolNames).toEqual(expect.arrayContaining([
        "get_issue", "list_issues", "save_issue", "save_comment",
        "list_comments", "get_next_issue", "claim_issue", "list_issue_statuses",
        "list_issue_labels", "list_projects", "list_cycles", "list_folders",
      ]))

      // Create via save_issue
      const createRes = await handle({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "save_issue",
          arguments: {
            title: "MCP created issue",
            state: "Triage",
            project: "Prototype Debugging",
            labels: ["Bug", "Editor"],
          },
        },
      })
      expect(createRes.result.isError).toBeUndefined()
      const created = JSON.parse(createRes.result.content[0].text)
      expect(created.id).toBe("AQU-6")
      expect(created.status).toBe("Triage")

      // Update via save_issue
      const updRes = await handle({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "save_issue",
          arguments: { id: "AQU-6", state: "Todo", assignee: null },
        },
      })
      const updated = JSON.parse(updRes.result.content[0].text)
      expect(updated.status).toBe("Todo")
      expect(updated.assignee).toBeNull()

      // Comment via save_comment
      const cmtRes = await handle({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "save_comment",
          arguments: { issueId: "AQU-6", body: "Ready for pickup." },
        },
      })
      const cmt = JSON.parse(cmtRes.result.content[0].text)
      expect(cmt.comment.body).toBe("Ready for pickup.")

      // Queue via get_next_issue
      const nextRes = await handle({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "get_next_issue", arguments: {} },
      })
      const next = JSON.parse(nextRes.result.content[0].text)
      expect(next.next).toBe("AQU-5")
    } finally {
      sqlite.close()
    }
  })

  it("claims Todo work in one guarded write so two claimants never win the same ticket", async () => {
    const attemptedHitlHistory = [
      { state: "Todo", startedAt: "2026-12-14T09:00:00Z", endedAt: "2026-12-14T10:00:00Z" },
      { state: "Dispatched", startedAt: "2026-12-14T10:00:00Z", endedAt: "2026-12-14T11:00:00Z" },
      { state: "Todo", startedAt: "2026-12-14T11:00:00Z" },
    ]
    const seed = [
      { ...sample(10), assignee: "Ada", priority: { value: 2, name: "High" } },
      { ...sample(11), labels: ["HITL"], priority: { value: 1, name: "Urgent" }, stateHistory: attemptedHitlHistory },
      { ...sample(12), relations: { blockedBy: [{ id: "AQU-10" }] }, priority: { value: 1, name: "Urgent" } },
      { ...sample(13), priority: { value: 3, name: "Medium" } },
      { ...sample(14), priority: { value: 4, name: "Low" } },
      { ...sample(15), labels: ["HITL"], priority: { value: 4, name: "Low" } },
    ]
    const { sqlite, client } = makeHarness(seed, { interleave: true })
    const handle = createMcpHandler(client)
    try {
      // The head of the queue is claimed; its assignee is kept and the comment rides the same write.
      const first = await client.claimNext({ assignee: "drain-bot", comment: "Claimed by run 1." })
      expect(first.claimed).toBe(true)
      expect(first.ticket).toMatchObject({ id: "AQU-10", status: "Dispatched", assignee: "Ada", source: "leisure" })
      expect(first.ticket.gitBranchName).toBe("aqu-10-offline-notebook-10")
      expect(first.ticket.stateHistory.at(-1).state).toBe("Dispatched")
      expect(first.ticket.comments.at(-1)).toMatchObject({ body: "Claimed by run 1.", author: "bot-tester" })

      // A named ticket that is taken, previously attempted HITL, or blocked is refused and left untouched.
      await expect(client.claimNext({ id: "AQU-10" })).rejects.toThrow(/409.*Dispatched, not Todo/)
      await expect(client.claimNext({ id: "AQU-11" })).rejects.toThrow(/409.*held \(HITL\)/)
      await expect(client.claimNext({ id: "AQU-12" })).rejects.toThrow(/409.*held \(blocked\)/)
      expect((await client.getIssue("AQU-11")).status).toBe("Todo")

      // Two claimants race for the same mirrored ticket: exactly one wins.
      const race = await Promise.allSettled([
        client.claimNext({ id: "AQU-13", assignee: "agent-a" }),
        client.claimNext({ id: "AQU-13", assignee: "agent-b" }),
      ])
      const won = race.filter(r => r.status === "fulfilled")
      expect(won).toHaveLength(1)
      expect(race.find(r => r.status === "rejected").reason.message).toMatch(/409/)
      const winner = won[0].value.ticket.assignee
      const taken = await client.getIssue("AQU-13")
      expect(taken).toMatchObject({ status: "Dispatched", assignee: winner })
      expect(taken.stateHistory.filter(h => h.state === "Dispatched")).toHaveLength(1)

      // Two claimants race for the queue head: AQU-14 and unattempted HITL AQU-15 are both eligible.
      const queueRace = await Promise.all([client.claimNext(), client.claimNext()])
      expect(queueRace.filter(r => r.claimed).map(r => r.ticket.id).sort()).toEqual(["AQU-14", "AQU-15"])

      // Once AQU-15 (HITL) has been attempted and returned to Todo, it is held and not claimed again.
      await client.updateIssue("AQU-15", { status: "Todo" })
      await expect(client.claimNext({ id: "AQU-15" })).rejects.toThrow(/409.*held \(HITL\)/)

      // Nothing eligible is left: only the attempted HITL and blocked tickets remain.
      const idle = await client.claimNext()
      expect(idle).toMatchObject({ claimed: false, reason: "only_held_issues_in_todo", eligible: 0 })
      expect(idle.held.map(h => h.id).sort()).toEqual(["AQU-11", "AQU-12", "AQU-15"])

      // The same through the MCP tool.
      const res = await handle({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "claim_issue", arguments: { id: "AQU-10" } },
      })
      expect(res.result.isError).toBe(true)
      expect(res.result.content[0].text).toMatch(/not Todo/)
    } finally {
      sqlite.close()
    }
  })

  it("guards updates with expectedStatus and stores links and a comment in the same write", async () => {
    const { sqlite, client } = makeHarness(
      [{ ...sample(20), status: "Dispatched" }, { ...sample(21), status: "In Progress" }], { interleave: true })
    const pr = "https://github.com/genesis-ai-dev/aquilla/pull/2440"
    try {
      const fixed = await client.updateIssue("AQU-20", {
        status: "Fixed",
        expectedStatus: ["Todo", "Dispatched"],
        links: [{ url: pr, title: "PR #2440" }],
        comment: "PR opened.",
      })
      expect(fixed.status).toBe("Fixed")
      expect(fixed.attachments).toEqual([expect.objectContaining({ url: pr, title: "PR #2440" })])
      expect(fixed.comments.at(-1)).toMatchObject({ body: "PR opened.", author: "bot-tester" })

      // A repeated link is ignored, and a wrong expectation changes nothing.
      await expect(client.updateIssue("AQU-20", {
        status: "Deployed", expectedStatus: "Awaiting Deployment", links: [pr], comment: "Never stored.",
      })).rejects.toThrow(/409.*Fixed, not Awaiting Deployment/)
      const again = await client.updateIssue("AQU-20", { links: [pr, "https://example.com/notes"] })
      expect(again.status).toBe("Fixed")
      expect(again.attachments.map(a => a.url)).toEqual([pr, "https://example.com/notes"])
      expect(again.comments.filter(c => c.body === "Never stored.")).toHaveLength(0)

      await expect(client.updateIssue("AQU-20", { links: ["http://example.com/plain"] }))
        .rejects.toThrow(/400.*https/)
      await expect(client.updateIssue("AQU-20", { expectedStatus: 7 })).rejects.toThrow(/400/)
      // Case does not matter, and a status Leisure no longer offers can still be expected.
      expect((await client.updateIssue("AQU-20", { expectedStatus: "fixed" })).status).toBe("Fixed")
      await expect(client.updateIssue("AQU-20", { expectedStatus: "In Progress", status: "Todo" }))
        .rejects.toThrow(/409.*Fixed, not In Progress/)

      const legacy = await client.updateIssue("AQU-21", { status: "Fixed", expectedStatus: "In Progress" })
      expect(legacy.status).toBe("Fixed")

      // A link can also be set when the ticket is created.
      const created = await client.createIssue({ title: "With a link", status: "Triage", links: [{ url: pr }] })
      expect(created.attachments.map(a => a.url)).toEqual([pr])

      // Room for a full drain-todo patch in one comment; concurrent comments both survive.
      const big = await client.addComment("AQU-20", "x".repeat(20500), "drain-bot")
      expect(big.comment.body).toHaveLength(20500)
      await expect(client.addComment("AQU-20", "x".repeat(32001))).rejects.toThrow(/400.*32000/)
      await Promise.all([client.addComment("AQU-20", "first"), client.addComment("AQU-20", "second")])
      const bodies = (await client.listComments("AQU-20")).comments.map(c => c.body)
      expect(bodies).toEqual(expect.arrayContaining(["first", "second"]))
    } finally {
      sqlite.close()
    }
  })

  it("never puts the mirrored copy back over a change made while a ticket was being promoted", async () => {
    const { sqlite, env } = makeHarness([{ ...sample(30), labels: ["Bug"] }, sample(31)])
    try {
      const db = env.DB
      // A second writer that finishes its whole change just before this writer's promotion insert.
      const slowWriter = (rival, at = /INTO local_tickets/) => {
        let fired = false
        return {
          batch: db.batch,
          prepare: sql => {
            const stmt = db.prepare(sql)
            if (fired || !at.test(sql)) return stmt
            return {
              bind: (...args) => {
                const bound = stmt.bind(...args)
                return { ...bound, run: async () => {
                  fired = true
                  await rival()
                  return bound.run()
                } }
              },
            }
          },
        }
      }

      const claimer = slowWriter(async () => {
        const first = await claimLocalTicket(db, { id: "AQU-30", assignee: "agent-a" }, await loadOrgState(db))
        expect(first.claimed).toBe(true)
      })
      await expect(claimLocalTicket(claimer, { id: "AQU-30", assignee: "agent-b" }, await loadOrgState(db)))
        .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Dispatched, not Todo/) })
      const row = JSON.parse(sqlite.prepare("SELECT payload FROM local_tickets WHERE number=30").get().payload)
      expect(row).toMatchObject({ status: "Dispatched", assignee: "agent-a" })
      expect(row.stateHistory.filter(h => h.state === "Dispatched")).toHaveLength(1)
      expect(sqlite.prepare("SELECT tag FROM ticket_tags WHERE uuid=?").all(row.uuid).map(r => r.tag)).toEqual(["Bug"])

      // An ordinary update that loses the same race is applied on top of the other change, not instead of it.
      const editor = slowWriter(async () => {
        await updateLocalTicket(db, { id: "AQU-31", status: "Fixed", comment: "Fix pushed." })
      })
      const merged = await updateLocalTicket(editor, { id: "AQU-31", title: "Renamed while promoting" })
      expect(merged).toMatchObject({ status: "Fixed", title: "Renamed while promoting" })
      expect(merged.comments.map(c => c.body)).toContain("Fix pushed.")

      // Three writers inside one millisecond: the write in the middle must still be seen
      // by the writer that read before it, even though the clock did not move.
      const stamp = () => Date.parse(sqlite.prepare("SELECT updated_at FROM local_tickets WHERE number=31").get().updated_at)
      const before = stamp()
      const at = before - 60_000 // a clock that has not moved past the ticket's last write
      await addLocalComment(db, { id: "AQU-31", body: "one" }, at)
      const late = slowWriter(() => addLocalComment(db, { id: "AQU-31", body: "two" }, at), /UPDATE local_tickets/)
      const last = await addLocalComment(late, { id: "AQU-31", body: "three" }, at)
      expect(last.ticket.comments.map(c => c.body).slice(-3)).toEqual(["one", "two", "three"])
      expect(stamp() - before).toBe(3) // each of the three writes moved the version on
    } finally {
      sqlite.close()
    }
  })

  it("serves Remote Streamable HTTP MCP over POST /mcp with Bearer auth", async () => {
    const { sqlite, token, request } = makeHarness([
      { ...sample(40), status: "Todo", priority: { value: 2, name: "High" } },
    ])
    const postMcp = (body, authHeader = `Bearer ${token}`) => request("https://leisure.test/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authHeader ? { Authorization: authHeader } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })

    try {
      // CORS preflight & method handling
      const opt = await request("https://leisure.test/mcp", { method: "OPTIONS" })
      expect(opt.status).toBe(204)
      expect(opt.headers.get("access-control-allow-origin")).toBe("*")
      const getRes = await request("https://leisure.test/mcp", { method: "GET" })
      expect(getRes.status).toBe(405)
      const delRes = await request("https://leisure.test/mcp", { method: "DELETE" })
      expect(delRes.status).toBe(204)

      // Unauthenticated POST is rejected with 401
      const unauth = await postMcp({ jsonrpc: "2.0", id: 1, method: "ping" }, "")
      expect(unauth.status).toBe(401)
      expect(unauth.headers.get("www-authenticate")).toBe("Bearer")

      // Initialize negotiates Streamable HTTP protocol version
      const init = await postMcp({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
      })
      expect(init.status).toBe(200)
      const initBody = await init.json()
      expect(initBody.result.protocolVersion).toBe("2025-06-18")
      expect(initBody.result.serverInfo.name).toBe("leisure")

      // Notifications return 202 empty body
      const notif = await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" })
      expect(notif.status).toBe(202)
      expect(await notif.text()).toBe("")

      // tools/list returns full toolset
      const listRes = await (await postMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()
      expect(listRes.result.tools.map(t => t.name)).toContain("save_issue")
      expect(listRes.result.tools.map(t => t.name)).toContain("claim_issue")

      // tools/call creates ticket, comments (defaulting author to authenticated reader), and claims Todo
      const createdRes = await (await postMcp({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "save_issue", arguments: { title: "Remote MCP ticket", status: "Triage" } },
      })).json()
      const created = JSON.parse(createdRes.result.content[0].text)
      expect(created.id).toBe("AQU-41")
      expect(created.status).toBe("Triage")

      const commentRes = await (await postMcp({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "save_comment", arguments: { issueId: "AQU-41", body: "Added via remote MCP" } },
      })).json()
      const commented = JSON.parse(commentRes.result.content[0].text)
      expect(commented.comment.author).toBe("bot-tester")

      const claimRes = await (await postMcp({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "claim_issue", arguments: { assignee: "Ada" } },
      })).json()
      const claimed = JSON.parse(claimRes.result.content[0].text)
      expect(claimed.claimed).toBe(true)
      expect(claimed.ticket.id).toBe("AQU-40")

      // Batch request mixes notification and RPC calls
      const batch = await postMcp([
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 6, method: "ping" },
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_issue", arguments: { id: "AQU-41" } } },
      ])
      expect(batch.status).toBe(200)
      const batchBody = await batch.json()
      expect(batchBody).toHaveLength(2)
      expect(batchBody[0]).toEqual({ jsonrpc: "2.0", id: 6, result: {} })
      expect(JSON.parse(batchBody[1].result.content[0].text).title).toBe("Remote MCP ticket")

      // Invalid JSON returns 400 parse error
      const badJson = await postMcp("{not-json")
      expect(badJson.status).toBe(400)
      expect((await badJson.json()).error.code).toBe(-32700)
    } finally {
      sqlite.close()
    }
  })

  it("supports hideDone filtering and Cancelled spelling over REST API and MCP", async () => {
    const seed = [
      sample(50, { status: "Todo" }),
      sample(51, { status: "In Progress" }),
      sample(52, { status: "Done" }),
      sample(53, { status: "Deployed" }),
      sample(54, { status: "Canceled" }),
      sample(55, { status: "Duplicate" }),
    ]
    const { sqlite, client } = makeHarness(seed)
    const handle = createMcpHandler(client)
    try {
      const { statuses } = await client.listStatuses()
      expect(statuses).toContain("Cancelled")
      expect(statuses).not.toContain("Canceled")

      const created = await client.createIssue({ title: "Cancelled via legacy spelling", status: "Canceled" })
      expect(created.status).toBe("Cancelled")

      const all = await client.listIssues({})
      expect(all.total).toBe(7)
      expect(all.issues.find(i => i.id === "AQU-54")?.status).toBe("Cancelled")

      const openRest = await client.listIssues({ hideDone: true })
      expect(openRest.issues.map(i => i.id)).toEqual(["AQU-51", "AQU-50"])

      const mcpRes = await handle({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: "list_issues", arguments: { hideDone: true } },
      })
      const mcpList = JSON.parse(mcpRes.result.content[0].text)
      expect(mcpList.issues.map(i => i.id)).toEqual(["AQU-51", "AQU-50"])
    } finally {
      sqlite.close()
    }
  })
})
