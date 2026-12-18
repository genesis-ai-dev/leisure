import { auth } from "./deployment.mjs"

// Only reads. Publishing a snapshot requires direct operator access to D1.
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'",
}
const reply = (body, status = 200) => Response.json(body, { status, headers })

async function reader(request, env) {
  const authorization = request.headers.get("Authorization") ?? ""
  if (!authorization.startsWith("Bearer ")) return false
  const token = authorization.slice(7)
  let kind, subject
  if (/^leisure_[a-f0-9]{64}$/.test(token)) {
    kind = "device"
    const bytes = new TextEncoder().encode(token)
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    subject = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("")
  } else if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(token) && token.length < 8192) {
    // Only the production identity service verifies account sessions.
    const me = await env.IDENTITY.fetch(auth + "me", {
      headers: { Authorization: authorization }, redirect: "error",
    })
    if (!me.ok) return false
    kind = "account"
    const { id } = await me.json()
    if (!id || !["string", "number"].includes(typeof id)) return false
    subject = String(id)
  } else return false
  return !!await env.DB.prepare(
    "SELECT 1 FROM readers WHERE kind=? AND subject=?"
  ).bind(kind, subject).first()
}

export default {
  async fetch(request, env) {
    try {
      if (!await reader(request, env)) return reply({ error: "Denied" }, 401)
      if (request.method !== "GET") return reply({ error: "Read only" }, 405)
      const { pathname, searchParams } = new URL(request.url)
      const db = env.DB
      const meta = await db.prepare(
        "SELECT digest,captured,total FROM current_snapshot WHERE singleton=1"
      ).first()
      if (!meta) return reply({ error: "No published snapshot" }, 503)
      if (pathname === "/v1/snapshot") return reply(meta)

      const file = /^\/v1\/files\/([a-f0-9]{64})$/.exec(pathname)
      if (file) {
        const entry = await db.prepare(
          "SELECT bytes FROM uploads WHERE digest=?"
        ).bind(file[1]).first()
        if (!entry) return reply({ error: "Missing" }, 404)
        const object = await env.FILES.get(file[1])
        if (!object || object.size !== entry.bytes) {
          return reply({ error: "File unavailable" }, 503)
        }
        return new Response(object.body, { headers: {
          ...headers,
          "Content-Disposition": "attachment",
          "Content-Type": "application/octet-stream",
        } })
      }

      const match = /^\/v1\/tickets\/AQU-([1-9]\d{0,9})$/.exec(pathname)
      if (match) {
        const row = await db.prepare(
          "SELECT payload FROM tickets WHERE snapshot=? AND number=?"
        ).bind(meta.digest, Number(match[1])).first()
        return row ? reply(JSON.parse(row.payload)) : reply({ error: "Missing" }, 404)
      }
      if (pathname !== "/v1/tickets") return reply({ error: "Missing" }, 404)
      if (searchParams.get("snapshot") !== meta.digest) {
        return reply({ error: "Snapshot changed. Restart sync." }, 409)
      }
      const after = searchParams.get("after") ?? "0"
      if (!/^\d{1,10}$/.test(after)) return reply({ error: "Invalid cursor" }, 400)
      const page = await db.prepare(
        "SELECT payload FROM tickets WHERE snapshot=? AND number>? ORDER BY number LIMIT 50"
      ).bind(meta.digest, Number(after)).all()
      return reply({ ...meta, issues: page.results.map(r => JSON.parse(r.payload)) })
    } catch {
      return reply({ error: "Ledger unavailable" }, 503)
    }
  },
}
