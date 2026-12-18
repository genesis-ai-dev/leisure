// A coordinated, local rehearsal authority. Only the journal is authoritative.
// The unique event doubles as the receipt. Views are disposable and replayable.
import { DatabaseSync } from "node:sqlite"
import { existsSync, lstatSync } from "node:fs"
import { join } from "node:path"
import { privateDir } from "./local.mjs"
import { encode } from "./snapshot.mjs"

const roles = { human: "human", "agent-a": "executor", "agent-b": "executor",
  qa: "qa", release: "release" }
const lease = 30 * 60000
const hold = /^\s*\[HITL\]|\[qa-walk-failure:pr-\d+\]/i
const commit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value)
function productionTag(value) {
  if (typeof value !== "string" || !/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(value)) return false
  const date = value.slice(0, 10).replaceAll(".", "-")
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)
}
const text = value => typeof value === "string" && value.trim() && value.length <= 32768

function check(ok, error = "Invalid operation") {
  if (!ok) throw new Error(error)
}

export function localStore(dir, name) {
  let path = ":memory:"
  if (dir) {
    privateDir(dir)
    path = join(dir, name)
    check(!existsSync(path) || lstatSync(path).isFile(), "Invalid rehearsal file")
  }
  const db = new DatabaseSync(path)
  db.exec("PRAGMA busy_timeout=10000; PRAGMA temp_store=MEMORY; PRAGMA recursive_triggers=ON")
  return db
}

// Only these three kinds can enter a disconnected outbox. Closed fields
// prevent a proposal from also carrying an approval or assignment.
export function addition(c) {
  const proposal = c.type === "propose"
  check(proposal || ["comment", "observe"].includes(c.type), "Requires online coordination")
  const fields = proposal ? ["id", "type", "title"] : ["id", "type", "ticket", "body"]
  check(Object.keys(c).every(k => fields.includes(k)))
  check(proposal ? text(c.title) :
    text(c.body) && typeof c.ticket === "string" && /^LAB-[1-9]\d*$/.test(c.ticket))
}

function reduce(old, e, active) {
  const { actor, at, ticket, command: c } = e
  const role = roles[actor]
  const requireRole = expected => check(role === expected, "Unauthorized role")
  if (c.type === "revoke") {
    requireRole("human")
    check(["agent-a", "agent-b", "qa", "release"].includes(c.target))
    return { ...old, revoked: [...(old?.revoked ?? []), c.target] }
  }
  if (c.type === "propose") {
    addition(c)
    check(!old)
    check(role === "human" || role === "executor", "Unauthorized role")
    return { ticket, title: c.title, status: "Triage", hitl: hold.test(c.title),
      blocked: false, assignee: null, generation: 0, claim: null, notes: [] }
  }
  check(old && ticket !== "LAB-0", "Unknown rehearsal ticket")
  const state = { ...old }
  const is = (...statuses) => check(statuses.includes(old.status), "Wrong status")
  const eligible = () => check(!old.hitl && !old.blocked && !hold.test(old.title), "Held")
  if (["comment", "observe"].includes(c.type)) {
    addition(c)
    if (role === "executor") eligible()
    state.notes = [...old.notes, { actor, id: c.id, type: c.type, body: c.body }]
    return state
  }

  check(c.expected === old.version, "Version conflict")
  function fence() {
    eligible()
    check(old.claim && active(old.claim.actor) && at < old.claim.expires &&
      c.generation === old.generation, "Expired or invalid claim")
    if (role === "executor") check(old.claim.actor === actor, "Another executor owns this claim")
  }
  switch (c.type) {
    case "promote":
      requireRole("human")
      is("Triage", "Backlog")
      check(text(c.criteria), "Missing acceptance criteria")
      check(c.assignee == null || text(c.assignee))
      state.criteria = c.criteria
      state.assignee = old.assignee ?? c.assignee ?? null
      state.status = "Todo"
      break
    case "hold":
      requireRole("human")
      is("Triage", "Todo", "Dispatched", "Fixed", "Ready for QA")
      check(typeof c.hitl === "boolean" && typeof c.blocked === "boolean")
      state.hitl = c.hitl || hold.test(old.title)
      state.blocked = c.blocked
      if (state.hitl || state.blocked) state.claim = null
      break
    case "recover":
      requireRole("human")
      is("Dispatched", "Fixed", "Ready for QA")
      check(!old.claim || !active(old.claim.actor) || at >= old.claim.expires, "Live claim")
      check(text(c.inspection), "Inspect branches, PRs and saved patches first")
      Object.assign(state, { status: "Todo", claim: null, head: null, pr: null })
      break
    case "claim":
      requireRole("executor")
      is("Todo")
      eligible()
      check(!old.claim)
      state.generation++
      state.claim = { actor, expires: at + lease }
      state.assignee ??= actor
      state.status = "Dispatched"
      break
    case "renew":
      requireRole("executor")
      fence()
      state.claim = { actor, expires: at + lease }
      break
    case "fixed":
      requireRole("executor")
      fence()
      is("Dispatched", "Fixed", "Ready for QA")
      check(commit(c.head) && text(c.tests), "Missing verified commit")
      state.head = c.head
      state.pr = null
      state.status = "Fixed"
      break
    case "walk":
      requireRole("qa")
      fence()
      is("Fixed")
      check(c.head === old.head && c.verdict === "PASS" && c.base === "dev" &&
        Number.isSafeInteger(c.pr) && c.pr > 0, "Walk does not prove current head")
      state.pr = c.pr
      state.status = "Ready for QA"
      break
    case "merged":
      requireRole("release")
      fence()
      is("Ready for QA")
      check(c.head === old.head && c.pr === old.pr && c.base === "dev" &&
        commit(c.merge), "Missing merge evidence")
      state.merge = c.merge
      state.status = "Awaiting Deployment"
      state.claim = null
      break
    case "deployed":
      requireRole("release")
      is("Awaiting Deployment")
      check(productionTag(c.tag) && c.contains === old.merge, "Missing production evidence")
      state.tag = c.tag
      state.status = "Deployed"
      break
    default: throw new Error("Unknown operation")
  }
  return state
}

export function authority(dir, clock = Date.now) {
  const db = localStore(dir, "journal.sqlite")
  db.exec(`
    CREATE TABLE IF NOT EXISTS journal(
      seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, op TEXT NOT NULL,
      ticket TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL,
      body TEXT NOT NULL, UNIQUE(actor,op), UNIQUE(ticket,version)
    );
    CREATE TRIGGER IF NOT EXISTS immutable_update BEFORE UPDATE ON journal
      BEGIN SELECT RAISE(ABORT,'Immutable journal'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_delete BEFORE DELETE ON journal
      BEGIN SELECT RAISE(ABORT,'Immutable journal'); END;
    CREATE TABLE IF NOT EXISTS views(ticket TEXT PRIMARY KEY, state TEXT NOT NULL);
  `)
  function view(ticket) {
    const row = db.prepare("SELECT state FROM views WHERE ticket=?").get(ticket)
    return row && JSON.parse(row.state)
  }
  const active = actor => typeof actor === "string" && Object.hasOwn(roles, actor) &&
    !view("LAB-0")?.revoked.includes(actor)
  function apply(row) {
    const { actor, ticket, version, body, at } = row
    const old = view(ticket)
    check(active(actor), "Access revoked or unknown actor")
    check(version === (old?.version ?? 0) + 1, "Broken event sequence")
    const next = reduce(old, { actor, ticket, at, command: JSON.parse(body) }, active)
    db.prepare("INSERT OR REPLACE INTO views VALUES (?,?)")
      .run(ticket, encode({ ...next, version }))
  }
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE")
    try {
      const result = fn()
      db.exec("COMMIT")
      return result
    } catch (err) {
      db.exec("ROLLBACK")
      throw err
    }
  }
  function send(actor, command) {
    return atomic(() => {
      check(active(actor), "Access revoked or unknown actor")
      const body = encode(command)
      const c = JSON.parse(body)
      check(typeof c.id === "string" && /^[\w-]{1,100}$/.test(c.id), "Missing operation ID")
      const prior = db.prepare("SELECT * FROM journal WHERE actor=? AND op=?").get(actor, c.id)
      if (prior) {
        check(prior.body === body, "Operation ID reused with different content")
        return { seq: prior.seq, ticket: prior.ticket, version: prior.version }
      }
      const { seq } = db.prepare("SELECT COALESCE(MAX(seq),0)+1 seq FROM journal").get()
      const ticket = c.type === "propose" ? "LAB-" + seq :
        c.type === "revoke" ? "LAB-0" : c.ticket
      check(typeof ticket === "string" && /^LAB-\d+$/.test(ticket), "LAB tickets only")
      const version = (view(ticket)?.version ?? 0) + 1
      const at = clock()
      apply({ actor, ticket, version, body, at })
      db.prepare("INSERT INTO journal VALUES (?,?,?,?,?,?,?)")
        .run(seq, actor, c.id, ticket, version, at, body)
      return { seq, ticket, version }
    })
  }
  function events(after = 0) {
    return db.prepare("SELECT * FROM journal WHERE seq>? ORDER BY seq").all(after)
  }
  function replay() {
    return atomic(() => {
      const rows = events()
      db.exec("DELETE FROM views")
      for (const [index, row] of rows.entries()) {
        check(row.seq === index + 1 && row.op === JSON.parse(row.body).id, "Broken journal")
        apply(row)
      }
      return rows.length
    })
  }
  return { send, view, events, replay, close: () => db.close() }
}
