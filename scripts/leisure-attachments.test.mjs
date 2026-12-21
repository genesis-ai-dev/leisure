import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { localAttachmentStore } from "../leisure/attachment-store.mjs"
import {
  buildAttachmentResponse, cleanFilename, createTicketAttachment, deleteTicketAttachment,
  detectSafeImageType, listTicketAttachments, readTicketAttachment,
} from "../leisure/attachments.mjs"
import { dashboard } from "../leisure/dash.mjs"
import { install, openLedger } from "../leisure/local.mjs"
import { createLocalBackend, createMcpHandler } from "../leisure/mcp.mjs"
import { createRemoteClient } from "../leisure/remote.mjs"
import { publishSQL, schema, sha, snapshot } from "../leisure/snapshot.mjs"
import { createLocalTicket, deleteLocalTicket } from "../leisure/tickets.mjs"
import worker from "../leisure/worker.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

const cli = fileURLToPath(new URL("../leisure/aq.mjs", import.meta.url))
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

function localD1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql)
      const bind = (...args) => ({
        bind,
        first: async () => stmt.get(...args),
        all: async () => ({ results: stmt.all(...args) }),
        run: async () => stmt.run(...args),
      })
      return bind()
    },
    async batch(statements) {
      return Promise.all(statements.map(s => s.all()))
    },
    exec(sql) {
      return db.exec(sql)
    },
  }
}

function makeWorkerEnv(rows) {
  const db = new DatabaseSync(":memory:")
  db.exec(schema)
  const data = snapshot(rows)
  db.exec([...publishSQL(data, "empty")].join("\n"))
  const token = "leisure_" + "a".repeat(64)
  db.prepare("INSERT INTO readers VALUES ('device', ?, 'Test Agent')").run(sha(token))
  const objects = new Map()
  const env = {
    DB: localD1(db),
    FILES: {
      async put(key, value, options) {
        const bytes = value instanceof Uint8Array
          ? new Uint8Array(value)
          : new Uint8Array(await new Response(value).arrayBuffer())
        objects.set(key, { bytes, httpMetadata: options?.httpMetadata ?? {} })
      },
      async get(key) {
        const entry = objects.get(key)
        if (!entry) return null
        return {
          size: entry.bytes.byteLength,
          body: new Uint8Array(entry.bytes),
          httpMetadata: entry.httpMetadata,
        }
      },
      async delete(key) {
        objects.delete(key)
      },
    },
    IDENTITY: { fetch: async () => new Response(null, { status: 401 }) },
  }
  const request = (url, init) => worker.fetch(new Request(url, init), env)
  return { db, env, token, objects, request, close: () => db.close() }
}

describe("Ticket file and screenshot attachments", () => {
  it("validates image magic bytes, sanitizes filenames, blocks inline XSS, and cascades on ticket delete", async () => {
    const dir = mkdtempSync(join(tmpdir(), "leisure-att-core-"))
    try {
      const db = openLedger(dir, true)
      install(db, snapshot([sample(101, { title: "Mirrored ticket" })]))
      const store = localAttachmentStore(dir)

      expect(cleanFilename("../../etc/passwd")).toBe("passwd")
      expect(cleanFilename("  .hidden\x00shot.png ")).toBe("hidden shot.png")
      expect(detectSafeImageType(new Uint8Array(TINY_PNG))).toBe("image/png")
      expect(detectSafeImageType(new TextEncoder().encode("<svg><script>alert(1)</script></svg>"))).toBeNull()

      // Attach real PNG screenshot to mirrored snapshot ticket
      const pngRes = await createTicketAttachment(db, {
        ticketRef: "AQU-101",
        filename: "bug-screenshot.png",
        contentType: "image/png",
        bytes: TINY_PNG,
        uploadedBy: "matt",
        store,
      })
      expect(pngRes.id).toBe("AQU-101")
      expect(pngRes.attachment.isImage).toBe(true)
      expect(pngRes.attachment.contentType).toBe("image/png")
      expect(pngRes.attachment.size).toBe(TINY_PNG.length)
      expect(existsSync(join(dir, "attachments", pngRes.attachment.id))).toBe(true)

      const loadedPng = await readTicketAttachment(db, pngRes.attachment.id, { store })
      const inlineResp = buildAttachmentResponse(loadedPng, { download: false })
      expect(inlineResp.headers.get("Content-Type")).toBe("image/png")
      expect(inlineResp.headers.get("Content-Disposition")).toMatch(/^inline;/)
      expect(inlineResp.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox")

      const dlResp = buildAttachmentResponse(loadedPng, { download: true })
      expect(dlResp.headers.get("Content-Type")).toBe("application/octet-stream")
      expect(dlResp.headers.get("Content-Disposition")).toMatch(/^attachment;/)

      // Spoofed HTML pretending to be PNG must NOT be treated as an inline image
      const spoofed = await createTicketAttachment(db, {
        ticketRef: "AQU-101",
        filename: "spoof.png",
        contentType: "image/png",
        bytes: new TextEncoder().encode("<html><script>alert(1)</script></html>"),
        store,
      })
      expect(spoofed.attachment.isImage).toBe(false)
      expect(spoofed.attachment.contentType).toBe("application/octet-stream")
      const spoofResp = buildAttachmentResponse(await readTicketAttachment(db, spoofed.attachment.id, { store }))
      expect(spoofResp.headers.get("Content-Type")).toBe("application/octet-stream")
      expect(spoofResp.headers.get("Content-Disposition")).toMatch(/^attachment;/)

      // SVG must never be served inline
      const svgRes = await createTicketAttachment(db, {
        ticketRef: "AQU-101",
        filename: "vector.svg",
        contentType: "image/svg+xml",
        bytes: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"),
        store,
      })
      expect(svgRes.attachment.isImage).toBe(false)
      const svgResp = buildAttachmentResponse(await readTicketAttachment(db, svgRes.attachment.id, { store }))
      expect(svgResp.headers.get("Content-Type")).toBe("application/octet-stream")
      expect(svgResp.headers.get("Content-Disposition")).toMatch(/^attachment;/)

      // Empty file rejected
      await expect(createTicketAttachment(db, {
        ticketRef: "AQU-101",
        filename: "empty.txt",
        bytes: new Uint8Array(0),
        store,
      })).rejects.toThrow(/empty/i)

      // Delete one attachment removes blob from disk
      await deleteTicketAttachment(db, spoofed.attachment.id, { ticketRef: "AQU-101", store })
      expect(existsSync(join(dir, "attachments", spoofed.attachment.id))).toBe(false)
      const listed = await listTicketAttachments(db, "AQU-101")
      expect(listed.attachments.map(a => a.filename)).toEqual(["bug-screenshot.png", "vector.svg"])

      // Native Leisure ticket deletion cascades and removes backing attachment files
      const nativeTicket = await createLocalTicket(db, { title: "Native ticket with attachment" })
      const nativeAtt = await createTicketAttachment(db, {
        ticketRef: nativeTicket.id,
        filename: "logs.txt",
        contentType: "text/plain",
        bytes: new TextEncoder().encode("stack trace line 1\n"),
        store,
      })
      const blobPath = join(dir, "attachments", nativeAtt.attachment.id)
      expect(existsSync(blobPath)).toBe(true)
      await deleteLocalTicket(db, nativeTicket.id, { store })
      expect(existsSync(blobPath)).toBe(false)
      await expect(readTicketAttachment(db, nativeAtt.attachment.id, { store })).rejects.toThrow(/not found/i)

      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("uploads, previews, downloads, and deletes attachments via hosted dashboard Worker with R2", async () => {
    const hosted = fixture([sample(101, { title: "Dashboard attachment test" })])
    try {
      hosted.gate.status = 200
      const loginResp = await dashboard(new Request(site + "/login", {
        method: "POST",
        headers: {
          Origin: site,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify({ username: "qa", password: "secret" }),
      }), hosted.env)
      expect(loginResp.status).toBe(200)
      const cookieHeader = loginResp.headers.get("Set-Cookie").split(";")[0]

      // Unauthenticated upload rejected
      const unauthForm = new FormData()
      unauthForm.append("ticketId", "AQU-101")
      unauthForm.append("file", new Blob([TINY_PNG], { type: "image/png" }), "shot.png")
      const unauthResp = await dashboard(new Request(site + "/attachments/upload", {
        method: "POST",
        headers: { Origin: site, "Sec-Fetch-Site": "same-origin" },
        body: unauthForm,
      }), hosted.env)
      expect(unauthResp.status).toBe(401)

      // Authenticated multipart upload
      const form = new FormData()
      form.append("ticketId", "AQU-101")
      form.append("file", new Blob([TINY_PNG], { type: "image/png" }), "dashboard-shot.png")
      const uploadResp = await dashboard(new Request(site + "/attachments/upload", {
        method: "POST",
        headers: { Origin: site, Cookie: cookieHeader, "Sec-Fetch-Site": "same-origin" },
        body: form,
      }), hosted.env)
      expect(uploadResp.status).toBe(201)
      const uploaded = await uploadResp.json()
      expect(uploaded.id).toBe("AQU-101")
      expect(uploaded.attachment.filename).toBe("dashboard-shot.png")
      expect(uploaded.attachment.isImage).toBe(true)

      // List returns attachmentCount: 1 and brief includes the uploaded file
      const listResp = await dashboard(new Request(site + "/list", {
        method: "POST",
        headers: {
          Origin: site,
          Cookie: cookieHeader,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify({}),
      }), hosted.env)
      const listData = await listResp.json()
      expect(listData.rows[0].attachmentCount).toBe(1)

      const briefResp = await dashboard(new Request(site + "/brief", {
        method: "POST",
        headers: {
          Origin: site,
          Cookie: cookieHeader,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify({ id: "AQU-101", digest: listData.snapshot.digest }),
      }), hosted.env)
      const briefData = await briefResp.json()
      expect(briefData.attachments).toEqual([
        expect.objectContaining({
          id: uploaded.attachment.id,
          kind: "file",
          filename: "dashboard-shot.png",
          isImage: true,
        }),
      ])

      // Inline image preview requires cookie and returns image/png
      const deniedGet = await dashboard(new Request(site + `/attachments/${uploaded.attachment.id}`, {
        method: "GET",
        headers: { "Sec-Fetch-Site": "same-origin" },
      }), hosted.env)
      expect(deniedGet.status).toBe(401)

      const previewResp = await dashboard(new Request(site + `/attachments/${uploaded.attachment.id}`, {
        method: "GET",
        headers: { Cookie: cookieHeader, "Sec-Fetch-Site": "same-origin" },
      }), hosted.env)
      expect(previewResp.status).toBe(200)
      expect(previewResp.headers.get("Content-Type")).toBe("image/png")
      expect(Buffer.from(await previewResp.arrayBuffer())).toEqual(TINY_PNG)

      const downloadResp = await dashboard(new Request(site + `/attachments/${uploaded.attachment.id}/download`, {
        method: "GET",
        headers: { Cookie: cookieHeader, "Sec-Fetch-Site": "same-origin" },
      }), hosted.env)
      expect(downloadResp.status).toBe(200)
      expect(downloadResp.headers.get("Content-Type")).toBe("application/octet-stream")
      expect(downloadResp.headers.get("Content-Disposition")).toMatch(/^attachment; filename="dashboard-shot\.png"/)

      // Delete removes attachment and R2 blob
      const delResp = await dashboard(new Request(site + "/attachments", {
        method: "POST",
        headers: {
          Origin: site,
          Cookie: cookieHeader,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify({ action: "delete", id: uploaded.attachment.id, ticketId: "AQU-101" }),
      }), hosted.env)
      expect(delResp.status).toBe(200)
      const afterDel = await dashboard(new Request(site + `/attachments/${uploaded.attachment.id}`, {
        method: "GET",
        headers: { Cookie: cookieHeader, "Sec-Fetch-Site": "same-origin" },
      }), hosted.env)
      expect(afterDel.status).toBe(404)
    } finally {
      hosted.close()
    }
  })

  it("supports attachments over the Worker API, remote client, MCP server, and local CLI", async () => {
    const api = makeWorkerEnv([sample(50, { title: "Worker attachment ticket" })])
    const dir = mkdtempSync(join(tmpdir(), "leisure-att-cli-"))
    try {
      const client = createRemoteClient({
        baseUrl: "https://leisure.example.invalid",
        token: api.token,
        request: api.request,
      })

      // Upload via remote client (multipart -> Worker -> R2)
      const up = await client.uploadAttachment("AQU-50", {
        filename: "report.txt",
        contentType: "text/plain",
        bytes: new TextEncoder().encode("hello attachment"),
      })
      expect(up.id).toBe("AQU-50")
      expect(up.attachment.filename).toBe("report.txt")
      expect(api.objects.size).toBe(1)

      // Upload via JSON base64 directly to Worker API
      const jsonUp = await api.request("https://leisure.example.invalid/v1/issues/AQU-50/attachments", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + api.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          filename: "shot.png",
          contentType: "image/png",
          dataBase64: TINY_PNG.toString("base64"),
        }),
      })
      expect(jsonUp.status).toBe(201)
      const jsonUpBody = await jsonUp.json()
      expect(jsonUpBody.attachment.isImage).toBe(true)

      // Download via remote client
      const dl = await client.downloadAttachment(up.attachment.id)
      expect(new TextDecoder().decode(dl.bytes)).toBe("hello attachment")

      // List via MCP handler backed by remote client
      const mcp = createMcpHandler(client)
      const callTool = async (name, args) => {
        const res = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
        expect(res.result.isError).not.toBe(true)
        return JSON.parse(res.result.content[0].text)
      }
      const listed = await callTool("list_attachments", { issueId: "AQU-50" })
      expect(listed.attachments).toHaveLength(2)

      // Upload via MCP with base64 and delete via MCP
      const mcpUploaded = await callTool("upload_attachment", {
        issueId: "AQU-50",
        filename: "mcp-note.md",
        contentType: "text/markdown",
        dataBase64: Buffer.from("# Notes\n").toString("base64"),
      })
      expect(mcpUploaded.attachment.filename).toBe("mcp-note.md")
      await callTool("delete_attachment", { id: mcpUploaded.attachment.id, issueId: "AQU-50" })

      const afterMcp = await client.listAttachments("AQU-50")
      expect(afterMcp.attachments).toHaveLength(2)

      // Local CLI + local MCP backend test
      const localDb = openLedger(dir, true)
      install(localDb, snapshot([sample(200, { title: "CLI attachment ticket" })]))
      localDb.close()

      const srcFile = join(dir, "screen.png")
      const outFile = join(dir, "downloaded.png")
      writeFileSync(srcFile, TINY_PNG)

      const run = (...args) => execFileSync(process.execPath, ["--no-warnings", cli, ...args], {
        env: { ...process.env, LEISURE_HOME: dir, LEISURE_LOCAL: "1" },
        encoding: "utf8",
      })

      const cliAttached = JSON.parse(run("attach", "AQU-200", srcFile, "--local", "--json")).result
      expect(cliAttached.attachment.filename).toBe("screen.png")
      expect(cliAttached.attachment.isImage).toBe(true)

      const cliListed = JSON.parse(run("attachment", "list", "AQU-200", "--local", "--json")).result
      expect(cliListed.attachments).toHaveLength(1)

      run("attachment", "download", cliAttached.attachment.id, outFile, "--local", "--json")
      expect(readFileSync(outFile)).toEqual(TINY_PNG)

      const briefText = run("brief", "AQU-200", "--local")
      expect(briefText).toContain("screen.png")

      // Local MCP filePath upload
      const localMcp = createMcpHandler(createLocalBackend(dir))
      const mcpFileRes = await localMcp({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "upload_attachment", arguments: { issueId: "AQU-200", filePath: srcFile } },
      })
      const mcpFileParsed = JSON.parse(mcpFileRes.result.content[0].text)
      expect(mcpFileParsed.attachment.filename).toBe("screen.png")

      run("attachment", "delete", cliAttached.attachment.id, "AQU-200", "--local", "--json")
      const cliAfter = JSON.parse(run("attachment", "list", "AQU-200", "--local", "--json")).result
      expect(cliAfter.attachments).toHaveLength(1)
    } finally {
      api.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
