import { randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import worker from "../leisure/worker.mjs"
import { dashboard } from "../leisure/dash.mjs"
import { createRemoteClient } from "../leisure/remote.mjs"
import { createMcpHandler } from "../leisure/mcp.mjs"
import { analyzeTickets, ensureClustersFresh, listClusters, recomputeClusters } from "../leisure/clusters.mjs"
import { install, openLedger } from "../leisure/local.mjs"
import {
  addTicketTag, createFolder, loadOrgState, removeTicketTag, setTicketFolder, updateFolder,
} from "../leisure/organize.mjs"
import { publishSQL, schema, sha, snapshot } from "../leisure/snapshot.mjs"
import {
  addLocalComment, createLocalTicket, deleteLocalTicket, updateLocalTicket,
} from "../leisure/tickets.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

const temp = () => mkdtempSync(join(tmpdir(), "leisure-clusters-"))
const cleanup = dir => rmSync(dir, { recursive: true, force: true })
const cli = fileURLToPath(new URL("../leisure/aq.mjs", import.meta.url))

function d1Adapter(sqlite) {
  const d1Result = res => ({ success: true, meta: { changes: Number(res.changes) } })
  const wrap = stmt => ({
    bind: (...args) => ({
      first: async () => stmt.get(...args) ?? null,
      all: async () => ({ results: stmt.all(...args) }),
      run: async () => d1Result(stmt.run(...args)),
      _exec: () => ({ results: stmt.all(...args) }),
    }),
    first: async () => stmt.get() ?? null,
    all: async () => ({ results: stmt.all() }),
    run: async () => d1Result(stmt.run()),
    _exec: () => ({ results: stmt.all() }),
  })
  return {
    prepare: sql => wrap(sqlite.prepare(sql)),
    batch: async stmts => stmts.map(s => s._exec()),
  }
}

function makeWorkerHarness(seedRows = []) {
  const sqlite = new DatabaseSync(":memory:")
  sqlite.exec(schema)
  const token = "leisure_" + randomBytes(32).toString("hex")
  sqlite.prepare("INSERT INTO readers VALUES('device', ?, 'cluster-tester')").run(sha(token))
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
  return { sqlite, env, client }
}

const THEME_FOLDERS = {
  "AQU-1": "Identity",
  "AQU-2": "Identity",
  "AQU-3": "Identity",
  "AQU-4": "Editor",
  "AQU-5": "Editor",
  "AQU-6": "Billing",
  "AQU-7": "Billing",
  "AQU-8": "Operations",
  "AQU-9": "Identity",
}

async function seedThemeFolders(db, tickets) {
  const byName = new Map()
  for (const name of new Set(Object.values(THEME_FOLDERS))) {
    byName.set(name, await createFolder(db, { name }))
  }
  for (const t of tickets) {
    const folderName = THEME_FOLDERS[t.id]
    if (folderName) await setTicketFolder(db, t.uuid, byName.get(folderName).id)
  }
  return byName
}

function themedSampleSet({ withFolderField = false } = {}) {
  const folderFor = id => (withFolderField ? { folder: THEME_FOLDERS[id] } : {})
  return [
    sample(1, {
      title: "OAuth login token refresh expires prematurely",
      description: "JWT session cookies drop before the 30 minute OAuth refresh window.",
      ...folderFor("AQU-1"),
      labels: ["Auth", "Security"],
      status: "Todo",
    }),
    sample(2, {
      title: "Fix OAuth session refresh race on login",
      description: "Concurrent JWT token refresh calls revoke the active login session cookie.",
      ...folderFor("AQU-2"),
      labels: ["Auth", "Security"],
      status: "Dispatched",
    }),
    sample(3, {
      title: "Support SSO OAuth login token revocation",
      description: "Ensure OAuth logout immediately invalidates JWT session cookies across tabs.",
      ...folderFor("AQU-3"),
      labels: ["Auth"],
      status: "Todo",
    }),
    sample(4, {
      title: "WebGL canvas viewport zoom flickers on retina displays",
      description: "Canvas shader rendering glitches when zooming the WebGL viewport rapidly.",
      ...folderFor("AQU-4"),
      labels: ["Canvas", "Graphics"],
      status: "Todo",
    }),
    sample(5, {
      title: "Optimize WebGL canvas pan and viewport zoom",
      description: "Reduce frame drops during WebGL canvas rendering and smooth viewport zoom.",
      ...folderFor("AQU-5"),
      labels: ["Canvas", "Graphics"],
      status: "Backlog",
    }),
    sample(6, {
      title: "Stripe webhook invoice retry fails for annual billing",
      description: "Billing invoices fail to reconcile when Stripe webhook retries arrive out of order.",
      ...folderFor("AQU-6"),
      labels: ["Payments"],
      status: "Todo",
    }),
    sample(7, {
      title: "Add PDF receipt export for Stripe billing invoices",
      description: "Customers need downloadable Stripe billing invoices for annual subscriptions.",
      ...folderFor("AQU-7"),
      labels: ["Payments"],
      status: "Todo",
    }),
    sample(8, {
      title: "Completely unrelated office plant watering reminder",
      description: "Water the lobby fern every Tuesday morning.",
      ...folderFor("AQU-8"),
      labels: ["Facilities"],
      status: "Backlog",
    }),
    sample(9, {
      title: "Legacy OAuth token cookie migration",
      description: "Migrate deprecated OAuth session cookies to new JWT signing keys.",
      ...folderFor("AQU-9"),
      labels: ["Auth"],
      status: "Done",
      archivedAt: "2026-12-10T00:00:00Z",
    }),
  ]
}

describe("Automatic ticket cluster analysis", () => {
  it("groups tickets into coherent domain clusters, excludes archived by default, and respects relations", () => {
    const tickets = themedSampleSet({ withFolderField: true })
    const active = analyzeTickets(tickets, { includeArchived: false })

    // 8 active tickets -> 3 clusters (Auth: 3, Canvas: 2, Billing: 2) + 1 unclustered outlier
    expect(active.meta).toMatchObject({
      includeArchived: false,
      ticketCount: 8,
      clusterCount: 3,
      clusteredCount: 7,
      unclusteredCount: 1,
    })

    const authCluster = active.clusters.find(c => c.ticketIds.includes("AQU-1"))
    const canvasCluster = active.clusters.find(c => c.ticketIds.includes("AQU-4"))
    const billingCluster = active.clusters.find(c => c.ticketIds.includes("AQU-6"))

    expect(authCluster).toBeDefined()
    expect(authCluster.ticketIds.sort()).toEqual(["AQU-1", "AQU-2", "AQU-3"])
    expect(authCluster.topFolder).toBe("Identity")
    expect(authCluster.cohesion).toBeGreaterThan(0.25)
    expect(authCluster.keywords.length).toBeGreaterThan(0)

    expect(canvasCluster).toBeDefined()
    expect(canvasCluster.ticketIds.sort()).toEqual(["AQU-4", "AQU-5"])
    expect(canvasCluster.topFolder).toBe("Editor")

    expect(billingCluster).toBeDefined()
    expect(billingCluster.ticketIds.sort()).toEqual(["AQU-6", "AQU-7"])

    // Outlier AQU-8 is unclustered and archived AQU-9 is excluded
    expect(active.assignments.has(tickets[7].uuid)).toBe(false)
    expect(active.assignments.has(tickets[8].uuid)).toBe(false)

    // Similar neighbors are populated for clustered tickets
    const t1Info = active.assignments.get(tickets[0].uuid)
    expect(t1Info.clusterId).toBe(authCluster.id)
    expect(t1Info.neighbors.map(n => n.id).sort()).toEqual(["AQU-2", "AQU-3"])

    // Including archived pulls AQU-9 into the Auth cluster
    const withArchived = analyzeTickets(tickets, { includeArchived: true })
    expect(withArchived.meta.ticketCount).toBe(9)
    const authWithArch = withArchived.clusters.find(c => c.ticketIds.includes("AQU-1"))
    expect(authWithArch.ticketIds.sort()).toEqual(["AQU-1", "AQU-2", "AQU-3", "AQU-9"])
  })

  it("automatically updates clusters on ticket create, update, comment, archive, tag change, and delete", async () => {
    const dir = temp()
    const db = openLedger(dir, true)
    try {
      const seed = themedSampleSet()
      install(db, snapshot(seed, "2026-12-18T00:00:00Z"))
      const folders = await seedThemeFolders(db, seed)
      await ensureClustersFresh(db)

      const initial = await listClusters(db)
      expect(initial.clusters).toHaveLength(3)
      expect(initial.meta.clusteredCount).toBe(7)

      // 1. Creating a new WebGL canvas ticket automatically joins the Canvas cluster
      const created = await createLocalTicket(db, {
        title: "Add keyboard shortcuts for WebGL canvas viewport zoom",
        description: "Support Cmd+/- zoom controls in the WebGL canvas shader viewport.",
        folderId: folders.get("Editor").id,
        tags: ["Canvas", "Graphics"],
      })
      let org = await loadOrgState(db)
      const canvasClusterId = org.ticketCluster.get(seed[3].uuid)?.clusterId
      expect(canvasClusterId).toBeTruthy()
      expect(org.ticketCluster.get(created.uuid)?.clusterId).toBe(canvasClusterId)

      // 2. Updating the created ticket to be about Stripe billing moves it automatically to Billing!
      await updateLocalTicket(db, {
        id: created.id,
        title: "Handle Stripe billing invoice webhook timeout",
        description: "Retry failed Stripe billing invoice webhook deliveries gracefully.",
        folderId: folders.get("Billing").id,
        tags: ["Payments"],
      })
      org = await loadOrgState(db)
      const billingClusterId = org.ticketCluster.get(seed[5].uuid)?.clusterId
      expect(org.ticketCluster.get(created.uuid)?.clusterId).toBe(billingClusterId)

      // 3. Adding a comment refreshes cluster state automatically without breaking membership
      const beforeUpdate = (await listClusters(db)).meta.updatedAt
      await addLocalComment(db, {
        id: created.id,
        body: "Confirmed Stripe invoice webhook retry payload matches billing schema.",
      }, Date.now() + 5000)
      const afterComment = await listClusters(db)
      expect(afterComment.meta.updatedAt).not.toBe(beforeUpdate)

      // 4. Archiving the ticket removes it from active clusters automatically
      await updateLocalTicket(db, { id: created.id, archived: true }, Date.now() + 10000)
      org = await loadOrgState(db)
      expect(org.ticketCluster.has(created.uuid)).toBe(false)

      // 5. Recomputing with includeArchived: true brings archived tickets back, and persists the preference
      const withArch = await recomputeClusters(db, { includeArchived: true })
      expect(withArch.meta.includeArchived).toBe(true)
      org = await loadOrgState(db)
      expect(org.ticketCluster.has(created.uuid)).toBe(true)

      // Restore active-only scope and verify deleting the ticket cleans up cleanly
      await recomputeClusters(db, { includeArchived: false })
      await deleteLocalTicket(db, created.id)
      org = await loadOrgState(db)
      expect(org.ticketCluster.has(created.uuid)).toBe(false)

      // 6. Tagging two standalone tickets with shared domain tags & content triggers auto-clustering
      const standaloneA = await createLocalTicket(db, {
        title: "Telemetry pipeline exporter buffering",
        description: "Batch spans in telemetry exporter.",
      })
      const standaloneB = await createLocalTicket(db, {
        title: "Telemetry pipeline exporter retries",
        description: "Retry dropped spans in telemetry exporter.",
      })
      await addTicketTag(db, standaloneA.id, "Observability")
      await addTicketTag(db, standaloneB.id, "Observability")
      org = await loadOrgState(db)
      expect(org.ticketCluster.get(standaloneA.uuid)?.clusterId)
        .toBe(org.ticketCluster.get(standaloneB.uuid)?.clusterId)
      expect(org.ticketCluster.get(standaloneA.uuid)?.clusterId).toBeTruthy()
      await removeTicketTag(db, standaloneA.id, "Observability")
      expect((await listClusters(db)).meta.updatedAt).toBeTruthy()

      // 7. Renaming a folder automatically refreshes cluster topFolder metadata
      await updateFolder(db, { id: folders.get("Identity").id, name: "Auth Platform" })
      const renamedClusters = await listClusters(db)
      expect(renamedClusters.clusters.find(c => c.topFolder === "Auth Platform")).toBeDefined()
    } finally {
      db.close()
      cleanup(dir)
    }
  })

  it("exposes clusters through Worker REST API, Remote Client, and MCP server", async () => {
    const seed = themedSampleSet()
    const { sqlite, env, client } = makeWorkerHarness(seed)
    const handle = createMcpHandler(client)
    try {
      await seedThemeFolders(env.DB, seed)
      // REST API automatically computes clusters on first read
      const res = await client.listClusters()
      expect(res.clusters).toHaveLength(3)
      expect(res.meta.clusteredCount).toBe(7)
      expect(res.unclustered).toBe(1)

      const authCluster = res.clusters.find(c => c.topFolder === "Identity")
      expect(authCluster).toBeDefined()

      // Detail endpoint returns member tickets with similarity scores
      const detail = await client.getCluster(authCluster.id)
      expect(detail.cluster.id).toBe(authCluster.id)
      expect(detail.tickets.map(t => t.id).sort()).toEqual(["AQU-1", "AQU-2", "AQU-3"])
      expect(detail.tickets[0].folder?.name).toBe("Identity")
      expect(detail.tickets[0].clusterScore).toBeGreaterThan(0)
      expect(detail.tickets[0].similarTickets.length).toBeGreaterThan(0)

      // Issue listing filters by cluster ID, cluster name, and "none"
      const inAuth = await client.listIssues({ cluster: authCluster.id })
      expect(inAuth.total).toBe(3)
      const unclustered = await client.listIssues({ cluster: "none" })
      expect(unclustered.issues.map(i => i.id)).toEqual(["AQU-8"])

      // Single issue includes cluster & similarTickets
      const issue1 = await client.getIssue("AQU-1")
      expect(issue1.cluster?.id).toBe(authCluster.id)
      expect(issue1.cluster?.similarTickets.length).toBe(2)

      // Creating a new issue via API immediately updates clusters
      const created = await client.createIssue({
        title: "OAuth token expiry audit logging",
        description: "Log JWT session refresh failures for OAuth login flows.",
        folder: "Identity",
        labels: ["Auth"],
      })
      expect(created.cluster?.id).toBe(authCluster.id)
      expect((await client.getCluster(authCluster.id)).tickets).toHaveLength(4)

      // MCP server exposes list_clusters, get_cluster, recompute_clusters, and list_issues(cluster)
      const tools = (await handle({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })).result.tools
      expect(tools.map(t => t.name)).toEqual(
        expect.arrayContaining(["list_clusters", "get_cluster", "recompute_clusters"]),
      )

      const mcpList = JSON.parse((await handle({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "list_clusters", arguments: {} },
      })).result.content[0].text)
      expect(mcpList.clusters).toHaveLength(3)

      const mcpDetail = JSON.parse((await handle({
        jsonrpc: "2.0", id: 3, method: "tools/call",
        params: { name: "get_cluster", arguments: { id: authCluster.name } },
      })).result.content[0].text)
      expect(mcpDetail.tickets).toHaveLength(4)

      const mcpRecompute = JSON.parse((await handle({
        jsonrpc: "2.0", id: 4, method: "tools/call",
        params: { name: "recompute_clusters", arguments: { includeArchived: true } },
      })).result.content[0].text)
      expect(mcpRecompute.meta.includeArchived).toBe(true)
      expect(mcpRecompute.meta.ticketCount).toBe(10)
    } finally {
      sqlite.close()
    }
  })

  it("serves clusters and supports recompute & filtering in the hosted dashboard Worker", async () => {
    const seed = themedSampleSet()
    const hosted = fixture(seed)
    hosted.gate.status = 200
    await seedThemeFolders(hosted.env.DB, seed)
    let cookie = ""
    const post = async (path, body = {}) => {
      const res = await dashboard(new Request(site + path, {
        method: "POST",
        headers: {
          Origin: site,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      }), hosted.env)
      const setCookie = res.headers.get("Set-Cookie")
      if (setCookie) cookie = setCookie.split(";")[0]
      return res
    }
    try {
      expect((await post("/login", { username: "qa", password: "synthetic" })).status).toBe(200)
      const listed = await (await post("/list", {})).json()
      expect(listed.clusters).toHaveLength(3)
      expect(listed.clusterMeta.clusteredCount).toBe(7)
      expect(listed.unassigned.cluster).toBe(1)

      const canvasCluster = listed.clusters.find(c => c.topFolder === "Editor")
      const filtered = await (await post("/list", { clusterId: canvasCluster.id })).json()
      expect(filtered.total).toBe(2)
      expect(filtered.rows.map(r => r.id).sort()).toEqual(["AQU-4", "AQU-5"])
      expect(filtered.rows[0].clusterId).toBe(canvasCluster.id)

      const brief = await (await post("/brief", { id: "AQU-4", digest: listed.snapshot.digest })).json()
      expect(brief.cluster?.id).toBe(canvasCluster.id)
      expect(brief.cluster?.similarTickets.map(s => s.id)).toEqual(["AQU-5"])

      // Recompute with includeArchived via /clusters endpoint
      const recomputed = await (await post("/clusters", { action: "recompute", includeArchived: true })).json()
      expect(recomputed.meta.includeArchived).toBe(true)
      expect(recomputed.meta.ticketCount).toBe(9)
    } finally {
      hosted.close()
    }
  })

  it("supports cluster listing, inspection, filtering, and recompute via the aq CLI", async () => {
    const dir = temp()
    try {
      const db = openLedger(dir, true)
      const seed = themedSampleSet()
      install(db, snapshot(seed, "2026-12-18T00:00:00Z"))
      await seedThemeFolders(db, seed)
      db.close()

      const runCli = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], {
        env: { ...process.env, LEISURE_HOME: dir, LEISURE_LOCAL: "1", NODE_NO_WARNINGS: "1" },
        encoding: "utf8",
      }))

      const listed = runCli("clusters", "--json")
      expect(listed.result.clusters).toHaveLength(3)
      expect(listed.result.unclustered).toBe(1)

      const authCluster = listed.result.clusters.find(c => c.topFolder === "Identity")
      const shown = runCli("cluster", "show", authCluster.id, "--json")
      expect(shown.result.tickets.map(t => t.id).sort()).toEqual(["AQU-1", "AQU-2", "AQU-3"])

      const filtered = runCli("list", "--cluster", authCluster.id, "--json")
      expect(filtered.result.map(t => t.id).sort()).toEqual(["AQU-1", "AQU-2", "AQU-3"])

      const recomputed = runCli("cluster", "recompute", "--include-archived", "--json")
      expect(recomputed.result.meta.includeArchived).toBe(true)
      expect(recomputed.result.meta.ticketCount).toBe(9)
    } finally {
      cleanup(dir)
    }
  })

  it("defers cluster sync via waitUntil on hosted dashboard writes and skips it for status/priority/assignee changes", async () => {
    const hosted = fixture(themedSampleSet())
    hosted.gate.status = 200
    let cookie = ""
    const backgroundTasks = []
    const ctx = { waitUntil: p => backgroundTasks.push(p) }
    const post = async (path, body = {}) => {
      const res = await dashboard(new Request(site + path, {
        method: "POST",
        headers: {
          Origin: site,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      }), hosted.env, {}, ctx)
      const setCookie = res.headers.get("Set-Cookie")
      if (setCookie) cookie = setCookie.split(";")[0]
      return res
    }
    try {
      expect((await post("/login", { username: "qa", password: "synthetic" })).status).toBe(200)
      const initial = await (await post("/list", {})).json()
      expect(initial.clusters).toHaveLength(3)
      expect(initial.currentUser).toBeTruthy()
      const initialUpdatedAt = initial.clusterMeta.updatedAt

      // Status, priority, and assignee updates should not schedule cluster recomputation at all
      expect((await post("/ticket", { action: "update", id: "AQU-1", status: "Done" })).status).toBe(200)
      expect((await post("/ticket", { action: "update", id: "AQU-1", priority: 1 })).status).toBe(200)
      expect((await post("/ticket", { action: "update", id: "AQU-1", assignee: "Tim" })).status).toBe(200)
      expect(backgroundTasks).toHaveLength(0)

      // Follow-up /list with includeFirstTicket: false skips firstTicket and does not synchronously recompute clusters
      const afterStatus = await (await post("/list", { includeFirstTicket: false })).json()
      expect(afterStatus.firstTicket).toBeUndefined()
      expect(afterStatus.clusterMeta.updatedAt).toBe(initialUpdatedAt)

      // Archiving and commenting schedule cluster sync in ctx.waitUntil without blocking the response
      expect((await post("/ticket", { action: "update", id: "AQU-4", archived: true })).status).toBe(200)
      expect(backgroundTasks).toHaveLength(1)
      expect((await post("/ticket", { action: "comment", id: "AQU-1", body: "Fast comment" })).status).toBe(200)
      expect(backgroundTasks).toHaveLength(2)

      // Wait for background cluster sync to finish and verify AQU-4 was removed from active clusters
      await Promise.all(backgroundTasks)
      const afterBg = await (await post("/list", { includeFirstTicket: false })).json()
      expect(afterBg.clusterMeta.clusteredCount).toBe(5)
    } finally {
      hosted.close()
    }
  })

  it("migrates legacy clusters.top_project column to top_folder cleanly", async () => {
    const db = new DatabaseSync(":memory:")
    db.exec(schema.replace("top_folder TEXT NOT NULL DEFAULT ''", "top_project TEXT NOT NULL DEFAULT ''"))
    try {
      const seed = themedSampleSet()
      const snap = snapshot(seed, "2026-12-18T00:00:00Z")
      db.exec([...publishSQL(snap, "empty")].join("\n"))
      // Seed a legacy cluster row before migration to verify read fallback works on unmigrated DBs.
      db.prepare(`INSERT INTO clusters
        (id, name, summary, color, keywords, top_tags, top_project, size, cohesion, created_at, updated_at)
        VALUES ('legacy-1', 'Legacy', 'Summary', 'teal', '[]', '[]', 'OldProj', 2, 0.5, '2026-12-18T00:00:00Z', '2026-12-18T00:00:00Z')`).run()

      const before = await loadOrgState(db)
      expect(before.clusters[0].topFolder).toBe("OldProj")

      await seedThemeFolders(db, seed)
      await ensureClustersFresh(db)
      const cols = new Set(db.prepare("PRAGMA table_info(clusters)").all().map(c => c.name))
      expect(cols.has("top_folder")).toBe(true)
      expect(cols.has("top_project")).toBe(false)

      const listed = await listClusters(db)
      expect(listed.clusters.find(c => c.topFolder === "Identity")).toBeDefined()
    } finally {
      db.close()
    }
  })
})
