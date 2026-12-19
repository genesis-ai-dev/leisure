import { DatabaseSync } from "node:sqlite"
import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import worker from "../leisure/worker.mjs"
import { createRemoteClient } from "../leisure/remote.mjs"
import { createMcpHandler } from "../leisure/mcp.mjs"
import { publishSQL, schema, sha, snapshot } from "../leisure/snapshot.mjs"
import { sample } from "./leisure-sample.mjs"

function d1Adapter(sqlite) {
  const wrap = stmt => ({
    bind: (...args) => ({
      first: async () => stmt.get(...args) ?? null,
      all: async () => ({ results: stmt.all(...args) }),
      run: async () => stmt.run(...args),
      _exec: () => ({ results: stmt.all(...args) }),
    }),
    first: async () => stmt.get() ?? null,
    all: async () => ({ results: stmt.all() }),
    run: async () => stmt.run(),
    _exec: () => ({ results: stmt.all() }),
  })
  return {
    prepare: sql => wrap(sqlite.prepare(sql)),
    batch: async stmts => stmts.map(s => s._exec()),
  }
}

function makeHarness(seedRows = []) {
  const sqlite = new DatabaseSync(":memory:")
  sqlite.exec(schema)
  const token = "leisure_" + randomBytes(32).toString("hex")
  sqlite.prepare("INSERT INTO readers VALUES('device', ?, 'bot-tester')").run(sha(token))
  if (seedRows.length) {
    const snap = snapshot(seedRows, "2026-12-18T00:00:00Z")
    sqlite.exec([...publishSQL(snap, "empty")].join("\n"))
  }
  const env = {
    DB: d1Adapter(sqlite),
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
      { ...sample(11), status: "Todo", labels: ["HITL", "Editor"], project: "Editor V1", priority: { value: 1, name: "Urgent" } },
    ]
    const { sqlite, client } = makeHarness(seed)
    try {
      // Queue skips HITL AQU-11 and selects AQU-10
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

      // Projects, tags, statuses, folders, cycles
      const { statuses } = await client.listStatuses()
      expect(statuses).toContain("Triage")
      expect(statuses).toContain("Awaiting Deployment")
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
        "list_comments", "get_next_issue", "list_issue_statuses",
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
})
