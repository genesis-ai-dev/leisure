// Linear's Streamable HTTP endpoint supports a restricted read-only API key.
// Never write or forward the key to the mirror, export, or Wrangler.
import { collect } from "./linear.mjs"

async function linearReader(token) {
  const endpoint = "https://mcp.linear.app/mcp"
  const headers = {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  }
  let seq = 0
  async function rpc(method, params, notification = false) {
    const id = notification ? undefined : ++seq
    const res = await fetch(endpoint, {
      method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(90000),
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id }),
    })
    if (!res.ok) throw new Error("Linear HTTP " + res.status + ". Cache preserved.")
    const session = res.headers.get("mcp-session-id")
    if (session) headers["Mcp-Session-Id"] = session
    if (notification) {
      await res.body?.cancel()
      return
    }
    const response = await res.text()
    const frames = res.headers.get("content-type")?.includes("text/event-stream")
      ? response.split(/\r?\n\r?\n/).map(frame => frame.split(/\r?\n/)
        .filter(line => line.startsWith("data:")).map(line => line.slice(5))
        .join("\n")).filter(Boolean) : [response]
    const reply = frames.map(frame => JSON.parse(frame)).find(r => r.id === id)
    if (!reply?.result || reply.result.isError) throw new Error("Linear read failed")
    return reply.result
  }
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "leisure", version: "1" },
  })
  headers["MCP-Protocol-Version"] = init.protocolVersion
  await rpc("notifications/initialized", {}, true)
  return async (name, args) => {
    if (!["list_issues","get_issue","list_comments","get_document"].includes(name)) {
      throw new Error("Unknown read operation")
    }
    const data = await rpc("tools/call", { name, arguments: args })
    return data.structuredContent ?? JSON.parse(data.content[0].text)
  }
}

process.umask(0o077)
const [dir, cache, assets, flag] = process.argv.slice(2)
if (!process.env.LINEAR_READ_TOKEN || !dir || !cache || !assets) {
  throw new Error("Set LINEAR_READ_TOKEN and supply <new-export> <cache> <assets> [--full]")
}
const read = await linearReader(process.env.LINEAR_READ_TOKEN)
const count = await collect(read, dir, cache, assets, flag === "--full")
console.log("Reconciled %d issues. Linear remains authoritative.", count)
