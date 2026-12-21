import { decisionsBase, project, linearBase } from "./site.mjs"
import { renderMarkdown } from "./markdown.mjs"

export const COLORS = ["pine", "teal", "amber", "indigo", "coral", "plum", "sage", "slate"]
export const STATUSES = [
  "Triage", "Backlog", "Todo", "Dispatched", "Fixed", "Ready for QA",
  "Awaiting Deployment", "Deployed", "Done", "Canceled", "Duplicate",
]
export const PRIORITIES = ["None", "Urgent", "High", "Medium", "Low"]

export function priorityValue(raw) {
  if (raw == null || raw === "") return 0
  if (typeof raw === "object") {
    if (raw.value != null && raw.value !== "") return priorityValue(raw.value)
    if (raw.name != null && raw.name !== "") return priorityValue(raw.name)
    return 0
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 0 && raw < PRIORITIES.length ? raw : 0
  }
  const str = String(raw).trim()
  if (!str) return 0
  const byName = PRIORITIES.findIndex(p => p.toLowerCase() === str.toLowerCase())
  if (byName >= 0) return byName
  const num = Number(str)
  return Number.isInteger(num) && num >= 0 && num < PRIORITIES.length ? num : 0
}

function name(value) {
  return String(value?.name ?? value?.displayName ?? value?.value ?? value ?? "")
}

function colorClass(color) {
  return COLORS.includes(color) ? "color-" + color : "color-slate"
}

function el(tag, className = "", value) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (value != null) node.textContent = name(value)
  return node
}

function icon(path, className = "") {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 20 20")
  svg.setAttribute("aria-hidden", "true")
  if (className) svg.setAttribute("class", className)
  const stroke = document.createElementNS(ns, "path")
  stroke.setAttribute("d", path)
  svg.append(stroke)
  return svg
}

function folderIcon(color) {
  return icon("M3 5.5A1.5 1.5 0 0 1 4.5 4h4l1.5 2h5.5A1.5 1.5 0 0 1 17 7.5v7A1.5 1.5 0 0 1 15.5 16h-11A1.5 1.5 0 0 1 3 14.5z",
    "folder-icon " + colorClass(color))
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
const utcDay = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" })

function date(value, short = false) {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return el("span")
  const node = el("time", "", (short ? shortDate : longDate).format(time))
  node.dateTime = new Date(time).toISOString()
  node.title = longDate.format(time)
  return node
}

function formatRange(startsAt, endsAt) {
  const start = Date.parse(startsAt + "T00:00:00Z")
  const end = Date.parse(endsAt + "T00:00:00Z")
  if (!Number.isFinite(start) || !Number.isFinite(end)) return `${startsAt} – ${endsAt}`
  return `${utcDay.format(start)} – ${utcDay.format(end)}`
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

export function renderCycles(cycles, activeCycleId) {
  const nav = document.getElementById("cycles-nav")
  if (!cycles.length) {
    nav.replaceChildren(el("p", "org-empty", "No cycles yet"))
    return
  }
  const items = cycles.map(cycle => {
    const button = el("button", "lane")
    button.dataset.cycle = cycle.id
    button.setAttribute("aria-pressed", String(cycle.id === activeCycleId))
    button.title = `${cycle.name} · ${cycle.status} (${formatRange(cycle.startsAt, cycle.endsAt)})`
    const dot = el("span", "cycle-dot " + cycle.status)
    const label = el("span", "lane-name", cycle.name)
    const stat = el("span", "cycle-pct", `${cycle.completed}/${cycle.total}`)
    button.append(dot, label, stat)
    return button
  })
  nav.replaceChildren(...items)
}

export function renderFolders(folders, activeFolderId) {
  const nav = document.getElementById("folders-nav")
  if (!folders.length) {
    nav.replaceChildren(el("p", "org-empty", "No folders yet"))
    return
  }
  const items = folders.map(folder => {
    const button = el("button", "lane")
    button.dataset.folder = folder.id
    button.setAttribute("aria-pressed", String(folder.id === activeFolderId))
    button.append(folderIcon(folder.color), el("span", "lane-name", folder.name), el("span", "total", folder.count))
    return button
  })
  nav.replaceChildren(...items)
}

export function renderTags(tags, selectedTags) {
  const nav = document.getElementById("tags-nav")
  const datalist = document.getElementById("tag-suggestions")
  datalist.replaceChildren(...tags.map(tag => {
    const option = document.createElement("option")
    option.value = tag.name
    return option
  }))
  if (!tags.length) {
    nav.replaceChildren(el("p", "org-empty", "No tags yet"))
    return
  }
  const active = new Set(selectedTags.map(t => t.toLowerCase()))
  const pills = tags.map(tag => {
    const button = el("button", "tag-pill " + colorClass(tag.color))
    button.dataset.filterTag = tag.name
    button.setAttribute("aria-pressed", String(active.has(tag.name.toLowerCase())))
    button.append(el("span", "tag-dot"), el("span", "tag-label", tag.name), el("span", "total", tag.count))
    return button
  })
  nav.replaceChildren(...pills)
}

function ticketCountLabel(count) {
  return count === 1 ? "1 ticket" : `${count} tickets`
}

function tagSourceLabel(tag) {
  if (tag.source === "both") return "Linear + Custom"
  if (tag.source === "linear") return "Linear"
  return "Custom"
}

export function renderContextBar({ cycle, folder, tag, editable, cycleCount }) {
  const bar = document.getElementById("context-bar")
  if (!cycle && !folder && !tag) {
    bar.hidden = true
    bar.replaceChildren()
    return
  }
  bar.hidden = false
  const parts = []
  if (cycle) {
    const top = el("div", "context-top")
    top.append(
      el("span", "context-badge " + cycle.status, cycle.status),
      el("span", "context-dates", `#${cycle.number} · ${formatRange(cycle.startsAt, cycle.endsAt)}`),
    )
    if (editable) {
      const actions = el("div", "context-actions")
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.dataset.editCycle = cycle.id
      actions.append(editBtn)
      if (cycleCount > 1) {
        const rollBtn = el("button", "mini-btn", "Roll over")
        rollBtn.dataset.rolloverCycle = cycle.id
        actions.append(rollBtn)
      }
      const delBtn = el("button", "mini-btn danger", "Delete")
      delBtn.dataset.deleteCycle = cycle.id
      actions.append(delBtn)
      top.append(actions)
    }
    parts.push(top)
    if (cycle.description) parts.push(el("p", "context-desc", cycle.description))
    if (cycle.status === "completed" && cycle.incomplete > 0) {
      parts.push(el("p", "context-desc",
        `${cycle.incomplete} incomplete ticket(s) will roll into the next cycle automatically once one is scheduled.`))
    }
    const progress = el("div", "context-progress")
    const track = el("div", "progress-track")
    const fill = el("div", "progress-fill")
    fill.style.width = cycle.percent + "%"
    track.append(fill)
    progress.append(track, el("span", "", `${cycle.completed}/${cycle.total} done (${cycle.percent}%)`))
    parts.push(progress)
  }
  if (folder) {
    const top = el("div", "context-top")
    top.append(folderIcon(folder.color), el("strong", "", folder.name))
    if (editable) {
      const actions = el("div", "context-actions")
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.dataset.editFolder = folder.id
      const delBtn = el("button", "mini-btn danger", "Delete")
      delBtn.dataset.deleteFolder = folder.id
      actions.append(editBtn, delBtn)
      top.append(actions)
    }
    parts.push(top)
    if (folder.description) parts.push(el("p", "context-desc", folder.description))
  }
  if (tag) {
    const top = el("div", "context-top")
    const pill = el("span", "tag-chip " + colorClass(tag.color))
    pill.append(el("span", "badge-dot"), "#" + tag.name)
    top.append(
      pill,
      el("span", "source-badge", tagSourceLabel(tag)),
      el("span", "context-dates", ticketCountLabel(tag.count)),
    )
    if (editable) {
      const actions = el("div", "context-actions")
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.dataset.editTag = tag.name
      actions.append(editBtn)
      if (tag.source === "custom" || tag.source === "both" || tag.defined) {
        const label = tag.source === "custom" ? "Delete"
          : tag.source === "both" ? "Remove custom" : "Reset color"
        const delBtn = el("button", "mini-btn danger", label)
        delBtn.dataset.deleteTag = tag.name
        actions.append(delBtn)
      }
      top.append(actions)
    }
    parts.push(top)
  }
  bar.replaceChildren(...parts)
}

export function renderManagePanel({ tab, cycles, folders, tags, filter = "", confirmKey = "" }) {
  const tabLabels = [
    ["tab-cycles", "cycles", `Cycles (${cycles.length})`],
    ["tab-folders", "folders", `Folders (${folders.length})`],
    ["tab-tags", "tags", `Tags (${tags.length})`],
  ]
  for (const [id, key, text] of tabLabels) {
    const btn = document.getElementById(id)
    btn.textContent = text
    btn.setAttribute("aria-selected", String(tab === key))
  }

  const filterInput = document.getElementById("manage-filter")
  const newBtn = document.getElementById("manage-new")
  const hint = document.getElementById("manage-hint")
  const list = document.getElementById("manage-list")

  filterInput.hidden = tab !== "tags"
  if (tab === "cycles") {
    newBtn.textContent = "New cycle"
    newBtn.dataset.manageNew = "cycle"
    hint.textContent = "Incomplete tickets in expired cycles automatically roll into the next active or upcoming cycle."
    hint.hidden = false
    if (!cycles.length) {
      list.replaceChildren(el("p", "manage-empty", "No cycles yet. Create your first cycle to plan work in timeboxes."))
      return
    }
    const items = cycles.map(cycle => {
      const row = el("div", "manage-item")
      const main = el("div", "manage-item-main")
      const titleRow = el("div", "manage-item-title")
      titleRow.append(
        el("span", "cycle-dot " + cycle.status),
        el("strong", "", `#${cycle.number} ${cycle.name}`),
        el("span", "context-badge " + cycle.status, cycle.status),
      )
      const meta = [
        formatRange(cycle.startsAt, cycle.endsAt),
        `${cycle.completed}/${cycle.total} done (${cycle.percent}%)`,
      ]
      if (cycle.status === "completed" && cycle.incomplete > 0) {
        meta.push(`${cycle.incomplete} open awaiting next cycle`)
      }
      main.append(titleRow, el("div", "manage-item-meta", meta.join(" · ")))
      if (cycle.description) main.append(el("div", "manage-item-desc", cycle.description))

      const actions = el("div", "manage-item-actions")
      const filterBtn = el("button", "mini-btn", "View")
      filterBtn.type = "button"
      filterBtn.dataset.manageFilterCycle = cycle.id
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.type = "button"
      editBtn.dataset.editCycle = cycle.id
      actions.append(filterBtn, editBtn)
      if (cycles.length > 1) {
        const rollBtn = el("button", "mini-btn", "Roll over")
        rollBtn.type = "button"
        rollBtn.dataset.rolloverCycle = cycle.id
        actions.append(rollBtn)
      }
      const key = "cycle:" + cycle.id
      const confirming = confirmKey === key
      const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
        confirming ? "Confirm delete" : "Delete")
      delBtn.type = "button"
      delBtn.dataset.manageDeleteCycle = cycle.id
      actions.append(delBtn)

      row.append(main, actions)
      return row
    })
    list.replaceChildren(...items)
    return
  }

  if (tab === "folders") {
    newBtn.textContent = "New folder"
    newBtn.dataset.manageNew = "folder"
    hint.textContent = "Each ticket can belong to one folder. Deleting a folder unassigns its tickets without deleting them."
    hint.hidden = false
    if (!folders.length) {
      list.replaceChildren(el("p", "manage-empty", "No folders yet. Create folders to group tickets by theme or area."))
      return
    }
    const items = folders.map(folder => {
      const row = el("div", "manage-item")
      const main = el("div", "manage-item-main")
      const titleRow = el("div", "manage-item-title")
      titleRow.append(
        folderIcon(folder.color),
        el("strong", "", folder.name),
        el("span", "manage-item-count", ticketCountLabel(folder.count)),
      )
      main.append(titleRow)
      if (folder.description) main.append(el("div", "manage-item-desc", folder.description))

      const actions = el("div", "manage-item-actions")
      const filterBtn = el("button", "mini-btn", "View")
      filterBtn.type = "button"
      filterBtn.dataset.manageFilterFolder = folder.id
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.type = "button"
      editBtn.dataset.editFolder = folder.id
      const key = "folder:" + folder.id
      const confirming = confirmKey === key
      const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
        confirming ? "Confirm delete" : "Delete")
      delBtn.type = "button"
      delBtn.dataset.manageDeleteFolder = folder.id
      actions.append(filterBtn, editBtn, delBtn)

      row.append(main, actions)
      return row
    })
    list.replaceChildren(...items)
    return
  }

  newBtn.textContent = "New tag"
  newBtn.dataset.manageNew = "tag"
  hint.textContent = "Custom tags can be renamed, recolored or deleted. Linear labels stay synced from Linear and can be recolored here."
  hint.hidden = false
  const needle = filter.trim().toLowerCase()
  const visible = needle ? tags.filter(t => t.name.toLowerCase().includes(needle)) : tags
  if (!visible.length) {
    list.replaceChildren(el("p", "manage-empty",
      tags.length ? "No tags match your filter." : "No tags yet. Create a custom tag to start labeling tickets."))
    return
  }
  const items = visible.map(tag => {
    const row = el("div", "manage-item")
    const main = el("div", "manage-item-main")
    const titleRow = el("div", "manage-item-title")
    const pill = el("span", "tag-chip " + colorClass(tag.color))
    pill.append(el("span", "badge-dot"), "#" + tag.name)
    titleRow.append(
      pill,
      el("span", "source-badge", tagSourceLabel(tag)),
      el("span", "manage-item-count", ticketCountLabel(tag.count)),
    )
    main.append(titleRow)

    const actions = el("div", "manage-item-actions")
    const filterBtn = el("button", "mini-btn", "Filter")
    filterBtn.type = "button"
    filterBtn.dataset.manageFilterTag = tag.name
    const editBtn = el("button", "mini-btn", "Edit")
    editBtn.type = "button"
    editBtn.dataset.editTag = tag.name
    actions.append(filterBtn, editBtn)

    if (tag.source === "custom" || tag.source === "both" || tag.defined) {
      const key = "tag:" + tag.name.toLowerCase()
      const confirming = confirmKey === key
      const defaultLabel = tag.source === "custom" ? "Delete"
        : tag.source === "both" ? "Remove custom" : "Reset color"
      const confirmLabel = tag.source === "linear" ? "Confirm reset" : "Confirm delete"
      const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
        confirming ? confirmLabel : defaultLabel)
      delBtn.type = "button"
      delBtn.dataset.manageDeleteTag = tag.name
      actions.append(delBtn)
    }

    row.append(main, actions)
    return row
  })
  list.replaceChildren(...items)
}

export function renderFilterBar({ cycle, folder, cycleId, folderId, selectedTags, tagMode }) {
  const bar = document.getElementById("filter-bar")
  const hasFilters = !!(cycleId || folderId || selectedTags.length)
  bar.hidden = !hasFilters
  if (!hasFilters) {
    bar.replaceChildren()
    return
  }
  const nodes = []
  if (cycleId) {
    const chip = el("button", "filter-chip", `Cycle: ${cycle ? cycle.name : "None"} ×`)
    chip.dataset.clearCycle = "true"
    nodes.push(chip)
  }
  if (folderId) {
    const chip = el("button", "filter-chip", `Folder: ${folder ? folder.name : "None"} ×`)
    chip.dataset.clearFolder = "true"
    nodes.push(chip)
  }
  for (const tag of selectedTags) {
    const chip = el("button", "filter-chip", `#${tag} ×`)
    chip.dataset.filterTag = tag
    nodes.push(chip)
  }
  if (selectedTags.length >= 2) {
    const toggle = el("button", "filter-mode",
      tagMode === "any" ? "Match: Any tag" : "Match: All tags")
    toggle.dataset.toggleTagMode = "true"
    nodes.push(toggle)
  }
  const clear = el("button", "filter-clear", "Clear filters")
  clear.dataset.clearFilters = "true"
  nodes.push(clear)
  bar.replaceChildren(...nodes)
}

export function renderSwatches(containerId, selected) {
  const container = document.getElementById(containerId)
  container.replaceChildren(...COLORS.map(color => {
    const btn = el("button", "swatch-btn " + colorClass(color))
    btn.type = "button"
    btn.dataset.swatch = color
    btn.setAttribute("aria-label", color)
    btn.setAttribute("aria-pressed", String(color === selected))
    return btn
  }))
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
    if (row.source === "leisure") header.append(el("span", "local-badge", "Leisure"))
    if (row.archivedAt) header.append(el("span", "archived", "Archived"))
    header.append(date(row.updatedAt, true))
    const info = el("span", "row meta")
    info.append(el("span", "", row.status), el("span", "owner", name(row.assignee) || "Unassigned"))
    button.append(header, el("span", "subject", row.title), info)

    const badges = []
    if (row.cycleNumber != null) {
      badges.push(el("span", "badge-chip cycle-chip", `C${row.cycleNumber}`))
    }
    if (row.folderName) {
      const chip = el("span", "badge-chip " + colorClass(row.folderColor))
      chip.append(el("span", "badge-dot"), row.folderName)
      badges.push(chip)
    }
    const rowTags = row.tags ?? []
    for (const tag of rowTags.slice(0, 3)) {
      const chip = el("span", "badge-chip " + colorClass(tag.color))
      chip.append(el("span", "badge-dot"), tag.name)
      badges.push(chip)
    }
    if (rowTags.length > 3) {
      badges.push(el("span", "badge-chip", `+${rowTags.length - 3}`))
    }
    if (badges.length) {
      const strip = el("span", "row-badges")
      strip.append(...badges)
      button.append(strip)
    }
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

function properties(ticket, { cycles = [], folders = [], editable = false } = {}) {
  const props = el("dl")
  function add(label, ...contents) {
    const value = el("dd")
    value.append(...contents)
    props.append(el("dt", "", label), value)
  }
  const priorityNum = priorityValue(ticket.priority)
  if (editable) {
    const statusSelect = el("select", "prop-select")
    statusSelect.setAttribute("aria-label", "Status")
    statusSelect.dataset.setStatus = ticket.id
    for (const s of STATUSES) {
      const opt = document.createElement("option")
      opt.value = s
      opt.textContent = s
      if (s === name(ticket.status)) opt.selected = true
      statusSelect.append(opt)
    }
    add("Status", marker(ticket.status), statusSelect)

    const prioSelect = el("select", "prop-select")
    prioSelect.setAttribute("aria-label", "Priority")
    prioSelect.dataset.setPriority = ticket.id
    PRIORITIES.forEach((label, idx) => {
      const opt = document.createElement("option")
      opt.value = String(idx)
      opt.textContent = label
      if (idx === priorityNum) opt.selected = true
      prioSelect.append(opt)
    })
    add("Priority", prioSelect)
  } else {
    add("Status", marker(ticket.status), name(ticket.status))
    add("Priority", PRIORITIES[priorityNum])
  }
  add("Assignee", name(ticket.assignee) || "Unassigned")

  // Cycle property
  if (editable) {
    const select = el("select", "prop-select")
    select.setAttribute("aria-label", "Cycle")
    select.dataset.assignCycle = ticket.id
    const none = document.createElement("option")
    none.value = ""
    none.textContent = "No cycle"
    select.append(none)
    for (const c of cycles) {
      const opt = document.createElement("option")
      opt.value = c.id
      opt.textContent = `#${c.number} ${c.name} (${c.status})`
      if (ticket.cycle?.id === c.id) opt.selected = true
      select.append(opt)
    }
    const items = [select]
    if (ticket.cycle) {
      const jump = el("button", "prop-link", "Filter")
      jump.type = "button"
      jump.dataset.cycle = ticket.cycle.id
      items.push(jump)
    }
    add("Cycle", ...items)
  } else if (ticket.cycle) {
    const badge = el("span", "label", `#${ticket.cycle.number} ${ticket.cycle.name}`)
    add("Cycle", badge)
  }

  // Folder property
  if (editable) {
    const select = el("select", "prop-select")
    select.setAttribute("aria-label", "Folder")
    select.dataset.assignFolder = ticket.id
    const none = document.createElement("option")
    none.value = ""
    none.textContent = "No folder"
    select.append(none)
    for (const f of folders) {
      const opt = document.createElement("option")
      opt.value = f.id
      opt.textContent = f.name
      if (ticket.folder?.id === f.id) opt.selected = true
      select.append(opt)
    }
    const items = []
    if (ticket.folder) items.push(folderIcon(ticket.folder.color))
    items.push(select)
    if (ticket.folder) {
      const jump = el("button", "prop-link", "Filter")
      jump.type = "button"
      jump.dataset.folder = ticket.folder.id
      items.push(jump)
    }
    add("Folder", ...items)
  } else if (ticket.folder) {
    add("Folder", folderIcon(ticket.folder.color), el("span", "", ticket.folder.name))
  }

  if (ticket.project) add("Project", name(ticket.project))

  // Unified Tags property (Linear labels + custom Leisure tags)
  const tagList = ticket.tags ?? (ticket.labels ?? []).map(label => ({
    name: label, color: "slate", source: "linear",
  }))
  if (tagList.length || editable) {
    const chips = tagList.map(tag => {
      const chip = el("span", "tag-chip " + colorClass(tag.color))
      const filterBtn = el("button", "tag-chip-btn")
      filterBtn.type = "button"
      filterBtn.dataset.filterTag = tag.name
      if (tag.source === "linear") filterBtn.title = "Synced from Linear"
      filterBtn.append(el("span", "badge-dot"), tag.name)
      chip.append(filterBtn)
      if (editable) {
        const remove = el("button", "tag-remove", "×")
        remove.type = "button"
        remove.dataset.removeTag = tag.name
        remove.dataset.ticketId = ticket.id
        remove.title = "Remove tag " + tag.name
        remove.setAttribute("aria-label", "Remove tag " + tag.name)
        chip.append(remove)
      }
      return chip
    })
    if (editable) {
      const form = el("form", "tag-add-form")
      form.dataset.addTagForm = ticket.id
      const input = el("input", "tag-input")
      input.setAttribute("list", "tag-suggestions")
      input.setAttribute("aria-label", "Add tag")
      input.placeholder = "Add tag…"
      input.maxLength = 48
      input.autocomplete = "off"
      const btn = el("button", "tag-add-btn", "Add")
      btn.type = "submit"
      form.append(input, btn)
      chips.push(form)
    }
    add("Tags", ...chips)
  }

  if (ticket.parentId) add("Parent", ticketLink(ticket.parentId))
  const duplicate = ticket.relations?.duplicateOf
  if (duplicate) add("Duplicate of", ticketLink(duplicate.id, duplicate.title))
  if (ticket.gitBranchName) add("Branch", el("code", "", ticket.gitBranchName))
  if (ticket.createdAt) add("Created", date(ticket.createdAt))
  if (ticket.updatedAt) add("Updated", date(ticket.updatedAt))
  if (ticket.archivedAt) add("Archived", date(ticket.archivedAt))
  return props
}

function prose(className, text, emptyText = "") {
  const box = el("div", className)
  const content = typeof text === "string" ? text : name(text)
  if (content.trim()) {
    box.append(renderMarkdown(content))
  } else if (emptyText) {
    box.classList.add("empty-prose")
    box.textContent = emptyText
  }
  return box
}

function discussion(comment) {
  const post = el("div", "entry")
  const line = el("div", "row")
  line.append(el("strong", "", name(comment.author) || "Unknown author"), date(comment.createdAt))
  post.append(line, prose("prose", comment.body))
  return post
}

function history(entry) {
  const line = el("div", "row entry")
  line.append(marker(entry.state), el("strong", "", entry.state), date(entry.startedAt))
  if (entry.endedAt) line.append("–", date(entry.endedAt))
  return line
}

export function renderDetail(ticket, context = {}) {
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
  const isLocal = ticket.source === "leisure"
  const header = el("div", "row byline")
  header.append(el("span", "number", ticket.id))
  if (isLocal) header.append(el("span", "local-badge", "Leisure"))
  if (ticket.archivedAt) header.append(el("span", "archived", "Archived"))
  if (context.editable) {
    const actions = el("div", "byline-actions")
    const editBtn = el("button", "mini-btn", "Edit")
    editBtn.type = "button"
    editBtn.dataset.editTicket = ticket.id
    const archiveBtn = el("button", "mini-btn", ticket.archivedAt ? "Unarchive" : "Archive")
    archiveBtn.type = "button"
    archiveBtn.dataset.toggleArchiveTicket = ticket.id
    archiveBtn.dataset.archived = String(!!ticket.archivedAt)
    actions.append(editBtn, archiveBtn)
    if (isLocal) {
      const confirming = context.confirmDeleteTicket === ticket.id
      const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
        confirming ? "Confirm delete" : "Delete")
      delBtn.type = "button"
      delBtn.dataset.deleteTicket = ticket.id
      actions.append(delBtn)
    }
    header.append(actions)
  }
  if (!isLocal && ticketId.test(ticket.id)) {
    header.append(external("Open in Linear", linearBase + ticket.id))
  }
  paper.append(header, el("h2", "", ticket.title), properties(ticket, context),
    prose("prose description", ticket.description, "No description."))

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
    entry.append(el("strong", "", item.title), prose("prose", item.content))
    return entry
  })
  if (context.editable) {
    const fold = el("details")
    fold.open = true
    const comments = ticket.comments ?? []
    const summary = el("summary", "", "Comments")
    summary.append(el("span", "total", comments.length))
    fold.append(summary, ...comments.map(discussion))
    const form = el("form", "comment-form")
    form.dataset.addCommentForm = ticket.id
    const textarea = el("textarea", "comment-input")
    textarea.rows = 3
    textarea.maxLength = 16000
    textarea.placeholder = "Add a comment in Markdown…"
    textarea.setAttribute("aria-label", "Add comment")
    const submit = el("button", "mini-btn comment-submit", "Post comment")
    submit.type = "submit"
    form.append(textarea, submit)
    fold.append(form)
    paper.append(fold)
  } else {
    section("Comments", ticket.comments, discussion, true)
  }
  section("Status history", ticket.stateHistory, history)
  detail.replaceChildren(paper)
}
