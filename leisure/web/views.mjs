import { decisionsBase, project, linearBase } from "./site.mjs"

function name(value) {
  return String(value?.name ?? value?.displayName ?? value?.value ?? value ?? "")
}

function el(tag, className = "", value) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (value != null) node.textContent = name(value)
  return node
}

function icon(path) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 20 20")
  svg.setAttribute("aria-hidden", "true")
  const stroke = document.createElementNS(ns, "path")
  stroke.setAttribute("d", path)
  svg.append(stroke)
  return svg
}

function marker(status) {
  switch (name(status)) {
    case "All tickets": return icon("M3 5h14v12H3zM6 2h8M6 9h8M6 13h5")
    case "Archived": return icon("M2 3h16v4H2zM4 7v10h12V7M8 10h4")
    case "Triage": return icon("M3 12 6 4h8l3 8v4H3zm0 0h5l1 2h2l1-2h5")
    case "Backlog": return el("span", "dot backlog")
    case "Dispatched": return el("span", "dot underway")
    case "Fixed":
    case "Ready for QA": return el("span", "dot review")
    case "Awaiting Deployment": return el("span", "dot waiting")
    case "Deployed":
    case "Done": return el("span", "dot done")
    case "Canceled":
    case "Duplicate": return icon("M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m5-2 4 4m0-4-4 4")
    default: return el("span", "dot")
  }
}

const shortDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" })
const longDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" })

function date(value, short = false) {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return el("span")
  const node = el("time", "", (short ? shortDate : longDate).format(time))
  node.dateTime = new Date(time).toISOString()
  node.title = longDate.format(time)
  return node
}

export function renderLanes(lanes, active) {
  const buttons = lanes.map(({ name, count }) => {
    const button = el("button", "lane")
    button.dataset.lane = name
    button.setAttribute("aria-pressed", String(name === active))
    button.append(marker(name), el("span", "lane-name", name), el("span", "total", count))
    return button
  })
  document.getElementById("sidebar").replaceChildren(...buttons)
}

export function renderList(rows, selected) {
  const list = document.getElementById("list")
  if (!rows.length) {
    list.replaceChildren(el("p", "empty", "No tickets match this view."))
    return
  }
  list.replaceChildren(...rows.map(row => {
    const button = el("button", "ticket")
    button.dataset.id = row.id
    if (row.id === selected) button.setAttribute("aria-current", "true")
    const header = el("span", "row")
    header.append(marker(row.status), el("span", "number", row.id))
    if (row.archivedAt) header.append(el("span", "archived", "Archived"))
    header.append(date(row.updatedAt, true))
    const info = el("span", "row meta")
    info.append(el("span", "", row.status), el("span", "owner", name(row.assignee) || "Unassigned"))
    button.append(header, el("span", "subject", row.title), info)
    return button
  }))
}

const ticketId = /^AQU-[1-9]\d{0,9}$/u

function external(title, url) {
  const link = el("a", "row", title)
  link.href = url
  link.target = "_blank"
  link.rel = "noopener noreferrer"
  link.append(icon("M5 15 15 5M5 5h10v10"))
  return link
}

function decision({ title, url }) {
  const base = decisionsBase
  if (typeof url !== "string" || !url.startsWith(base) ||
      !/^[0-9]+-[a-z0-9-]+\.md$/u.test(url.slice(base.length))) {
    return el("div", "entry", title)
  }
  return external(title, url)
}

function ticketLink(id, title) {
  const valid = ticketId.test(id)
  const link = el(valid ? "button" : "span", "relation")
  if (valid) link.dataset.id = id
  link.append(el("span", "number", id), el("span", "", title))
  return link
}

function attachment(item) {
  const base = project + "/pull/"
  if (typeof item.url === "string" && item.url.startsWith(base)) {
    const pr = /^([1-9]\d*)(?:[/?#]|$)/.exec(item.url.slice(base.length))
    if (pr) return external(item.title || "Pull request #" + pr[1], base + pr[1])
  }
  return el("div", "entry", item.title || item.url)
}

function properties(ticket) {
  const props = el("dl")
  function add(label, ...contents) {
    const value = el("dd")
    value.append(...contents)
    props.append(el("dt", "", label), value)
  }
  const priority = name(ticket.priority)
  add("Status", marker(ticket.status), name(ticket.status))
  add("Priority", ["None", "Urgent", "High", "Medium", "Low"][Number(priority)] ?? priority)
  add("Assignee", name(ticket.assignee) || "Unassigned")
  if (ticket.project) add("Project", name(ticket.project))
  if (ticket.labels?.length) add("Labels", ...ticket.labels.map(label => el("span", "label", label)))
  if (ticket.parentId) add("Parent", ticketLink(ticket.parentId))
  const duplicate = ticket.relations?.duplicateOf
  if (duplicate) add("Duplicate of", ticketLink(duplicate.id, duplicate.title))
  if (ticket.gitBranchName) add("Branch", el("code", "", ticket.gitBranchName))
  if (ticket.createdAt) add("Created", date(ticket.createdAt))
  if (ticket.updatedAt) add("Updated", date(ticket.updatedAt))
  if (ticket.archivedAt) add("Archived", date(ticket.archivedAt))
  return props
}

function discussion(comment) {
  const post = el("div", "entry")
  const line = el("div", "row")
  line.append(el("strong", "", name(comment.author) || "Unknown author"), date(comment.createdAt))
  post.append(line, el("div", "prose", comment.body))
  return post
}

function history(entry) {
  const line = el("div", "row entry")
  line.append(marker(entry.state), el("strong", "", entry.state), date(entry.startedAt))
  if (entry.endedAt) line.append("–", date(entry.endedAt))
  return line
}

export function renderDetail(ticket) {
  const detail = document.getElementById("detail")
  detail.scrollTop = 0
  if (!ticket) {
    const welcome = el("div", "welcome")
    welcome.append(
      icon("M2 12h16M5 15h10M8 18h4M5 12a5 5 0 0 1 10 0M10 2v2M2 5l2 2m14-2-2 2"),
      el("h2", "", "Explore tickets"),
      el("p", "", "Select a ticket to read its details, comments and history."),
    )
    detail.replaceChildren(welcome)
    return
  }
  const paper = el("div", "paper")
  const header = el("div", "row byline")
  header.append(el("span", "number", ticket.id))
  if (ticket.archivedAt) header.append(el("span", "archived", "Archived"))
  if (ticketId.test(ticket.id)) {
    header.append(external("Open in Linear", linearBase + ticket.id))
  }
  paper.append(header, el("h2", "", ticket.title), properties(ticket),
    el("div", "prose description", ticket.description || "No description."))

  function section(title, rows, render, open = false) {
    if (!rows?.length) return
    const fold = el("details")
    fold.open = open
    const summary = el("summary", "", title)
    summary.append(el("span", "total", rows.length))
    fold.append(summary, ...rows.map(render))
    paper.append(fold)
  }
  for (const [key, label] of [
    ["blockedBy", "Blocked by"], ["blocks", "Blocks"], ["relatedTo", "Related tickets"],
  ]) {
    section(label, ticket.relations?.[key], item => ticketLink(item.id, item.title), true)
  }
  section("Decisions", ticket.decisions, decision, true)
  section("Attachments", ticket.attachments, attachment)
  section("Documents", ticket.documents, item => {
    const entry = el("div", "entry")
    entry.append(el("strong", "", item.title), el("div", "prose", item.content))
    return entry
  })
  section("Comments", ticket.comments, discussion, true)
  section("Status history", ticket.stateHistory, history)
  detail.replaceChildren(paper)
}
