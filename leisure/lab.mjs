import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { deepStrictEqual, equal, throws } from "node:assert/strict"
import { home, privateDir } from "./local.mjs"
import { addition, authority, localStore } from "./ledger.mjs"
import { encode } from "./snapshot.mjs"

export function outbox(dir) {
  const db = localStore(dir, "drafts.sqlite")
  db.exec(`CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY, actor TEXT NOT NULL, body TEXT NOT NULL,
    approved INTEGER NOT NULL DEFAULT 0
  )`)
  function draft(actor, fields) {
    const id = randomUUID()
    const command = { ...fields, id }
    addition(command)
    db.prepare("INSERT INTO drafts(id,actor,body) VALUES (?,?,?)")
      .run(id, actor, encode(command))
    return id
  }
  function list(actor) {
    return db.prepare("SELECT body,approved FROM drafts WHERE actor=? ORDER BY rowid")
      .all(actor).map(row => ({ ...JSON.parse(row.body), approved: !!row.approved }))
  }
  function approve(actor, id) {
    const result = db.prepare("UPDATE drafts SET approved=1 WHERE actor=? AND id=?")
      .run(actor, id)
    if (!result.changes) throw new Error("No matching draft")
    return { id, approved: true }
  }
  function flush(actor, send) {
    const receipts = []
    const pending = db.prepare("SELECT id,body FROM drafts WHERE actor=? AND approved=1 ORDER BY rowid")
    for (const row of pending.all(actor)) {
      const command = JSON.parse(row.body)
      addition(command)
      if (command.id !== row.id) throw new Error("Draft identity changed")
      const receipt = send(actor, command)
      if (!Number.isSafeInteger(receipt?.seq)) throw new Error("No receipt")
      // A crash before this deletion redelivers the same actor + ID.
      db.prepare("DELETE FROM drafts WHERE actor=? AND id=?").run(actor, row.id)
      receipts.push(receipt)
    }
    return receipts
  }
  return { draft, list, approve, flush, close: () => db.close() }
}

const usage = `Rehearsal only · synthetic data and roles
  aq lab draft <actor> propose             Read a title from stdin
  aq lab draft <actor> comment LAB-1       Read a comment from stdin
  aq lab draft <actor> observe LAB-1       Read an observation from stdin
  aq lab drafts <actor>                    Review local drafts
  aq lab approve <actor> <id>              Approve one addition
  aq lab flush <actor>                     Send approved additions to the lab
  aq lab send <actor>                      Read one JSON command from stdin
  aq lab show LAB-1                        Inspect a rehearsal ticket
  aq lab events                            Inspect the local journal
  aq lab replay                            Rebuild lab views from the journal
Roles: human, agent-a, agent-b, qa, release. Never enter real private data.`

export function lab([action, actor, arg, ticket]) {
  if (!action || action === "help") return usage
  privateDir(home)
  const dir = join(home, "rehearsal")
  if (["draft", "approve", "drafts", "flush", "send"].includes(action) &&
      !["agent-a", "agent-b", "human", "qa", "release"].includes(actor)) {
    throw new Error("Choose a rehearsal actor")
  }
  const offline = ["draft", "approve", "drafts"].includes(action)
  const ledger = offline ? null : authority(dir)
  const box = offline || action === "flush" ? outbox(dir) : null
  try {
    switch (action) {
      case "draft": {
        const body = readFileSync(0, "utf8").trim()
        return { id: box.draft(actor, arg === "propose" ?
          { type: arg, title: body } : { type: arg, ticket, body }) }
      }
      case "approve": return box.approve(actor, arg)
      case "drafts": return box.list(actor)
      case "flush": return box.flush(actor, ledger.send)
      case "send": return ledger.send(actor, JSON.parse(readFileSync(0, "utf8")))
      case "show": return ledger.view(actor) ?? null
      case "events": return ledger.events()
      case "replay": return { events: ledger.replay() }
      default: throw new Error("See aq lab help")
    }
  } finally {
    box?.close()
    ledger?.close()
  }
}

// Exercise the same command path as the persistent lab with disposable data.
export function rehearse() {
  const ledger = authority()
  const box = outbox()
  try {
    const actor = "agent-a"
    const draft = box.draft(actor, { type: "propose", title: "Synthetic ticket" })
    equal(box.flush(actor, ledger.send).length, 0)
    box.approve(actor, draft)
    const [{ ticket }] = box.flush(actor, ledger.send)
    const view = () => ledger.view(ticket)
    const send = (who, type, fields = {}) => ledger.send(who, {
      ticket, id: randomUUID(), type, expected: view().version, ...fields,
    })
    send("human", "promote", { criteria: "Verify the round trip", assignee: "owner" })
    const claim = { type: "claim", ticket, id: randomUUID(), expected: view().version }
    const won = ledger.send(actor, claim)
    deepStrictEqual(ledger.send(actor, claim), won)
    throws(() => ledger.send("agent-b", claim), /conflict/)
    equal(view().assignee, "owner")
    const generation = view().generation
    const head = "a".repeat(40), merge = "b".repeat(40)
    send(actor, "fixed", { generation, head, tests: "Synthetic checks passed" })
    const pr = { generation, head, pr: 1, base: "dev" }
    throws(() => send("qa", "walk", { ...pr, head: merge, verdict: "PASS" }), /current head/)
    send("qa", "walk", { ...pr, verdict: "PASS" })
    send("release", "merged", { ...pr, merge })
    send("release", "deployed", { tag: "2026.01.01.01", contains: merge })
    const original = view()
    const events = ledger.replay()
    deepStrictEqual(view(), original)
    equal(original.status, "Deployed")
    const claims = ledger.events().filter(e => JSON.parse(e.body).type === "claim").length
    equal(claims, 1)
    return { ticket, status: original.status, events, claims, replayMatched: true,
      rejectedStaleWalk: true, storage: "memory" }
  } finally {
    box.close()
    ledger.close()
  }
}
