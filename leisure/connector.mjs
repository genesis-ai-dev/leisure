// Shared by the operator CLI and the scheduled Codex agent. No Node imports
// here. Only explicitly selected read operations cross the connector boundary.
export const TEAM = "00000000-0000-4000-8000-000000000001"
export const fields = `id uuid title status statusType labels assignee assigneeId
createdBy createdById createdAt updatedAt archivedAt completedAt canceledAt
startedAt parentId cycleId priority estimate gitBranchName url project
projectId projectMilestone teamId dueDate delegateId startedTriageAt
triagedAt snoozedUntilAt`.split(/\s+/)

async function pages(read, name, params, key) {
  const seen = new Set(), rows = []
  let cursor
  for (;;) {
    const data = await read(name, { ...params, cursor, limit: name === "list_issues" ? 250 : 100, orderBy: "createdAt" })
    if (!Array.isArray(data[key]) || typeof data.hasNextPage !== "boolean") {
      throw new Error("Incomplete Linear response for " + name)
    }
    rows.push(...data[key])
    if (!data.hasNextPage) return rows
    if (!data.cursor || seen.has(data.cursor)) throw new Error("Stalled Linear cursor")
    seen.add(data.cursor)
    cursor = data.cursor
  }
}

export function inventory(read) {
  return pages(read, "list_issues", {
    team: TEAM, includeArchived: true, fields,
  }, "issues")
}

export async function detail(read, uuid) {
  const issue = await read("get_issue", {
    id: uuid, includeRelations: true,
    fields: [...fields, "description", "stateHistory", "attachments", "documents", "relations"],
  })
  if (issue.uuid !== uuid || issue.teamId !== TEAM) throw new Error("Foreign issue")
  const comments = await pages(read, "list_comments", { issueId: uuid }, "comments")
  const documents = []
  for (const ref of issue.documents) {
    const doc = await read("get_document", { id: ref.id })
    documents.push(documentFor(issue.id, ref, doc))
  }
  return { ...issue, comments, documents }
}

export function documentFor(ticket, ref, doc) {
  if (doc.id !== ref.id || doc.private !== false || doc.issue?.id !== ticket) {
    return ref
  }
  return { ...ref, content: doc.content, url: doc.url, updatedAt: doc.updatedAt }
}


// Never pass ticket content to a shell, an instruction prompt, or the result.
// Only the local comparison process reads these owner-only exchange files.
export async function runAgent(tools, root, elevated = true) {
  const init = await tools.exec_command({ cmd: "mktemp -d /private/tmp/leisure-shadow.XXXXXXXX" })
  const dir = init.output.trim()
  if (!/^\/private\/tmp\/leisure-shadow\.[A-Za-z0-9]{8}$/.test(dir)) {
    throw new Error("Private exchange directory unavailable")
  }
  async function put(name, rows) {
    const json = JSON.stringify(rows)
    await tools.apply_patch(`*** Begin Patch\n*** Add File: ${dir}/${name}.json\n+${json}\n*** End Patch`)
  }
  async function step(name) {
    const write = elevated && ["publish", "verify"].includes(name)
    let res = await tools.exec_command({
      cmd: `node watch.mjs ${name} ${dir}`, workdir: root,
      ...write ? {
        sandbox_permissions: "require_escalated",
        justification: name === "publish"
          ? "Refresh only Leisure's private Cloudflare snapshot and offline replica from Linear?"
          : "Save the local Leisure release comparison and discrepancy log?",
      } : {},
      yield_time_ms: 1000, max_output_tokens: 10000,
    })
    let output = res.output
    while (res.session_id) {
      res = await tools.write_stdin({ session_id: res.session_id, chars: "",
        yield_time_ms: 15000, max_output_tokens: 10000 })
      output += res.output
    }
    if (res.exit_code !== 0) throw new Error(name + " failed. " + output.slice(-420))
    return JSON.parse(output)
  }
  async function read(name, args) {
    const allowed = ["list_issues", "get_issue", "list_comments", "get_document"]
    if (!allowed.includes(name)) throw new Error("Unexpected Linear operation")
    const response = await tools["mcp__codex_apps__linear_" + name](args)
    if (response.isError) throw new Error(name + " failed. Retry the read.")
    return response.structuredContent ?? JSON.parse(response.content[0].text)
  }
  async function details(list) {
    const rows = []
    for (let n = 0; n < list.length; n += 4) {
      rows.push(...await Promise.all(list.slice(n, n + 4).map(id => detail(read, id))))
    }
    return rows
  }
  try {
    await put("index", await inventory(read))
    const plan = await step("plan")
    await put("detail-live", await details(plan.refresh))
    const publication = await step("publish")
    // Fresh connector calls. Never compare a publication with its own inputs.
    await put("review", await inventory(read))
    await put("check", await details(plan.check))
    const comparison = await step("verify")
    return { publication, comparison }
  } finally {
    await step("clean")
  }
}
