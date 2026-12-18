import { site } from "./site.mjs"
import { renderMarkdown } from "./markdown.mjs"
import {
  STATUSES, renderContextBar, renderCycles, renderDetail, renderFilterBar,
  renderFolders, renderLanes, renderList, renderManagePanel, renderSwatches, renderTags,
} from "./views.mjs"

const el = id => document.getElementById(id)
const search = el("search")
const dialog = el("signin")
const ticketDialog = el("ticket-dialog")
const cycleDialog = el("cycle-dialog")
const rolloverDialog = el("rollover-dialog")
const folderDialog = el("folder-dialog")
const tagDialog = el("tag-dialog")
const manageDialog = el("manage-dialog")
const hosted = location.origin === site
const key = !hosted && (location.hash.slice(1) || sessionStorage.getItem("launch"))
const sessions = hosted && typeof BroadcastChannel !== "undefined" ?
  new BroadcastChannel("leisure-session") : null
history.replaceState(null, "", "/")
if (key) sessionStorage.setItem("launch", key)

let lane = "All tickets", cycleId = "", folderId = "", selectedTags = [], tagMode = "all"
let cycles = [], folders = [], tags = [], editable = false
let rows = [], selected, currentTicket = null, digest
let listing = 0, reading = 0, account = hosted, signedIn = false, timer
let freshness, loadedQuery, idle
let folderColor = "pine", tagColor = "slate", rolloverFromId = ""
let manageTab = "cycles", manageTagFilter = "", confirmDeleteKey = "", confirmDeleteTicketId = ""

const ORG_BUTTON_IDS = [
  "new-ticket", "new-cycle", "new-folder", "new-tag",
  "manage-cycles", "manage-folders", "manage-tags",
]

async function api(path, data = {}) {
  const response = await fetch("/" + path, {
    method: "POST", credentials: hosted ? "same-origin" : "omit", redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(hosted ? {} : { Authorization: "Bearer " + key }),
    },
    body: JSON.stringify(data),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(String(response.status))
    error.detail = payload?.error || ""
    throw error
  }
  clearTimeout(idle)
  if (path !== "logout") idle = setTimeout(() => {
    if (hosted) return signIn()
    clear()
    sessionStorage.removeItem("launch")
    el("status").textContent = "Session expired. Run aq open again."
  }, 30 * 60000)
  return payload
}

function closeOrgDialogs() {
  for (const d of [ticketDialog, cycleDialog, rolloverDialog, folderDialog, tagDialog, manageDialog]) {
    if (d.open) d.close()
  }
  confirmDeleteKey = ""
  confirmDeleteTicketId = ""
}

function signIn(message = "") {
  clear()
  el("message").textContent = message
  if (!dialog.open) dialog.showModal()
}

function clear() {
  clearTimeout(idle)
  closeOrgDialogs()
  listing++
  reading++
  clearTimeout(timer)
  loadedQuery = undefined
  rows = []
  cycles = []
  folders = []
  tags = []
  editable = false
  selected = digest = freshness = null
  currentTicket = null
  confirmDeleteTicketId = ""
  signedIn = false
  lane = "All tickets"
  cycleId = ""
  folderId = ""
  selectedTags = []
  tagMode = "all"
  search.value = ""
  el("status").textContent = ""
  el("freshness").removeAttribute("title")
  el("heading").textContent = lane
  el("count").textContent = el("freshness").textContent = ""
  el("more").hidden = true
  el("account").textContent = "Sign in"
  for (const id of ORG_BUTTON_IDS) el(id).hidden = true
  document.body.dataset.detail = "false"
  renderLanes([], lane)
  renderCycles([], "")
  renderFolders([], "")
  renderTags([], [])
  renderContextBar({ cycle: null, folder: null, tag: null, editable: false, cycleCount: 0 })
  renderFilterBar({ cycle: null, folder: null, cycleId: "", folderId: "", selectedTags: [], tagMode })
  renderList([], null)
  renderDetail(null)
}

function problem(error) {
  if (error.message === "401") {
    account = true
    signIn()
  } else if (error.message === "409") {
    el("status").textContent = error.detail || "Tickets changed. Refresh to load the latest copy."
  } else if (error.message === "400" || error.message === "404") {
    el("status").textContent = error.detail || "No ticket found or invalid search. Try 1 to 40 words."
  } else if (error.message === "403") {
    el("status").textContent = error.detail || "This session is read-only."
  } else {
    if (hosted) return signIn("Leisure is unavailable. Try again in a moment.")
    clear()
    el("status").textContent = "Session unavailable. Run aq open again."
  }
}

function showFreshness() {
  if (!freshness) return
  const { snapshot, check, changed } = freshness
  const time = check?.checked || snapshot.captured
  const age = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 60000))
  const label = check ? "Checked" : "Captured"
  const when = age < 1 ? "just now" : age < 60 ? age + "m ago" :
    age < 1440 ? Math.floor(age / 60) + "h ago" : new Date(time).toLocaleDateString()
  const warning = changed ? "New snapshot available" : check?.flags ?
    check.flags + " comparison flags" : check?.stale || age >= 30 ? "Stale" : ""
  el("freshness").textContent = [warning, label + " " + when].filter(Boolean).join(" · ")
  el("freshness").title = new Date(time).toLocaleString()
}

async function select(id, open = true) {
  const version = ++reading
  selected = id
  confirmDeleteTicketId = ""
  document.body.dataset.detail = String(open)
  el("list").querySelector("[aria-current]")?.removeAttribute("aria-current")
  const row = Array.from(el("list").children).find(item => item.dataset.id === id)
  if (row) {
    row.setAttribute("aria-current", "true")
    row.scrollIntoView({ block: "nearest" })
  }
  if (!id) {
    currentTicket = null
    return renderDetail(null)
  }
  el("detail").textContent = "Loading ticket…"
  try {
    const ticket = await api("brief", { id, digest })
    if (version !== reading) return
    currentTicket = ticket
    renderDetail(ticket, { cycles, folders, editable, confirmDeleteTicket: confirmDeleteTicketId })
    el("status").textContent = ""
  } catch (error) {
    if (version !== reading) return
    currentTicket = null
    renderDetail(null)
    problem(error)
  }
}

async function load({ more = false, refresh = false, preserve = false } = {}) {
  clearTimeout(timer)
  const version = ++listing
  const query = search.value
  const show = document.body.dataset.detail === "true" && (refresh || preserve)
  if (!more) reading++
  el("status").textContent = refresh ? "Refreshing tickets…" : ""
  try {
    const data = await api("list", {
      query, lane, cycleId, folderId, tags: selectedTags, tagMode,
      offset: more ? rows.length : 0,
      digest: more ? digest : undefined, refresh,
    })
    if (version !== listing) return
    loadedQuery = query
    account = signedIn = data.account
    editable = !!data.editable
    digest = data.snapshot.digest
    freshness = data
    cycles = data.cycles ?? []
    folders = data.folders ?? []
    tags = data.tags ?? []
    if (cycleId && cycleId !== "none" && !cycles.some(c => c.id === cycleId)) cycleId = ""
    if (folderId && folderId !== "none" && !folders.some(f => f.id === folderId)) folderId = ""
    if (selectedTags.length) {
      const known = new Map(tags.map(t => [t.name.toLowerCase(), t.name]))
      selectedTags = selectedTags.map(t => known.get(t.toLowerCase())).filter(Boolean)
    }
    const activeCycle = cycles.find(c => c.id === cycleId) ?? null
    const activeFolder = folders.find(f => f.id === folderId) ?? null
    const activeTag = selectedTags.length === 1
      ? (tags.find(t => t.name.toLowerCase() === selectedTags[0].toLowerCase()) ?? null)
      : null

    showFreshness()
    el("account").textContent = account ? "Sign out" : "This device"
    for (const id of ORG_BUTTON_IDS) el(id).hidden = !editable
    el("heading").textContent = activeCycle?.name || activeFolder?.name || lane
    el("count").textContent = data.total.toLocaleString()
    rows = more ? [...rows, ...data.rows] : data.rows
    renderLanes(data.lanes, lane)
    renderCycles(cycles, cycleId)
    renderFolders(folders, folderId)
    renderTags(tags, selectedTags)
    renderContextBar({
      cycle: activeCycle, folder: activeFolder, tag: activeTag, editable, cycleCount: cycles.length,
    })
    renderFilterBar({
      cycle: activeCycle, folder: activeFolder, cycleId, folderId, selectedTags, tagMode,
    })
    if (manageDialog.open) refreshManageDialog()
    if (!more) el("list").parentElement.scrollTop = 0
    el("more").hidden = rows.length >= data.total
    const keep = (more || refresh || preserve) && rows.some(row => row.id === selected)
    const id = keep ? selected : rows[0]?.id
    renderList(rows, id)
    const rolloverNotice = formatRollovers(data.rollovers)
    el("status").textContent = rolloverNotice
    if (!more) {
      await select(id, show && keep)
      if (rolloverNotice && !el("status").textContent) el("status").textContent = rolloverNotice
    }
  } catch (error) {
    if (version !== listing) return
    if (!more && error.message === "400") {
      rows = []
      selected = null
      renderList([], null)
      renderDetail(null)
      el("more").hidden = true
      el("count").textContent = "0"
    }
    problem(error)
  }
}

function toggleTagFilter(tagName) {
  const key = tagName.toLowerCase()
  const idx = selectedTags.findIndex(t => t.toLowerCase() === key)
  if (idx >= 0) selectedTags = selectedTags.filter((_, i) => i !== idx)
  else selectedTags = [...selectedTags, tagName]
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load()
}

function setTicketDescMode(mode) {
  const isPreview = mode === "preview"
  el("ticket-desc-write").setAttribute("aria-selected", String(!isPreview))
  el("ticket-desc-preview-tab").setAttribute("aria-selected", String(isPreview))
  const textarea = el("ticket-desc")
  const preview = el("ticket-desc-preview")
  textarea.hidden = isPreview
  preview.hidden = !isPreview
  if (isPreview) {
    const raw = textarea.value
    if (raw.trim()) {
      preview.classList.remove("empty-prose")
      preview.replaceChildren(renderMarkdown(raw))
    } else {
      preview.classList.add("empty-prose")
      preview.textContent = "Nothing to preview."
    }
  }
}

function openTicketModal(ticket = null) {
  const editing = !!ticket
  el("ticket-error").textContent = ""
  el("ticket-uuid").value = ticket?.uuid ?? ""
  el("ticket-dialog-title").textContent = editing ? `Edit ${ticket.id}` : "New ticket"
  el("ticket-save").textContent = editing ? "Save changes" : "Create ticket"
  el("ticket-title").value = ticket?.title ?? ""
  el("ticket-desc").value = ticket?.description ?? ""
  setTicketDescMode("write")

  const statusSelect = el("ticket-status")
  const defaultStatus = editing
    ? ticket.status
    : (STATUSES.includes(lane) ? lane : "Todo")
  statusSelect.replaceChildren(...STATUSES.map(s => {
    const opt = document.createElement("option")
    opt.value = s
    opt.textContent = s
    if (s === defaultStatus) opt.selected = true
    return opt
  }))

  const prioVal = ticket?.priority?.value ?? ticket?.priority ?? 0
  el("ticket-priority").value = String(Number.isInteger(Number(prioVal)) ? Number(prioVal) : 0)
  el("ticket-assignee").value = ticket?.assignee ?? ""
  el("ticket-project").value = ticket?.project ?? ""

  const cycleSelect = el("ticket-cycle")
  const noCycle = document.createElement("option")
  noCycle.value = ""
  noCycle.textContent = "No cycle"
  const activeCycle = editing ? (ticket.cycle?.id ?? "") : (cycleId && cycleId !== "none" ? cycleId : "")
  cycleSelect.replaceChildren(noCycle, ...cycles.map(c => {
    const opt = document.createElement("option")
    opt.value = c.id
    opt.textContent = `#${c.number} ${c.name} (${c.status})`
    if (c.id === activeCycle) opt.selected = true
    return opt
  }))

  const folderSelect = el("ticket-folder")
  const noFolder = document.createElement("option")
  noFolder.value = ""
  noFolder.textContent = "No folder"
  const activeFolder = editing ? (ticket.folder?.id ?? "") : (folderId && folderId !== "none" ? folderId : "")
  folderSelect.replaceChildren(noFolder, ...folders.map(f => {
    const opt = document.createElement("option")
    opt.value = f.id
    opt.textContent = f.name
    if (f.id === activeFolder) opt.selected = true
    return opt
  }))

  el("ticket-tags-field").hidden = editing
  el("ticket-tags").value = ""
  ticketDialog.showModal()
  el("ticket-title").focus()
}

function openCycleModal(cycle = null) {
  el("cycle-error").textContent = ""
  el("cycle-id").value = cycle?.id ?? ""
  el("cycle-dialog-title").textContent = cycle ? "Edit cycle" : "New cycle"
  el("cycle-save").textContent = cycle ? "Save changes" : "Create cycle"
  el("cycle-name").value = cycle?.name ?? ""
  el("cycle-desc").value = cycle?.description ?? ""
  const today = new Date()
  const twoWeeks = new Date(today.getTime() + 13 * 86400000)
  el("cycle-start").value = cycle?.startsAt ?? today.toISOString().slice(0, 10)
  el("cycle-end").value = cycle?.endsAt ?? twoWeeks.toISOString().slice(0, 10)
  cycleDialog.showModal()
}

function openRolloverModal(id) {
  const source = cycles.find(c => c.id === id)
  const targets = cycles.filter(c => c.id !== id)
  if (!source || !targets.length) return
  rolloverFromId = id
  el("rollover-error").textContent = ""
  el("rollover-note").textContent =
    `Move incomplete tickets from #${source.number} ${source.name} into another cycle. Completed, canceled and archived tickets stay put.`
  const selectEl = el("rollover-target")
  selectEl.replaceChildren(...targets.map(c => {
    const opt = document.createElement("option")
    opt.value = c.id
    opt.textContent = `#${c.number} ${c.name} (${c.status})`
    return opt
  }))
  rolloverDialog.showModal()
}

function openFolderModal(folder = null) {
  el("folder-error").textContent = ""
  el("folder-id").value = folder?.id ?? ""
  el("folder-dialog-title").textContent = folder ? "Edit folder" : "New folder"
  el("folder-save").textContent = folder ? "Save changes" : "Create folder"
  el("folder-name").value = folder?.name ?? ""
  el("folder-desc").value = folder?.description ?? ""
  folderColor = folder?.color ?? "pine"
  renderSwatches("folder-colors", folderColor)
  folderDialog.showModal()
}

function formatRollovers(rollovers) {
  if (!rollovers?.length) return ""
  return rollovers.map(r =>
    `Rolled over ${r.moved} incomplete ticket(s) from #${r.fromNumber} ${r.fromName} to #${r.toNumber} ${r.toName}.`
  ).join(" ")
}

function refreshManageDialog() {
  renderManagePanel({
    tab: manageTab, cycles, folders, tags, filter: manageTagFilter, confirmKey: confirmDeleteKey,
  })
}

function openManageModal(tab = "cycles") {
  manageTab = tab
  confirmDeleteKey = ""
  el("manage-error").textContent = ""
  el("manage-filter").value = manageTagFilter
  refreshManageDialog()
  if (!manageDialog.open) manageDialog.showModal()
}

function openTagModal(tag = null) {
  el("tag-error").textContent = ""
  const editing = !!tag
  const canRename = !editing || tag.source === "custom"
  el("tag-original").value = tag?.name ?? ""
  el("tag-source").value = tag?.source ?? "custom"
  el("tag-dialog-title").textContent = editing ? "Edit tag" : "New tag"
  el("tag-save").textContent = editing ? "Save changes" : "Create tag"
  const nameInput = el("tag-name")
  nameInput.value = tag?.name ?? ""
  nameInput.disabled = !canRename
  const note = el("tag-note")
  if (editing && !canRename) {
    note.textContent = tag.source === "linear"
      ? "Synced from Linear. You can customize its display color here."
      : "Matches a Linear label. You can customize its display color here."
    note.hidden = false
  } else {
    note.textContent = ""
    note.hidden = true
  }
  tagColor = tag?.color ?? "slate"
  renderSwatches("tag-colors", tagColor)
  tagDialog.showModal()
}

async function deleteCycleById(id) {
  await api("cycles", { action: "delete", id })
  if (cycleId === id) cycleId = ""
  confirmDeleteKey = ""
  await load({ preserve: true })
}

async function deleteFolderById(id) {
  await api("folders", { action: "delete", id })
  if (folderId === id) folderId = ""
  confirmDeleteKey = ""
  await load({ preserve: true })
}

async function deleteTagByName(name) {
  await api("tags", { action: "delete", name })
  confirmDeleteKey = ""
  await load({ preserve: true })
}

el("refresh").onclick = () => load({ refresh: true })
el("more").onclick = () => load({ more: true })
el("new-ticket").onclick = () => openTicketModal()
el("new-cycle").onclick = () => openCycleModal()
el("new-folder").onclick = () => openFolderModal()
el("new-tag").onclick = () => openTagModal()
for (const id of ["manage-cycles", "manage-folders", "manage-tags"]) {
  el(id).onclick = () => openManageModal(el(id).dataset.openManage)
}

el("sidebar").onclick = event => {
  const button = event.target.closest("[data-lane]")
  if (!button) return
  lane = button.dataset.lane
  loadedQuery = undefined
  void load()
}

el("cycles-nav").onclick = event => {
  const button = event.target.closest("[data-cycle]")
  if (!button) return
  cycleId = cycleId === button.dataset.cycle ? "" : button.dataset.cycle
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load()
}

el("folders-nav").onclick = event => {
  const button = event.target.closest("[data-folder]")
  if (!button) return
  folderId = folderId === button.dataset.folder ? "" : button.dataset.folder
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load()
}

el("tags-nav").onclick = event => {
  const button = event.target.closest("[data-filter-tag]")
  if (button) toggleTagFilter(button.dataset.filterTag)
}

el("context-bar").onclick = async event => {
  const editCycle = event.target.closest("[data-edit-cycle]")
  if (editCycle) return openCycleModal(cycles.find(c => c.id === editCycle.dataset.editCycle))
  const rollover = event.target.closest("[data-rollover-cycle]")
  if (rollover) return openRolloverModal(rollover.dataset.rolloverCycle)
  const delCycle = event.target.closest("[data-delete-cycle]")
  if (delCycle) {
    try {
      await deleteCycleById(delCycle.dataset.deleteCycle)
    } catch (error) { problem(error) }
    return
  }
  const editFolder = event.target.closest("[data-edit-folder]")
  if (editFolder) return openFolderModal(folders.find(f => f.id === editFolder.dataset.editFolder))
  const delFolder = event.target.closest("[data-delete-folder]")
  if (delFolder) {
    try {
      await deleteFolderById(delFolder.dataset.deleteFolder)
    } catch (error) { problem(error) }
    return
  }
  const editTag = event.target.closest("[data-edit-tag]")
  if (editTag) {
    const target = tags.find(t => t.name.toLowerCase() === editTag.dataset.editTag.toLowerCase())
    if (target) openTagModal(target)
    return
  }
  const delTag = event.target.closest("[data-delete-tag]")
  if (delTag) {
    try {
      await deleteTagByName(delTag.dataset.deleteTag)
    } catch (error) { problem(error) }
  }
}

el("filter-bar").onclick = event => {
  if (event.target.closest("[data-clear-cycle]")) {
    cycleId = ""
    return void load()
  }
  if (event.target.closest("[data-clear-folder]")) {
    folderId = ""
    return void load()
  }
  const tagBtn = event.target.closest("[data-filter-tag]")
  if (tagBtn) return toggleTagFilter(tagBtn.dataset.filterTag)
  if (event.target.closest("[data-toggle-tag-mode]")) {
    tagMode = tagMode === "all" ? "any" : "all"
    return void load()
  }
  if (event.target.closest("[data-clear-filters]")) {
    cycleId = ""
    folderId = ""
    selectedTags = []
    tagMode = "all"
    void load()
  }
}

el("workspace").addEventListener("click", async event => {
  const editTicket = event.target.closest("[data-edit-ticket]")
  if (editTicket) {
    if (currentTicket && currentTicket.id === editTicket.dataset.editTicket) {
      openTicketModal(currentTicket)
    }
    return
  }
  const toggleArchive = event.target.closest("[data-toggle-archive-ticket]")
  if (toggleArchive) {
    const id = toggleArchive.dataset.toggleArchiveTicket
    const currentlyArchived = toggleArchive.dataset.archived === "true"
    try {
      await api("ticket", { action: "update", id, archived: !currentlyArchived })
      await load({ preserve: true })
      el("status").textContent = currentlyArchived ? `Restored ${id}.` : `Archived ${id}.`
    } catch (error) { problem(error) }
    return
  }
  const delTicket = event.target.closest("[data-delete-ticket]")
  if (delTicket) {
    const id = delTicket.dataset.deleteTicket
    if (confirmDeleteTicketId !== id) {
      confirmDeleteTicketId = id
      if (currentTicket) {
        renderDetail(currentTicket, { cycles, folders, editable, confirmDeleteTicket: confirmDeleteTicketId })
      }
      return
    }
    try {
      await api("ticket", { action: "delete", id })
      confirmDeleteTicketId = ""
      selected = null
      currentTicket = null
      await load()
      el("status").textContent = `Deleted ${id}.`
    } catch (error) { problem(error) }
    return
  }
  const removeTag = event.target.closest("[data-remove-tag]")
  if (removeTag) {
    try {
      await api("ticket", {
        action: "remove-tag", id: removeTag.dataset.ticketId, tag: removeTag.dataset.removeTag,
      })
      await load({ preserve: true })
    } catch (error) { problem(error) }
    return
  }
  const detailTag = event.target.closest("#detail [data-filter-tag]")
  if (detailTag) return toggleTagFilter(detailTag.dataset.filterTag)
  const detailCycle = event.target.closest("#detail [data-cycle]")
  if (detailCycle) {
    cycleId = detailCycle.dataset.cycle
    document.body.dataset.detail = "false"
    return void load()
  }
  const detailFolder = event.target.closest("#detail [data-folder]")
  if (detailFolder) {
    folderId = detailFolder.dataset.folder
    document.body.dataset.detail = "false"
    return void load()
  }
  const button = event.target.closest("[data-id]")
  if (button) void select(button.dataset.id)
})

el("detail").addEventListener("change", async event => {
  const statusSelect = event.target.closest("[data-set-status]")
  if (statusSelect) {
    try {
      await api("ticket", {
        action: "update", id: statusSelect.dataset.setStatus, status: statusSelect.value,
      })
      await load({ preserve: true })
    } catch (error) { problem(error) }
    return
  }
  const prioSelect = event.target.closest("[data-set-priority]")
  if (prioSelect) {
    try {
      await api("ticket", {
        action: "update", id: prioSelect.dataset.setPriority, priority: Number(prioSelect.value),
      })
      await load({ preserve: true })
    } catch (error) { problem(error) }
    return
  }
  const cycleSelect = event.target.closest("[data-assign-cycle]")
  if (cycleSelect) {
    try {
      await api("ticket", {
        action: "set-cycle", id: cycleSelect.dataset.assignCycle, cycleId: cycleSelect.value || null,
      })
      await load({ preserve: true })
    } catch (error) { problem(error) }
    return
  }
  const folderSelect = event.target.closest("[data-assign-folder]")
  if (folderSelect) {
    try {
      await api("ticket", {
        action: "set-folder", id: folderSelect.dataset.assignFolder, folderId: folderSelect.value || null,
      })
      await load({ preserve: true })
    } catch (error) { problem(error) }
  }
})

el("detail").addEventListener("submit", async event => {
  const commentForm = event.target.closest("[data-add-comment-form]")
  if (commentForm) {
    event.preventDefault()
    const input = commentForm.querySelector("textarea")
    const body = input.value.trim()
    if (!body) return
    try {
      await api("ticket", { action: "comment", id: commentForm.dataset.addCommentForm, body })
      input.value = ""
      await load({ preserve: true })
    } catch (error) { problem(error) }
    return
  }
  const form = event.target.closest("[data-add-tag-form]")
  if (!form) return
  event.preventDefault()
  const input = form.querySelector("input")
  const value = input.value.trim()
  if (!value) return
  try {
    await api("ticket", { action: "add-tag", id: form.dataset.addTagForm, tag: value })
    input.value = ""
    await load({ preserve: true })
  } catch (error) { problem(error) }
})

// Modal forms
el("ticket-cancel").onclick = () => ticketDialog.close()
el("ticket-desc-write").onclick = () => setTicketDescMode("write")
el("ticket-desc-preview-tab").onclick = () => setTicketDescMode("preview")
el("ticket-form").onsubmit = async event => {
  event.preventDefault()
  el("ticket-error").textContent = ""
  const uuid = el("ticket-uuid").value
  const payload = {
    action: uuid ? "update" : "create",
    ...(uuid ? { uuid } : {}),
    title: el("ticket-title").value,
    description: el("ticket-desc").value,
    status: el("ticket-status").value,
    priority: Number(el("ticket-priority").value),
    assignee: el("ticket-assignee").value,
    project: el("ticket-project").value,
    cycleId: el("ticket-cycle").value || null,
    folderId: el("ticket-folder").value || null,
    ...(uuid ? {} : { tags: el("ticket-tags").value }),
  }
  try {
    const saved = await api("ticket", payload)
    ticketDialog.close()
    if (!uuid && saved?.id) {
      if (lane !== "All tickets" && lane !== saved.status) lane = "All tickets"
      selected = saved.id
      document.body.dataset.detail = "true"
      await load({ preserve: true })
      el("status").textContent = `Created ${saved.id}.`
    } else {
      await load({ preserve: true })
      if (saved?.id) el("status").textContent = `Updated ${saved.id}.`
    }
  } catch (error) {
    el("ticket-error").textContent = error.detail || (uuid ? "Could not update ticket." : "Could not create ticket.")
  }
}

el("cycle-cancel").onclick = () => cycleDialog.close()
el("cycle-form").onsubmit = async event => {
  event.preventDefault()
  el("cycle-error").textContent = ""
  const id = el("cycle-id").value
  try {
    const saved = await api("cycles", {
      action: id ? "update" : "create",
      ...(id ? { id } : {}),
      name: el("cycle-name").value,
      startsAt: el("cycle-start").value,
      endsAt: el("cycle-end").value,
      description: el("cycle-desc").value,
    })
    cycleDialog.close()
    await load({ preserve: true })
    const rolledMsg = formatRollovers(saved?.rollovers)
    const baseMsg = !id && saved?.name ? `Created cycle #${saved.number} ${saved.name}.`
      : saved?.name ? `Updated cycle #${saved.number} ${saved.name}.` : ""
    const combined = [baseMsg, rolledMsg].filter(Boolean).join(" ")
    if (combined) el("status").textContent = combined
  } catch (error) {
    el("cycle-error").textContent = error.detail || "Could not save cycle."
  }
}

el("rollover-cancel").onclick = () => rolloverDialog.close()
el("rollover-form").onsubmit = async event => {
  event.preventDefault()
  el("rollover-error").textContent = ""
  const toId = el("rollover-target").value
  try {
    const res = await api("cycles", { action: "rollover", fromId: rolloverFromId, toId })
    rolloverDialog.close()
    cycleId = toId
    await load({ preserve: true })
    el("status").textContent = `Rolled over ${res.moved} incomplete ticket(s).`
  } catch (error) {
    el("rollover-error").textContent = error.detail || "Could not roll over tickets."
  }
}

el("folder-colors").onclick = event => {
  const btn = event.target.closest("[data-swatch]")
  if (!btn) return
  folderColor = btn.dataset.swatch
  renderSwatches("folder-colors", folderColor)
}
el("folder-cancel").onclick = () => folderDialog.close()
el("folder-form").onsubmit = async event => {
  event.preventDefault()
  el("folder-error").textContent = ""
  const id = el("folder-id").value
  try {
    const saved = await api("folders", {
      action: id ? "update" : "create",
      ...(id ? { id } : {}),
      name: el("folder-name").value,
      description: el("folder-desc").value,
      color: folderColor,
    })
    folderDialog.close()
    await load({ preserve: true })
    if (!id && saved?.name) el("status").textContent = `Created folder ${saved.name}.`
  } catch (error) {
    el("folder-error").textContent = error.detail || "Could not save folder."
  }
}

el("tag-colors").onclick = event => {
  const btn = event.target.closest("[data-swatch]")
  if (!btn) return
  tagColor = btn.dataset.swatch
  renderSwatches("tag-colors", tagColor)
}
el("tag-cancel").onclick = () => tagDialog.close()
el("tag-form").onsubmit = async event => {
  event.preventDefault()
  el("tag-error").textContent = ""
  const original = el("tag-original").value
  const source = el("tag-source").value
  const nextName = el("tag-name").value.trim()
  try {
    if (original) {
      const canRename = source === "custom"
      const updated = await api("tags", {
        action: "update",
        name: original,
        ...(canRename ? { newName: nextName } : {}),
        color: tagColor,
      })
      if (canRename && updated?.name && updated.name.toLowerCase() !== original.toLowerCase()) {
        selectedTags = selectedTags.map(t =>
          t.toLowerCase() === original.toLowerCase() ? updated.name : t)
      }
      tagDialog.close()
      await load({ preserve: true })
      if (updated?.name) el("status").textContent = `Updated tag #${updated.name}.`
    } else {
      const created = await api("tags", {
        action: "create", name: nextName, color: tagColor,
      })
      tagDialog.close()
      await load({ preserve: true })
      if (created?.name) el("status").textContent = `Created tag #${created.name}.`
    }
  } catch (error) {
    el("tag-error").textContent = error.detail || (original ? "Could not update tag." : "Could not create tag.")
  }
}

el("manage-close").onclick = () => manageDialog.close()
manageDialog.onclose = () => { confirmDeleteKey = "" }
el("manage-filter").oninput = event => {
  manageTagFilter = event.target.value
  confirmDeleteKey = ""
  refreshManageDialog()
}
el("manage-new").onclick = event => {
  const kind = event.currentTarget.dataset.manageNew
  if (kind === "cycle") openCycleModal()
  else if (kind === "folder") openFolderModal()
  else if (kind === "tag") openTagModal()
}
manageDialog.addEventListener("click", async event => {
  const tabBtn = event.target.closest("[data-manage-tab]")
  if (tabBtn) {
    manageTab = tabBtn.dataset.manageTab
    confirmDeleteKey = ""
    el("manage-error").textContent = ""
    refreshManageDialog()
    return
  }
  const viewCycle = event.target.closest("[data-manage-filter-cycle]")
  if (viewCycle) {
    cycleId = viewCycle.dataset.manageFilterCycle
    manageDialog.close()
    document.body.dataset.detail = "false"
    return void load()
  }
  const viewFolder = event.target.closest("[data-manage-filter-folder]")
  if (viewFolder) {
    folderId = viewFolder.dataset.manageFilterFolder
    manageDialog.close()
    document.body.dataset.detail = "false"
    return void load()
  }
  const viewTag = event.target.closest("[data-manage-filter-tag]")
  if (viewTag) {
    const tagName = viewTag.dataset.manageFilterTag
    if (!selectedTags.some(t => t.toLowerCase() === tagName.toLowerCase())) {
      selectedTags = [...selectedTags, tagName]
    }
    manageDialog.close()
    document.body.dataset.detail = "false"
    return void load()
  }
  const editCycle = event.target.closest("[data-edit-cycle]")
  if (editCycle) {
    confirmDeleteKey = ""
    return openCycleModal(cycles.find(c => c.id === editCycle.dataset.editCycle))
  }
  const rollover = event.target.closest("[data-rollover-cycle]")
  if (rollover) {
    confirmDeleteKey = ""
    return openRolloverModal(rollover.dataset.rolloverCycle)
  }
  const editFolder = event.target.closest("[data-edit-folder]")
  if (editFolder) {
    confirmDeleteKey = ""
    return openFolderModal(folders.find(f => f.id === editFolder.dataset.editFolder))
  }
  const editTag = event.target.closest("[data-edit-tag]")
  if (editTag) {
    confirmDeleteKey = ""
    const target = tags.find(t => t.name.toLowerCase() === editTag.dataset.editTag.toLowerCase())
    if (target) openTagModal(target)
    return
  }
  const delCycle = event.target.closest("[data-manage-delete-cycle]")
  if (delCycle) {
    const id = delCycle.dataset.manageDeleteCycle
    const key = "cycle:" + id
    if (confirmDeleteKey !== key) {
      confirmDeleteKey = key
      refreshManageDialog()
      return
    }
    el("manage-error").textContent = ""
    try {
      await deleteCycleById(id)
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not delete cycle."
    }
    return
  }
  const delFolder = event.target.closest("[data-manage-delete-folder]")
  if (delFolder) {
    const id = delFolder.dataset.manageDeleteFolder
    const key = "folder:" + id
    if (confirmDeleteKey !== key) {
      confirmDeleteKey = key
      refreshManageDialog()
      return
    }
    el("manage-error").textContent = ""
    try {
      await deleteFolderById(id)
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not delete folder."
    }
    return
  }
  const delTag = event.target.closest("[data-manage-delete-tag]")
  if (delTag) {
    const name = delTag.dataset.manageDeleteTag
    const key = "tag:" + name.toLowerCase()
    if (confirmDeleteKey !== key) {
      confirmDeleteKey = key
      refreshManageDialog()
      return
    }
    el("manage-error").textContent = ""
    try {
      await deleteTagByName(name)
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not delete tag."
    }
  }
})

el("back").onclick = () => { document.body.dataset.detail = "false" }
search.oninput = () => {
  listing++
  reading++
  clearTimeout(timer)
  timer = setTimeout(load, hosted ? 280 : 100)
}

document.addEventListener("keydown", async event => {
  if (document.querySelector("dialog[open]") ||
      event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  const inField = event.target !== search &&
    ["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName)
  if (inField) return
  if (event.key === "/" && event.target !== search) {
    event.preventDefault()
    search.focus()
    search.select()
  } else if ((event.key === "c" || event.key === "C") && event.target !== search && editable) {
    event.preventDefault()
    openTicketModal()
  } else if (event.key === "Escape") {
    if (document.body.dataset.detail === "true") el("back").click()
    else if (search.value) {
      search.value = ""
      void load()
    } else search.blur()
  } else if (event.key === "Enter" && event.target === search) {
    event.preventDefault()
    if (loadedQuery !== search.value) await load()
    if (selected && loadedQuery === search.value) {
      document.body.dataset.detail = "true"
      el("detail").focus()
    }
  } else if (["ArrowUp", "ArrowDown"].includes(event.key) && rows.length &&
      loadedQuery === search.value) {
    event.preventDefault()
    const next = rows.findIndex(row => row.id === selected) +
      (event.key === "ArrowUp" ? -1 : 1)
    if (next === rows.length && !el("more").hidden) await load({ more: true })
    if (rows[next]) {
      if (el("list").contains(event.target)) el("list").children[next].focus()
      void select(rows[next].id)
    }
  }
})

el("account").onclick = async () => {
  if (!account) {
    el("status").textContent = "Reading the offline copy. Run aq open --account to sign in."
  } else if (signedIn) {
    if (hosted) {
      signIn("Signing out…")
      el("submit").disabled = true
      try {
        await api("logout")
        el("message").textContent = ""
      } catch {
        el("message").textContent = "Could not confirm sign-out. Clear this site's cookies."
      } finally {
        sessions?.postMessage("logout")
        el("submit").disabled = false
      }
      return
    }
    clear()
    try {
      await api("logout")
      el("status").textContent = "Signed out."
    } catch (error) { problem(error) }
  } else dialog.showModal()
}
el("cancel").onclick = () => dialog.close()
dialog.onclose = () => {
  el("login").reset()
  el("message").textContent = ""
}
el("login").onsubmit = async event => {
  event.preventDefault()
  el("submit").disabled = el("cancel").disabled = true
  el("message").textContent = hosted ? "Checking dev access…" :
    "Checking access and downloading tickets…"
  try {
    const submit = api("login", { username: el("user").value, password: el("password").value })
    el("password").value = ""
    await submit
    dialog.close()
    await load()
  } catch (error) {
    el("message").textContent = !hosted ?
      "Could not load Leisure. Check your connection, sign-in and reader access." :
      error.message === "429" ? "Too many attempts. Wait a few minutes and try again." :
      error.message === "401" ? "Check your sign-in details and dev access." :
      "Could not reach Leisure. Try again in a moment."
  } finally {
    el("submit").disabled = el("cancel").disabled = false
  }
}
dialog.oncancel = event => { if (hosted || el("submit").disabled) event.preventDefault() }
if (hosted) {
  dialog.classList.add("hosted")
  el("login").prepend(document.querySelector(".brand").cloneNode(true))
  el("signin-title").textContent = "Sign in to view tickets"
  el("intro").textContent = "Use your team account. You can browse tickets and organize cycles, folders and tags here."
  el("cancel").hidden = true
  if (sessions) sessions.onmessage = () => signIn()
  window.addEventListener("pagehide", () => {
    clear()
    el("login").reset()
  })
  window.addEventListener("pageshow", event => {
    if (event.persisted && !dialog.open) void load()
  })
}
setInterval(showFreshness, 30000)
void load()
