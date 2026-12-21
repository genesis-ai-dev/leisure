function line(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim()
}

function formatBytes(bytes) {
  const n = Number(bytes ?? 0)
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n))} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function name(value) {
  return line(value?.name ?? value?.displayName ?? value?.value ?? value)
}

function heading(issue) {
  return `${line(issue.id)}  ${line(issue.title)}`
}

function tagNames(issue) {
  if (Array.isArray(issue.tags) && issue.tags.length) {
    return issue.tags.map(t => line(typeof t === "string" ? t : t.name)).filter(Boolean)
  }
  return (issue.labels ?? []).map(line).filter(Boolean)
}

function details(issue) {
  return [
    name(issue.status),
    issue.cycle ? `${line(issue.cycle.name)} (${issue.cycle.status})` : "",
    issue.folder ? `Folder: ${line(issue.folder.name)}` : name(issue.project),
    name(issue.priority?.name) ||
      (issue.priority != null ? `P${name(issue.priority)}` : ""),
    name(issue.assignee) || "Unassigned",
  ].filter(Boolean).join(" · ")
}

export function formatList(issues) {
  return issues.map(issue => {
    const tags = tagNames(issue)
    const suffix = tags.length ? `  [${tags.join(", ")}]` : ""
    return `${heading(issue)}  —  ${details(issue)}${suffix}`
  }).join("\n")
}

export function formatCycles(cycles) {
  if (!cycles.length) return "No cycles"
  return cycles.map(c => {
    const progress = c.total != null ? ` · ${c.completed}/${c.total} done (${c.percent}%)` : ""
    return `#${c.number}  ${line(c.name)}  [${c.status}]  ${c.startsAt} → ${c.endsAt}${progress}`
  }).join("\n")
}

export function formatFolders(folders) {
  if (!folders.length) return "No folders"
  return folders.map(f => {
    const count = f.count != null ? ` (${f.count})` : ""
    const desc = f.description ? ` — ${line(f.description)}` : ""
    return `${line(f.name)}${count}${desc}`
  }).join("\n")
}

export function formatTags(tags) {
  if (!tags.length) return "No tags"
  return tags.map(t => {
    const kind = t.custom ? "" : " (Linear)"
    return `#${line(t.name)} (${t.count})${kind}`
  }).join("\n")
}

export function formatClusters(clusters, meta = null) {
  const header = meta && meta.ticketCount != null
    ? `Clusters (${clusters.length}) · ${meta.clusteredCount}/${meta.ticketCount} tickets clustered` +
      ` · ${meta.unclusteredCount} unclustered${meta.includeArchived ? " · includes archived" : ""}`
    : ""
  if (!clusters.length) {
    return header ? `${header}\nNo clusters found` : "No clusters found"
  }
  const lines = clusters.map(c => {
    const count = c.count ?? c.size ?? 0
    const pct = Math.round((c.cohesion ?? 0) * 100)
    const kw = c.keywords?.length ? ` · terms: ${c.keywords.slice(0, 4).join(", ")}` : ""
    const tags = c.topTags?.length ? ` · [${c.topTags.slice(0, 3).map(t => "#" + t).join(", ")}]` : ""
    return `${line(c.name)} (${count} tickets · ${pct}% cohesion)  [${c.id}]${tags}${kw}`
  })
  return header ? `${header}\n\n${lines.join("\n")}` : lines.join("\n")
}

export function formatClusterDetail({ cluster, tickets = [] }) {
  const pct = Math.round((cluster.cohesion ?? 0) * 100)
  const lines = [
    `${line(cluster.name)}  [${cluster.id}]`,
    `${cluster.size} tickets · ${pct}% cohesion${cluster.topProject ? ` · Project: ${line(cluster.topProject)}` : ""}`,
  ]
  if (cluster.topTags?.length) lines.push(`Tags      ${cluster.topTags.map(t => "#" + t).join(", ")}`)
  if (cluster.keywords?.length) lines.push(`Keywords  ${cluster.keywords.join(", ")}`)
  lines.push("")
  if (!tickets.length) {
    lines.push("No tickets in this cluster")
  } else {
    for (const t of tickets) {
      const score = Math.round((t.clusterScore ?? 0) * 100)
      lines.push(`  ${heading(t)}  —  ${name(t.status)} · ${score}% fit`)
    }
  }
  return lines.join("\n")
}

function commentPreview(comment) {
  const author = name(comment.author) || "Unknown author"
  const body = line(comment.body)
  const preview = body.length > 500 ? body.slice(0, 499) + "…" : body
  return `  ${author}  ${line(comment.createdAt)}\n    ${preview}`
}

export function formatBrief(issue) {
  const {
    comments = [], attachments = [], stateHistory = [],
  } = issue
  const tags = tagNames(issue)
  const lines = [heading(issue), details(issue)]
  if (issue.cycle) {
    lines.push(`Cycle   #${issue.cycle.number} ${line(issue.cycle.name)} (${issue.cycle.startsAt} → ${issue.cycle.endsAt}, ${issue.cycle.status})`)
  }
  if (issue.folder) lines.push(`Folder  ${line(issue.folder.name)}`)
  if (issue.cluster) {
    const score = issue.cluster.score != null ? ` (${Math.round(issue.cluster.score * 100)}% fit)` : ""
    lines.push(`Cluster ${line(issue.cluster.name)} [${issue.cluster.id}]${score}`)
  }
  if (tags.length) lines.push(`Tags    ${tags.join(", ")}`)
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
  if (issue.cluster?.similarTickets?.length) {
    lines.push(`Similar in cluster (${issue.cluster.similarTickets.length})`)
    for (const peer of issue.cluster.similarTickets) {
      lines.push(`  ${heading(peer)} (${Math.round((peer.similarity ?? 0) * 100)}%)`)
    }
  }

  lines.push("", String(issue.description ?? "").trim() || "No description.")
  lines.push("", `Attachments (${attachments.length})`)
  for (const attachment of attachments) {
    if (attachment.kind === "file") {
      const sizeStr = formatBytes(attachment.size)
      lines.push(`  ${line(attachment.filename || attachment.title)}  (${line(attachment.contentType)}, ${sizeStr})  [${line(attachment.id)}]`)
    } else {
      lines.push(`  ${line(attachment.title)}  ${line(attachment.url)}`)
    }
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
