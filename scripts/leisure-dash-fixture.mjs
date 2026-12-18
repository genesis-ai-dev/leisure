import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { publishSQL, schema, snapshot } from "../leisure/snapshot.mjs"
import { dashboardAuth } from "../leisure/deployment.mjs"
import { site } from "../leisure/web/site.mjs"

export { site }

function localD1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql)
      const bind = (...args) => ({
        bind,
        first: () => stmt.get(...args),
        all: () => ({ results: stmt.all(...args) }),
        run: () => stmt.run(...args),
      })
      return bind()
    },
    batch(statements) {
      return statements.map(s => s.all())
    },
    exec(sql) {
      return db.exec(sql)
    },
  }
}

// Use the real operator's SQL with a synthetic dev identity, no network.
export function fixture(rows) {
  const db = new DatabaseSync(":memory:")
  db.exec(schema)
  const data = snapshot(rows)
  db.exec([...publishSQL(data, "empty")].join("\n"))
  const token = "eyJsample.dev.session"
  const gate = { status: 403, signedOut: false, checks: 0 }
  const env = {
    DB: localD1(db),
    ASSETS: { fetch(request) {
      const path = new URL(request.url).pathname
      const file = path === "/" ? "/index.html" : path
      return new Response(readFileSync(new URL("../leisure/web" + file, import.meta.url)))
    } },
    DEV_IDENTITY: { fetch(url, init) {
      const base = dashboardAuth
      const deny = status => new Response(null, { status })
      if (url === base + "token" && init.method === "POST") {
        const body = JSON.parse(init.body)
        if (body.username !== "qa" || !body.password || !body.migration_handshake) return deny(401)
        gate.signedOut = false
        return Response.json({ access_token: token })
      }
      if (init.headers.Authorization !== "Bearer " + token || gate.signedOut) return deny(401)
      if (url === base + "logout" && init.method === "POST") {
        gate.signedOut = true
        return Response.json({ success: true })
      }
      if (url !== base + "me") return deny(404)
      gate.checks++
      if (gate.status !== 200) return deny(gate.status)
      return Response.json({ id: "qa", email: "qa@example.invalid" })
    } },
  }
  return { gate, env, data, close: () => db.close() }
}
