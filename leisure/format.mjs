function line(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim()
}

function name(value) {
  return line(value?.name ?? value?.displayName ?? value?.value ?? value)
}

function heading(issue) {
  return `${line(issue.id)}  ${line(issue.title)}`
}

function details(issue) {
  return [
    name(issue.status),
    name(issue.project),
    name(issue.priority?.name) ||
      (issue.priority != null ? `P${name(issue.priority)}` : ""),
    name(issue.assignee) || "Unassigned",
  ].filter(Boolean).join(" · ")
}

export function formatList(issues) {
  return issues.map(issue => `${heading(issue)}  —  ${details(issue)}`).join("\n")
}

function commentPreview(comment) {
  const author = name(comment.author) || "Unknown author"
  const body = line(comment.body)
  const preview = body.length > 500 ? body.slice(0, 499) + "…" : body
  return `  ${author}  ${line(comment.createdAt)}\n    ${preview}`
}

export function formatBrief(issue) {
  const {
    labels = [], comments = [], attachments = [], stateHistory = [],
  } = issue
  const lines = [heading(issue), details(issue)]
  if (labels.length) lines.push(`Labels  ${labels.map(line).join(", ")}`)
  if (issue.url) lines.push(line(issue.url))
  if (issue.gitBranchName) lines.push(`Branch  ${line(issue.gitBranchName)}`)
  if (issue.parentId) lines.push(`Parent  ${line(issue.parentId)}`)

  for (const [key, label] of [
    ["blockedBy", "Blocked by"], ["blocks", "Blocks"], ["relatedTo", "Related"],
  ]) {
    const links = issue.relations?.[key]
    if (links?.length) {
      lines.push(`${label} (${links.length})`)
      for (const link of links) lines.push(`  ${heading(link)}`)
    }
  }

  lines.push("", String(issue.description ?? "").trim() || "No description.")
  lines.push("", `Attachments (${attachments.length})`)
  for (const attachment of attachments) {
    lines.push(`  ${line(attachment.title)}  ${line(attachment.url)}`)
  }
  for (const file of issue.files ?? []) {
    lines.push(`  ${file.url} → files/${file.digest} (${file.bytes} bytes)`)
  }

  const recent = [...comments].sort((a, b) =>
    (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  ).slice(0, 3)
  lines.push("", `Comments (${recent.length} of ${comments.length})`)
  lines.push(...recent.map(commentPreview))
  lines.push("", `Status history (${stateHistory.length})`)
  return lines.join("\n")
}
