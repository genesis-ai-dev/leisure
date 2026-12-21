import { decisionsBase, project, linearBase } from "./site.mjs"
import { renderMarkdown } from "./markdown.mjs"

export const COLORS = ["pine", "teal", "amber", "indigo", "coral", "plum", "sage", "slate"]
export const DEFAULT_STATUSES = [
  { id: "default-triage", name: "Triage", category: "triage", color: "slate", position: 0 },
  { id: "default-backlog", name: "Backlog", category: "backlog", color: "slate", position: 1 },
  { id: "default-todo", name: "Todo", category: "todo", color: "slate", position: 2 },
  { id: "default-dispatched", name: "Dispatched", category: "in_progress", color: "amber", position: 3 },
  { id: "default-fixed", name: "Fixed", category: "in_progress", color: "plum", position: 4 },
  { id: "default-ready-for-qa", name: "Ready for QA", category: "in_progress", color: "plum", position: 5 },
  { id: "default-awaiting-deployment", name: "Awaiting Deployment", category: "in_progress", color: "teal", position: 6 },
  { id: "default-deployed", name: "Deployed", category: "done", color: "pine", position: 7 },
  { id: "default-done", name: "Done", category: "done", color: "pine", position: 8 },
  { id: "default-canceled", name: "Canceled", category: "canceled", color: "slate", position: 9 },
  { id: "default-duplicate", name: "Duplicate", category: "canceled", color: "slate", position: 10 },
]
export const STATUSES = DEFAULT_STATUSES.map(s => s.name)
export const STATUS_CATEGORY_LABELS = {
  triage: "Triage",
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  done: "Done",
  canceled: "Canceled",
}
export const PRIORITIES = ["None", "Urgent", "High", "Medium", "Low"]
const SAFE_DATA_AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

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

function priorityIcon(num) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("class", `prio-icon prio-${num}`)
  if (num === 1) {
    const rect = document.createElementNS(ns, "rect")
    rect.setAttribute("x", "2")
    rect.setAttribute("y", "2")
    rect.setAttribute("width", "12")
    rect.setAttribute("height", "12")
    rect.setAttribute("rx", "3")
    rect.setAttribute("class", "prio-urgent-bg")
    const mark = document.createElementNS(ns, "path")
    mark.setAttribute("d", "M8 4.8v3.8M8 11.2h.01")
    mark.setAttribute("class", "prio-urgent-fg")
    svg.append(rect, mark)
    return svg
  }
  if (num === 0) {
    const dashes = document.createElementNS(ns, "path")
    dashes.setAttribute("d", "M2.5 8h2.5M6.75 8h2.5M11 8h2.5")
    svg.append(dashes)
    return svg
  }
  const active = num === 2 ? 3 : num === 3 ? 2 : 1
  const bars = [
    [3, 10, 2.4, 3.5],
    [6.8, 6.8, 2.4, 6.7],
    [10.6, 3.5, 2.4, 10],
  ]
  bars.forEach(([x, y, w, h], idx) => {
    const bar = document.createElementNS(ns, "rect")
    bar.setAttribute("x", String(x))
    bar.setAttribute("y", String(y))
    bar.setAttribute("width", String(w))
    bar.setAttribute("height", String(h))
    bar.setAttribute("rx", "0.9")
    bar.setAttribute("class", idx < active ? "prio-bar-on" : "prio-bar-off")
    svg.append(bar)
  })
  return svg
}

function unassignedIcon() {
  return icon("M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6m-5.5 6.5a5.5 5.5 0 0 1 11 0", "prop-empty-icon")
}

function cyclePillIcon(cycle) {
  if (cycle) return el("span", "cycle-dot " + cycle.status)
  return el("span", "cycle-dot is-empty")
}

function chevronIcon() {
  return icon("m6 8 4 4 4-4", "prop-pill-chevron")
}

function checkIcon() {
  return icon("m4.5 10.5 3.5 3.5 7.5-8", "prop-option-check")
}

function propDropdown({
  field, ticketId, ariaLabel, iconNode, label, value, options, empty = false,
}) {
  const wrap = el("div", "prop-dropdown")
  wrap.dataset.propDropdown = field
  wrap.dataset.ticketId = ticketId

  const trigger = el("button", "prop-pill" + (empty ? " is-empty" : ""))
  trigger.type = "button"
  trigger.setAttribute("aria-haspopup", "listbox")
  trigger.setAttribute("aria-expanded", "false")
  trigger.setAttribute("aria-label", ariaLabel)
  trigger.dataset.propTrigger = field
  trigger.dataset.value = value ?? ""
  if (iconNode) {
    const iconWrap = el("span", "prop-pill-icon")
    iconWrap.append(iconNode)
    trigger.append(iconWrap)
  }
  trigger.append(el("span", "prop-pill-text", label), chevronIcon())

  const menu = el("div", "prop-menu")
  menu.setAttribute("role", "listbox")
  menu.setAttribute("aria-label", ariaLabel)
  menu.hidden = true

  for (const opt of options) {
    const item = el("button", "prop-option" + (opt.empty ? " is-empty" : ""))
    item.type = "button"
    item.setAttribute("role", "option")
    item.setAttribute("aria-selected", String(Boolean(opt.selected)))
    item.dataset.propField = field
    item.dataset.ticketId = ticketId
    item.dataset.value = opt.value
    if (opt.iconNode) {
      const iWrap = el("span", "prop-option-icon")
      iWrap.append(opt.iconNode)
      item.append(iWrap)
    }
    item.append(el("span", "prop-option-label", opt.label))
    if (opt.meta) item.append(el("span", "prop-option-meta", opt.meta))
    item.append(checkIcon())
    menu.append(item)
  }

  wrap.append(trigger, menu)
  return wrap
}

function findStatusMeta(statusName, statuses = []) {
  const key = name(statusName).toLowerCase()
  return (statuses ?? []).find(s => s.name.toLowerCase() === key)
    ?? DEFAULT_STATUSES.find(s => s.name.toLowerCase() === key)
    ?? null
}

function marker(status, statuses = []) {
  const label = name(status)
  if (label === "All tickets") return icon("M3 5h14v12H3zM6 2h8M6 9h8M6 13h5")
  if (label === "Archived") return icon("M2 3h16v4H2zM4 7v10h12V7M8 10h4")
  const meta = findStatusMeta(label, statuses)
  const cls = colorClass(meta?.color ?? "slate")
  switch (meta?.category) {
    case "triage": return icon("M3 12 6 4h8l3 8v4H3zm0 0h5l1 2h2l1-2h5", "status-icon " + cls)
    case "backlog": return el("span", "dot backlog " + cls)
    case "in_progress": return el("span", "dot in-progress " + cls)
    case "done": return el("span", "dot done " + cls)
    case "canceled": return icon("M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m5-2 4 4m0-4-4 4", "status-icon " + cls)
    case "todo":
    default: return el("span", "dot " + cls)
  }
}

export function findPerson(people = [], ref) {
  if (!ref) return null
  if (typeof ref === "object" && ref.username) return ref
  const raw = name(ref).trim()
  if (!raw) return null
  const stripped = raw.startsWith("@") && raw.length > 1 ? raw.slice(1).trim() : raw
  const key = stripped.toLowerCase()
  const rawKey = raw.toLowerCase()
  return (people ?? []).find(p =>
    p.username?.toLowerCase() === key ||
    (p.email && p.email.toLowerCase() === rawKey) ||
    (p.displayName && p.displayName.toLowerCase() === rawKey),
  ) ?? null
}

function safeAvatarUrl(raw) {
  if (typeof raw !== "string") return ""
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (SAFE_DATA_AVATAR_RE.test(trimmed)) return trimmed
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return parsed.href
  } catch { /* ignore */ }
  return ""
}

function initialsOf(label) {
  const clean = String(label ?? "").replace(/^@+/u, "").trim()
  if (!clean) return "?"
  const parts = clean.split(/[\s._-]+/u).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return clean.slice(0, 2).toUpperCase()
}

export function avatarNode(personOrRef, size = "sm", people = []) {
  const resolved = typeof personOrRef === "object" && personOrRef !== null
    ? personOrRef
    : findPerson(people, personOrRef)
  const label = resolved?.username || resolved?.displayName || name(personOrRef)
  const initials = initialsOf(label)
  const color = resolved?.color || "slate"
  const src = safeAvatarUrl(resolved?.avatar)
  const wrap = el("span", `avatar avatar-${size} ${colorClass(color)}`)
  wrap.setAttribute("aria-hidden", "true")
  if (src) {
    const fallback = el("span", "avatar-fallback", initials)
    const img = document.createElement("img")
    img.className = "avatar-img"
    img.src = src
    img.alt = ""
    img.loading = "lazy"
    img.onerror = () => img.remove()
    wrap.append(fallback, img)
  } else {
    wrap.textContent = initials
  }
  return wrap
}

export function renderAvatarPreview(containerId, person) {
  const box = document.getElementById(containerId)
  if (!box) return
  box.replaceChildren(avatarNode(person, "lg"))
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

export function renderLanes(lanes, active, statuses = []) {
  const buttons = lanes.map(({ name, count }) => {
    const button = el("button", "lane")
    button.dataset.lane = name
    button.setAttribute("aria-pressed", String(name === active))
    button.append(marker(name, statuses), el("span", "lane-name", name), el("span", "total", count))
    return button
  })
  document.getElementById("sidebar").replaceChildren(...buttons)
}

export function renderPeople(people, activeAssignee) {
  const nav = document.getElementById("people-nav")
  const datalist = document.getElementById("people-suggestions")
  if (datalist) {
    datalist.replaceChildren(...people.map(person => {
      const option = document.createElement("option")
      option.value = person.username
      if (person.displayName) option.label = `${person.username} (${person.displayName})`
      return option
    }))
  }
  if (!nav) return
  if (!people.length) {
    nav.replaceChildren(el("p", "org-empty", "No people yet"))
    return
  }
  const activeKey = String(activeAssignee ?? "").replace(/^@+/u, "").trim().toLowerCase()
  const items = people.map(person => {
    const button = el("button", "lane")
    button.dataset.person = person.username
    button.setAttribute("aria-pressed", String(person.username.toLowerCase() === activeKey))
    button.title = [person.username, person.displayName, person.email].filter(Boolean).join(" · ")
    button.append(
      avatarNode(person, "xs"),
      el("span", "lane-name", person.username),
      el("span", "total", person.count ?? 0),
    )
    return button
  })
  nav.replaceChildren(...items)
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

export function renderContextBar({ cycle, folder, tag, person, editable, cycleCount }) {
  const bar = document.getElementById("context-bar")
  if (!cycle && !folder && !tag && !person) {
    bar.hidden = true
    bar.replaceChildren()
    return
  }
  bar.hidden = false
  const parts = []
  if (person) {
    const top = el("div", "context-top")
    top.append(avatarNode(person, "md"), el("strong", "", person.username))
    if (person.displayName) top.append(el("span", "context-dates", person.displayName))
    if (person.email) top.append(el("span", "context-dates", person.email))
    top.append(el("span", "context-dates", ticketCountLabel(person.count ?? 0)))
    if (editable) {
      const actions = el("div", "context-actions")
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.type = "button"
      if (person.id) editBtn.dataset.editPersonId = person.id
      else editBtn.dataset.editPersonName = person.username
      actions.append(editBtn)
      if (person.id) {
        const delBtn = el("button", "mini-btn danger", "Delete")
        delBtn.type = "button"
        delBtn.dataset.deletePerson = person.id
        actions.append(delBtn)
      }
      top.append(actions)
    }
    parts.push(top)
  }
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

export function renderManagePanel({
  tab, statuses = [], people = [], cycles = [], folders = [], tags = [], filter = "", confirmKey = "",
}) {
  const tabLabels = [
    ["tab-statuses", "statuses", `Statuses (${statuses.length})`],
    ["tab-people", "people", `People (${people.length})`],
    ["tab-cycles", "cycles", `Cycles (${cycles.length})`],
    ["tab-folders", "folders", `Folders (${folders.length})`],
    ["tab-tags", "tags", `Tags (${tags.length})`],
  ]
  for (const [id, key, text] of tabLabels) {
    const btn = document.getElementById(id)
    if (!btn) continue
    btn.textContent = text
    btn.setAttribute("aria-selected", String(tab === key))
  }

  const filterInput = document.getElementById("manage-filter")
  const newBtn = document.getElementById("manage-new")
  const hint = document.getElementById("manage-hint")
  const list = document.getElementById("manage-list")

  filterInput.hidden = tab !== "tags" && tab !== "people"
  if (tab === "people") {
    filterInput.placeholder = "Filter people…"
    filterInput.setAttribute("aria-label", "Filter people")
  } else {
    filterInput.placeholder = "Filter tags…"
    filterInput.setAttribute("aria-label", "Filter tags")
  }

  if (tab === "statuses") {
    newBtn.textContent = "New status"
    newBtn.dataset.manageNew = "status"
    hint.textContent = "Add, rename, recolor, reorder, or remove workflow statuses. Category controls cycle progress and rollover."
    hint.hidden = false
    if (!statuses.length) {
      list.replaceChildren(el("p", "manage-empty", "No statuses configured."))
      return
    }
    const items = statuses.map((status, idx) => {
      const row = el("div", "manage-item")
      const main = el("div", "manage-item-main")
      const titleRow = el("div", "manage-item-title")
      titleRow.append(
        marker(status.name, statuses),
        el("strong", "", status.name),
        el("span", "source-badge", STATUS_CATEGORY_LABELS[status.category] || status.category),
        el("span", "manage-item-count", ticketCountLabel(status.count ?? 0)),
      )
      main.append(titleRow)

      const actions = el("div", "manage-item-actions")
      const upBtn = el("button", "mini-btn order-btn", "↑")
      upBtn.type = "button"
      upBtn.title = "Move up"
      upBtn.setAttribute("aria-label", `Move ${status.name} up`)
      upBtn.dataset.moveStatusUp = status.id
      upBtn.disabled = idx === 0
      const downBtn = el("button", "mini-btn order-btn", "↓")
      downBtn.type = "button"
      downBtn.title = "Move down"
      downBtn.setAttribute("aria-label", `Move ${status.name} down`)
      downBtn.dataset.moveStatusDown = status.id
      downBtn.disabled = idx === statuses.length - 1
      const filterBtn = el("button", "mini-btn", "View")
      filterBtn.type = "button"
      filterBtn.dataset.manageFilterStatus = status.name
      const editBtn = el("button", "mini-btn", "Edit")
      editBtn.type = "button"
      editBtn.dataset.editStatus = status.id
      const key = "status:" + status.id
      const confirming = confirmKey === key
      const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
        confirming ? "Confirm delete" : "Delete")
      delBtn.type = "button"
      delBtn.dataset.manageDeleteStatus = status.id
      delBtn.disabled = statuses.length <= 1
      actions.append(upBtn, downBtn, filterBtn, editBtn, delBtn)

      row.append(main, actions)
      return row
    })
    list.replaceChildren(...items)
    return
  }

  if (tab === "people") {
    newBtn.textContent = "New person"
    newBtn.dataset.manageNew = "person"
    hint.textContent = "Add teammates with a username and optional avatar picture so you can assign tickets cleanly."
    hint.hidden = false
    const needle = filter.trim().toLowerCase()
    const visible = needle
      ? people.filter(p =>
        p.username.toLowerCase().includes(needle) ||
        (p.displayName && p.displayName.toLowerCase().includes(needle)) ||
        (p.email && p.email.toLowerCase().includes(needle)))
      : people
    if (!visible.length) {
      list.replaceChildren(el("p", "manage-empty",
        people.length ? "No people match your filter." : "No people yet. Add someone to start assigning tickets."))
      return
    }
    const items = visible.map(person => {
      const row = el("div", "manage-item")
      const main = el("div", "manage-item-main")
      const titleRow = el("div", "manage-item-title")
      titleRow.append(
        avatarNode(person, "md"),
        el("strong", "", person.username),
        ...(person.defined ? [] : [el("span", "source-badge", "Unlisted")]),
        el("span", "manage-item-count", ticketCountLabel(person.count ?? 0)),
      )
      main.append(titleRow)
      const metaParts = [person.displayName, person.email].filter(Boolean)
      if (metaParts.length) main.append(el("div", "manage-item-meta", metaParts.join(" · ")))

      const actions = el("div", "manage-item-actions")
      const filterBtn = el("button", "mini-btn", "Filter")
      filterBtn.type = "button"
      filterBtn.dataset.manageFilterPerson = person.username
      const editBtn = el("button", "mini-btn", person.defined ? "Edit" : "Set up")
      editBtn.type = "button"
      if (person.id) editBtn.dataset.editPersonId = person.id
      else editBtn.dataset.editPersonName = person.username
      actions.append(filterBtn, editBtn)

      if (person.id) {
        const key = "person:" + person.id
        const confirming = confirmKey === key
        const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
          confirming ? "Confirm delete" : "Delete")
        delBtn.type = "button"
        delBtn.dataset.manageDeletePerson = person.id
        actions.append(delBtn)
      }

      row.append(main, actions)
      return row
    })
    list.replaceChildren(...items)
    return
  }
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

export function renderFilterBar({
  cycle, folder, cycleId, folderId, assignee = "", person = null, selectedTags, tagMode,
}) {
  const bar = document.getElementById("filter-bar")
  const hasFilters = !!(cycleId || folderId || assignee || selectedTags.length)
  bar.hidden = !hasFilters
  if (!hasFilters) {
    bar.replaceChildren()
    return
  }
  const nodes = []
  if (assignee) {
    const label = assignee === "none" ? "Unassigned" : (person?.username || assignee)
    const chip = el("button", "filter-chip", `Assignee: ${label} ×`)
    chip.dataset.clearAssignee = "true"
    nodes.push(chip)
  }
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

export function renderList(rows, selected, { statuses = [], people = [] } = {}) {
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
    header.append(marker(row.status, statuses), el("span", "number", row.id))
    if (row.source === "leisure") header.append(el("span", "local-badge", "Leisure"))
    if (row.archivedAt) header.append(el("span", "archived", "Archived"))
    header.append(date(row.updatedAt, true))
    const info = el("span", "row meta")
    const assignedPerson = row.assigneePerson ?? findPerson(people, row.assignee)
    const ownerLabel = assignedPerson?.username || name(row.assignee) || "Unassigned"
    const ownerPill = el("span", "owner-pill")
    if (assignedPerson || name(row.assignee)) {
      ownerPill.append(avatarNode(assignedPerson ?? row.assignee, "xs", people))
    }
    ownerPill.append(el("span", "lane-name", ownerLabel))
    info.append(el("span", "", row.status), ownerPill)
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

function properties(ticket, {
  statuses = [], people = [], cycles = [], folders = [], editable = false,
} = {}) {
  const props = el("dl")
  function add(label, ...contents) {
    const value = el("dd")
    value.append(...contents)
    props.append(el("dt", "", label), value)
  }
  const priorityNum = priorityValue(ticket.priority)
  const statusList = statuses.length ? statuses.map(s => s.name) : STATUSES
  const currentStatus = name(ticket.status)
  const statusOptions = statusList.includes(currentStatus) || !currentStatus
    ? statusList : [currentStatus, ...statusList]

  if (editable) {
    add("Status", propDropdown({
      field: "status",
      ticketId: ticket.id,
      ariaLabel: "Status",
      iconNode: marker(ticket.status, statuses),
      label: currentStatus,
      value: currentStatus,
      options: statusOptions.map(s => ({
        value: s,
        label: s,
        iconNode: marker(s, statuses),
        selected: s === currentStatus,
      })),
    }))

    add("Priority", propDropdown({
      field: "priority",
      ticketId: ticket.id,
      ariaLabel: "Priority",
      iconNode: priorityIcon(priorityNum),
      label: PRIORITIES[priorityNum],
      value: String(priorityNum),
      empty: priorityNum === 0,
      options: PRIORITIES.map((label, idx) => ({
        value: String(idx),
        label,
        iconNode: priorityIcon(idx),
        selected: idx === priorityNum,
        empty: idx === 0,
      })),
    }))
  } else {
    add("Status", marker(ticket.status, statuses), currentStatus)
    add("Priority", priorityIcon(priorityNum), PRIORITIES[priorityNum])
  }

  // Assignee property
  const assignedPerson = ticket.assigneePerson ?? findPerson(people, ticket.assignee)
  const assignedRaw = name(ticket.assignee).trim()
  const assignedValue = assignedPerson?.username || assignedRaw
  if (editable) {
    const seen = new Set()
    const assigneeOptions = [{
      value: "",
      label: "Unassigned",
      iconNode: unassignedIcon(),
      selected: !assignedValue,
      empty: true,
    }]
    for (const p of people) {
      const key = p.username.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      assigneeOptions.push({
        value: p.username,
        label: p.username,
        meta: p.displayName || "",
        iconNode: avatarNode(p, "xs", people),
        selected: Boolean(assignedValue && assignedValue.toLowerCase() === key),
      })
    }
    if (assignedValue && !seen.has(assignedValue.toLowerCase())) {
      assigneeOptions.push({
        value: assignedValue,
        label: assignedValue,
        iconNode: avatarNode(assignedPerson ?? assignedValue, "xs", people),
        selected: true,
      })
    }
    const items = [propDropdown({
      field: "assignee",
      ticketId: ticket.id,
      ariaLabel: "Assignee",
      iconNode: assignedValue ? avatarNode(assignedPerson ?? assignedValue, "xs", people) : unassignedIcon(),
      label: assignedValue || "Unassigned",
      value: assignedValue || "",
      empty: !assignedValue,
      options: assigneeOptions,
    })]
    if (assignedValue) {
      const jump = el("button", "prop-link", "Filter")
      jump.type = "button"
      jump.dataset.person = assignedValue
      items.push(jump)
    }
    add("Assignee", ...items)
  } else if (assignedValue) {
    add("Assignee", avatarNode(assignedPerson ?? assignedValue, "sm", people), el("span", "", assignedValue))
  } else {
    add("Assignee", "Unassigned")
  }

  // Cycle property
  if (editable) {
    const cycleOptions = [
      {
        value: "",
        label: "No cycle",
        iconNode: cyclePillIcon(null),
        selected: !ticket.cycle,
        empty: true,
      },
      ...cycles.map(c => ({
        value: c.id,
        label: `#${c.number} ${c.name}`,
        meta: c.status,
        iconNode: cyclePillIcon(c),
        selected: ticket.cycle?.id === c.id,
      })),
    ]
    const items = [propDropdown({
      field: "cycle",
      ticketId: ticket.id,
      ariaLabel: "Cycle",
      iconNode: cyclePillIcon(ticket.cycle),
      label: ticket.cycle ? `#${ticket.cycle.number} ${ticket.cycle.name}` : "No cycle",
      value: ticket.cycle?.id ?? "",
      empty: !ticket.cycle,
      options: cycleOptions,
    })]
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
    const folderOptions = [
      {
        value: "",
        label: "No folder",
        iconNode: folderIcon("slate"),
        selected: !ticket.folder,
        empty: true,
      },
      ...folders.map(f => ({
        value: f.id,
        label: f.name,
        iconNode: folderIcon(f.color),
        selected: ticket.folder?.id === f.id,
      })),
    ]
    const items = [propDropdown({
      field: "folder",
      ticketId: ticket.id,
      ariaLabel: "Folder",
      iconNode: folderIcon(ticket.folder ? ticket.folder.color : "slate"),
      label: ticket.folder ? ticket.folder.name : "No folder",
      value: ticket.folder?.id ?? "",
      empty: !ticket.folder,
      options: folderOptions,
    })]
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
      const plus = icon("M10 4.5v11M4.5 10h11", "tag-add-icon")
      const input = el("input", "tag-input")
      input.setAttribute("list", "tag-suggestions")
      input.setAttribute("aria-label", "Add tag")
      input.placeholder = "Add tag…"
      input.maxLength = 48
      input.autocomplete = "off"
      const btn = el("button", "tag-add-btn", "Add")
      btn.type = "submit"
      form.append(plus, input, btn)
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

function discussion(comment, people = []) {
  const post = el("div", "entry")
  const line = el("div", "row")
  const authorRaw = name(comment.author) || "Unknown author"
  const authorPerson = findPerson(people, authorRaw)
  const authorWrap = el("span", "comment-author")
  authorWrap.append(
    avatarNode(authorPerson ?? authorRaw, "sm", people),
    el("strong", "", authorPerson ? authorPerson.username : authorRaw),
  )
  line.append(authorWrap, date(comment.createdAt))
  post.append(line, prose("prose", comment.body))
  return post
}

function history(entry, statuses = []) {
  const line = el("div", "row entry")
  line.append(marker(entry.state, statuses), el("strong", "", entry.state), date(entry.startedAt))
  if (entry.endedAt) line.append("–", date(entry.endedAt))
  return line
}

function captureDetailState(detail, { clearCommentDraft = false, clearTagDraft = false } = {}) {
  const openSections = new Map()
  for (const node of detail.querySelectorAll("details[data-section]")) {
    openSections.set(node.dataset.section, node.open)
  }
  const commentBox = detail.querySelector("[data-add-comment-form] textarea")
  const tagBox = detail.querySelector("[data-add-tag-form] input")
  let focusKey = null
  const active = document.activeElement
  if (active && detail.contains(active)) {
    if (active.dataset?.propTrigger) {
      focusKey = { sel: `[data-prop-trigger="${active.dataset.propTrigger}"]` }
    } else if (active.dataset?.propField) {
      focusKey = { sel: `[data-prop-trigger="${active.dataset.propField}"]` }
    } else if (active === commentBox) {
      focusKey = { sel: "[data-add-comment-form] textarea", start: active.selectionStart, end: active.selectionEnd }
    } else if (active === tagBox) {
      focusKey = { sel: "[data-add-tag-form] input", start: active.selectionStart, end: active.selectionEnd }
    }
  }
  return {
    scrollTop: detail.scrollTop,
    openSections,
    commentDraft: clearCommentDraft ? "" : (commentBox?.value ?? ""),
    tagDraft: clearTagDraft ? "" : (tagBox?.value ?? ""),
    focusKey,
  }
}

export function renderDetail(ticket, context = {}) {
  const detail = document.getElementById("detail")
  const preserve = Boolean(context.preserveState && ticket)
  const snapshotState = preserve ? captureDetailState(detail, context) : null
  if (!preserve) detail.scrollTop = 0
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
  const statuses = context.statuses ?? []
  const people = context.people ?? []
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

  function section(sectionKey, title, rows, render, defaultOpen = false) {
    if (!rows?.length) return
    const fold = el("details")
    fold.dataset.section = sectionKey
    fold.open = snapshotState?.openSections.has(sectionKey)
      ? snapshotState.openSections.get(sectionKey) : defaultOpen
    const summary = el("summary", "", title)
    summary.append(el("span", "total", rows.length))
    fold.append(summary, ...rows.map(render))
    paper.append(fold)
  }
  for (const [key, label] of [
    ["blockedBy", "Blocked by"], ["blocks", "Blocks"], ["relatedTo", "Related tickets"],
  ]) {
    section(key, label, ticket.relations?.[key], item => ticketLink(item.id, item.title), true)
  }
  section("decisions", "Decisions", ticket.decisions, decision, true)
  section("attachments", "Attachments", ticket.attachments, attachment)
  section("documents", "Documents", ticket.documents, item => {
    const entry = el("div", "entry")
    entry.append(el("strong", "", item.title), prose("prose", item.content))
    return entry
  })
  if (context.editable) {
    const fold = el("details")
    fold.dataset.section = "comments"
    fold.open = snapshotState?.openSections.has("comments")
      ? snapshotState.openSections.get("comments") : true
    const comments = ticket.comments ?? []
    const summary = el("summary", "", "Comments")
    summary.append(el("span", "total", comments.length))
    fold.append(summary, ...comments.map(c => discussion(c, people)))
    const form = el("form", "comment-form")
    form.dataset.addCommentForm = ticket.id
    const textarea = el("textarea", "comment-input")
    textarea.rows = 3
    textarea.maxLength = 16000
    textarea.placeholder = "Add a comment in Markdown…"
    textarea.setAttribute("aria-label", "Add comment")
    if (snapshotState?.commentDraft) textarea.value = snapshotState.commentDraft
    const submit = el("button", "mini-btn comment-submit", "Post comment")
    submit.type = "submit"
    form.append(textarea, submit)
    fold.append(form)
    paper.append(fold)
  } else {
    section("comments", "Comments", ticket.comments, c => discussion(c, people), true)
  }
  section("history", "Status history", ticket.stateHistory, entry => history(entry, statuses))
  detail.replaceChildren(paper)
  if (snapshotState) {
    if (snapshotState.tagDraft) {
      const tagInput = detail.querySelector("[data-add-tag-form] input")
      if (tagInput) tagInput.value = snapshotState.tagDraft
    }
    detail.scrollTop = snapshotState.scrollTop
    if (snapshotState.focusKey) {
      const target = detail.querySelector(snapshotState.focusKey.sel)
      if (target) {
        target.focus({ preventScroll: true })
        if (typeof snapshotState.focusKey.start === "number" && typeof target.setSelectionRange === "function") {
          try {
            target.setSelectionRange(snapshotState.focusKey.start, snapshotState.focusKey.end)
          } catch { /* ignore */ }
        }
      }
    }
  }
}
