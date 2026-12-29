import { origin } from "./deployment.mjs"
import { workspace } from "./web/site.mjs"
import { DatabaseSync } from "node:sqlite"
import { existsSync, lstatSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { encode, numberOf, schema, snapshot, summary } from "./snapshot.mjs"
import { pickupHold } from "./tickets.mjs"

export const home = process.env.LEISURE_HOME || join(homedir(), ".local/share/leisure-example")
export { origin }

export function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (!st.isDirectory() || (process.getuid && (
    st.uid !== process.getuid() || (st.mode & 0o077)))) {
    throw new Error("Leisure requires an owner-only directory (0700)")
  }
}

export function openLedger(dir = home, write = false) {
  const path = join(dir, "ledger.sqlite")
  if (!write && !existsSync(path)) throw new Error("Run aq sync first")
  privateDir(dir)
  if (existsSync(path) && !lstatSync(path).isFile()) {
    throw new Error("Invalid ledger path")
  }
  const db = new DatabaseSync(path, { readOnly: !write })
  return prepare(db, write)
}

export function memoryReplica() {
  return prepare(new DatabaseSync(":memory:"), true)
}

function prepare(db, write) {
  db.exec("PRAGMA busy_timeout=10000; PRAGMA temp_store=MEMORY;")
  if (write) {
    db.exec(schema + `
    CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
      identifier, title, description, comments, tags, tokenize='unicode61'
    );
  `)
    const cols = new Set(db.prepare("PRAGMA table_info(clusters)").all().map(c => c.name))
    if (cols.has("top_project") && !cols.has("top_folder")) {
      db.exec("ALTER TABLE clusters RENAME COLUMN top_project TO top_folder")
    }
  }
  return db
}

export function meta(db) {
  return db.prepare("SELECT digest,captured,total FROM current_snapshot").get()
}

export function install(db, data, previous) {
  const verified = snapshot(data.rows, data.meta.captured)
  if (data.rows.length !== data.meta.total || verified.meta.digest !== data.meta.digest
    || verified.meta.total !== data.meta.total) {
    throw new Error("Incomplete or corrupt snapshot")
  }
  db.exec("BEGIN IMMEDIATE")
  try {
    const current = meta(db)
    if (current?.digest !== previous && current?.digest !== data.meta.digest) {
      throw new Error("Local ledger changed during sync. Retry.")
    }
    if (current && Date.parse(current.captured) > Date.parse(data.meta.captured)) {
      throw new Error("Refusing an older snapshot")
    }
    db.exec("DELETE FROM tickets; DELETE FROM search;")
    const put = db.prepare("INSERT INTO tickets VALUES(?,?,?,?,?,?)")
    const index = db.prepare("INSERT INTO search(rowid,identifier,title,description,comments,tags) VALUES(?,?,?,?,?,?)")
    for (const i of verified.rows) {
      const n = numberOf(i)
      put.run(data.meta.digest, n, i.uuid, i.status, i.archivedAt ? 1 : 0, encode(i))
      const text = [i.description, ...i.documents.map(d => d.content)].join("\n")
      index.run(n, i.id, i.title, text,
        i.comments.map(c => c.body).join("\n"), [...i.labels, i.assignee].join(" "))
    }
    db.prepare("INSERT OR REPLACE INTO current_snapshot VALUES(1,?,?,?)")
      .run(data.meta.digest, data.meta.captured, data.meta.total)
    db.exec("COMMIT")
  } catch (err) {
    db.exec("ROLLBACK")
    throw err
  }
}

export function ticket(db, id) {
  // Resolve links offline. The slug can change when someone renames a ticket.
  const link = /^https:\/\/linear\.app\/([^/]+)\/issue\/(AQU-\d+)(?:[/?#]|$)/i.exec(id)
  const ref = link?.[1]?.toLowerCase() === workspace.toLowerCase() ? link[2] : id
  const number = /^(?:AQU-)?([1-9]\d{0,9})$/i.exec(ref)?.[1]
  // Both indexes start with snapshot. Omitting it scans the entire replica
  // once for each row in the explorer.
  const lookup = "SELECT payload FROM tickets WHERE snapshot=" +
    "(SELECT digest FROM current_snapshot WHERE singleton=1) AND "
  const row = number
    ? db.prepare(lookup + "number=?").get(Number(number))
    : db.prepare(lookup + "uuid=?").get(id.toLowerCase())
  if (!row) throw new Error("No such ticket in the offline ledger")
  return JSON.parse(row.payload)
}

export function matches(db, query, limit = -1) {
  const tokens = query.match(/[\p{L}\p{N}]+/gu)
  if (!tokens?.length || tokens.length > 40) throw new Error("Use 1 to 40 search terms")
  return db.prepare(`SELECT t.number,t.uuid,t.status,t.archived,
      json_extract(t.payload,'$.assignee') AS assignee,
      json_extract(t.payload,'$.labels') AS labels,
      COALESCE(json_extract(t.payload,'$.priority.value'),json_extract(t.payload,'$.priority'),0) AS priority,
      json_extract(t.payload,'$.createdAt') AS createdAt,
      json_extract(t.payload,'$.updatedAt') AS updatedAt
    FROM search JOIN tickets t
    ON t.number=search.rowid WHERE search MATCH ?
      AND t.snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)
    ORDER BY (search.identifier = ? COLLATE NOCASE) DESC,
      bm25(search,10,5,2,1,1), t.number DESC LIMIT ?`)
    .all(tokens.map(t => '"' + t + '"*').join(" AND "), query.trim(), limit)
}

export function indexRows(db) {
  return db.prepare(`SELECT number,uuid,status,archived,
      json_extract(payload,'$.assignee') AS assignee,
      json_extract(payload,'$.labels') AS labels,
      COALESCE(json_extract(payload,'$.priority.value'),json_extract(payload,'$.priority'),0) AS priority,
      json_extract(payload,'$.createdAt') AS createdAt,
      json_extract(payload,'$.updatedAt') AS updatedAt
    FROM tickets
    WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)
    ORDER BY number DESC`).all()
}

export function search(db, query, limit = 20) {
  return matches(db, query, limit).map(row => ticket(db, String(row.number)))
}

export function board(db, state, limit = 20) {
  return db.prepare(`SELECT payload FROM tickets WHERE status=? AND archived=0
    ORDER BY number DESC LIMIT ?`).all(state, limit).map(r => JSON.parse(r.payload))
}

// Informational only. Never move or assign work from this mirror.
export function pickup(db) {
  const todo = board(db, "Todo", -1)
  const held = [], candidates = []
  for (const i of todo) {
    const reason = pickupHold(i)
    if (reason) held.push({ id: i.id, reason })
    else candidates.push(i)
  }
  const rank = i => Number(i.priority?.value ?? i.priority) || 99
  candidates.sort((a,b) => rank(a) - rank(b) || numberOf(a) - numberOf(b))
  return { next: candidates[0]?.id ?? null, eligible: candidates.length, held }
}

export function audit(db) {
  db.exec("BEGIN")
  try {
    const info = meta(db)
    if (!info) throw new Error("No snapshot installed")
    const rows = db.prepare("SELECT payload FROM tickets ORDER BY number")
      .all().map(r => JSON.parse(r.payload))
    const indexed = db.prepare("SELECT count(*) n FROM search").get().n
    if (indexed !== info.total || rows.length !== info.total ||
        snapshot(rows, info.captured).meta.digest !== info.digest) {
      throw new Error("Ledger integrity check failed")
    }
    return { ...info, ...summary(rows), pickup: pickup(db) }
  } finally {
    db.exec("ROLLBACK")
  }
}

// No search terms, local files or write credentials ever go to the Worker.
export async function download(token, request = fetch) {
  const get = async path => {
    const response = await request(origin + path, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error", signal: AbortSignal.timeout(60000),
    })
    if (!response.ok) throw new Error(`Sync failed (HTTP ${response.status})`)
    return response.json()
  }
  const expected = await get("/v1/snapshot")
  if (!/^[a-f0-9]{64}$/.test(expected.digest)
    || !Number.isSafeInteger(expected.total) || expected.total < 1) {
    throw new Error("Invalid manifest")
  }
  const rows = []
  let after = 0
  while (rows.length < expected.total) {
    const page = await get(`/v1/tickets?snapshot=${expected.digest}&after=${after}`)
    if (page.digest !== expected.digest || !page.issues?.length) {
      throw new Error("Unexpected snapshot or missing page")
    }
    for (const issue of page.issues) {
      const n = numberOf(issue)
      if (!(n > after)) throw new Error("Out-of-order ticket page")
      after = n
      rows.push(issue)
    }
  }
  if ((await get("/v1/snapshot")).digest !== expected.digest) {
    throw new Error("Source changed during sync. Retry.")
  }
  return { rows, meta: expected }
}
