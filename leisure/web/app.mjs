import { site } from "./site.mjs"
import { renderMarkdown } from "./markdown.mjs"
import {
  DEFAULT_STATUSES, findPerson, formatFileSize, inlineLoading, priorityValue, renderAvatarPreview,
  renderClusters, renderContextBar, renderCycles, renderDetail, renderDetailLoading, renderFilterBar,
  renderFolders, renderInboxFilterMenu, renderLanes, renderList, renderListLoading, renderManagePanel,
  renderPendingAttachments, renderPeople, renderSwatches, renderTags,
} from "./views.mjs"

const el = id => document.getElementById(id)
const search = el("search")
const searchBox = el("search-box")
const dialog = el("signin")
const ticketDialog = el("ticket-dialog")
const cycleDialog = el("cycle-dialog")
const rolloverDialog = el("rollover-dialog")
const folderDialog = el("folder-dialog")
const tagDialog = el("tag-dialog")
const statusDialog = el("status-dialog")
const personDialog = el("person-dialog")
const manageDialog = el("manage-dialog")
const lightboxDialog = el("attachment-lightbox")
const hosted = location.origin === site
const key = !hosted && (location.hash.slice(1) || sessionStorage.getItem("launch"))
const sessions = hosted && typeof BroadcastChannel !== "undefined" ?
  new BroadcastChannel("leisure-session") : null

function parseTicketRoute(pathname = location.pathname, hash = hosted ? location.hash : "") {
  const fromPath = /^\/(AQU-[1-9]\d{0,9})$/i.exec(pathname)?.[1]
  if (fromPath) return fromPath.toUpperCase()
  const fromHash = /^#(AQU-[1-9]\d{0,9})$/i.exec(hash)?.[1]
  return fromHash ? fromHash.toUpperCase() : ""
}

function syncTicketUrl(id) {
  if (!hosted) return
  const target = id && /^AQU-[1-9]\d{0,9}$/i.test(id) ? "/" + id.toUpperCase() : "/"
  if (location.pathname !== target || location.hash) {
    history.replaceState(null, "", target)
  }
}

let pendingTicketId = parseTicketRoute(location.pathname, hosted ? location.hash : "")
if (!hosted) {
  history.replaceState(null, "", "/")
} else {
  syncTicketUrl(pendingTicketId)
}
if (key) sessionStorage.setItem("launch", key)

const HIDE_DONE_STORAGE_KEY = "donket:hideDone"

function readStoredHideDone() {
  try {
    return localStorage.getItem(HIDE_DONE_STORAGE_KEY) === "true"
  } catch {
    return false
  }
}

function writeStoredHideDone(value) {
  try {
    if (value) localStorage.setItem(HIDE_DONE_STORAGE_KEY, "true")
    else localStorage.removeItem(HIDE_DONE_STORAGE_KEY)
  } catch { /* ignore storage restrictions */ }
}

let lane = "All tickets", hideDone = readStoredHideDone(), cycleId = "", folderId = "", clusterId = "", assigneeFilter = "", priorityFilter = "", sortOrder = "newest", selectedTags = [], tagMode = "all"
let statuses = DEFAULT_STATUSES, people = [], cycles = [], folders = [], tags = [], clusters = [], clusterMeta = null, unclusteredCount = 0, editable = false, currentUser = ""
let rows = [], totalCount = 0, selected, currentTicket = null, digest
const PRIORITY_NAMES = ["None", "Urgent", "High", "Medium", "Low"]
let listing = 0, viewVersion = 0, reading = 0, ticketMutation = 0, account = hosted, signedIn = false, keepSignedIn = false, timer
let loadingList = false, loadingMore = false, jumpingBottom = false
let inboxTagQuery = "", inboxClusterQuery = "", sidebarClusterQuery = ""
let loadedQuery, idle
const listCache = new Map()
const briefCache = new Map()
const MAX_LIST_CACHE = 30
const MAX_BRIEF_CACHE = 80
const MAX_VIEW_HISTORY = 50
let viewHistory = []
let viewHistoryIndex = -1

function listCacheKey(query = search.value) {
  return JSON.stringify([
    query, lane, hideDone, cycleId, folderId, clusterId, assigneeFilter, priorityFilter, sortOrder, selectedTags, tagMode,
  ])
}

function isTerminalLane(laneName) {
  if (!laneName || laneName === "All tickets") return false
  if (laneName === "Archived") return true
  const list = statuses.length ? statuses : DEFAULT_STATUSES
  const key = laneName.toLowerCase()
  const meta = list.find(s => s.name.toLowerCase() === key)
    ?? (key === "canceled" ? list.find(s => s.name.toLowerCase() === "cancelled") : null)
  return meta?.category === "done" || meta?.category === "canceled"
}

function setHideDone(next, { persist = true } = {}) {
  hideDone = Boolean(next)
  if (persist) writeStoredHideDone(hideDone)
  if (hideDone && isTerminalLane(lane)) lane = "All tickets"
}

function describeViewState() {
  const parts = []
  const activeCycle = cycles.find(c => c.id === cycleId)
  const activeFolder = folders.find(f => f.id === folderId)
  const activeCluster = clusters.find(c => c.id === clusterId)
  const activePerson = assigneeFilter && assigneeFilter !== "none"
    ? findPerson(people, assigneeFilter) : null
  if (lane && lane !== "All tickets") parts.push(lane)
  if (hideDone) parts.push("Hide done")
  if (activeCluster) parts.push(activeCluster.name)
  else if (clusterId === "none") parts.push("Unclustered")
  if (activeFolder) parts.push(activeFolder.name)
  else if (folderId === "none") parts.push("No folder")
  if (activeCycle) parts.push(activeCycle.name)
  else if (cycleId === "none") parts.push("No cycle")
  if (activePerson) parts.push(activePerson.username)
  else if (assigneeFilter === "none") parts.push("Unassigned")
  else if (assigneeFilter) parts.push(assigneeFilter)
  if (priorityFilter !== "") parts.push(PRIORITY_NAMES[Number(priorityFilter)] || `P${priorityFilter}`)
  if (selectedTags.length) parts.push(selectedTags.map(t => "#" + t).join(", "))
  const q = search.value.trim()
  if (q) parts.push(`“${q}”`)
  return parts.length ? parts.join(" · ") : "All tickets"
}

function captureViewState() {
  return {
    key: listCacheKey(search.value),
    label: describeViewState(),
    query: search.value,
    lane,
    hideDone,
    cycleId,
    folderId,
    clusterId,
    assigneeFilter,
    priorityFilter,
    sortOrder,
    selectedTags: selectedTags.slice(),
    tagMode,
  }
}

function canStepHistory(delta) {
  const target = viewHistoryIndex + delta
  return target >= 0 && target < viewHistory.length
}

function updateHistoryButtons() {
  const backBtn = el("filter-back")
  const fwdBtn = el("filter-forward")
  const prev = canStepHistory(-1) ? viewHistory[viewHistoryIndex - 1] : null
  const next = canStepHistory(1) ? viewHistory[viewHistoryIndex + 1] : null
  if (backBtn) {
    backBtn.disabled = !prev
    backBtn.title = prev ? `Back to ${prev.label} (Alt+←)` : "Previous filter view (Alt+←)"
  }
  if (fwdBtn) {
    fwdBtn.disabled = !next
    fwdBtn.title = next ? `Forward to ${next.label} (Alt+→)` : "Next filter view (Alt+→)"
  }
}

function recordViewHistory() {
  const entry = captureViewState()
  const current = viewHistory[viewHistoryIndex]
  if (current && current.key === entry.key) {
    current.label = entry.label
    updateHistoryButtons()
    return
  }
  if (viewHistoryIndex < viewHistory.length - 1) {
    viewHistory = viewHistory.slice(0, viewHistoryIndex + 1)
  }
  viewHistory.push(entry)
  if (viewHistory.length > MAX_VIEW_HISTORY) {
    viewHistory.shift()
  }
  viewHistoryIndex = viewHistory.length - 1
  updateHistoryButtons()
}

function stepViewHistory(delta) {
  if (!canStepHistory(delta)) return
  viewHistoryIndex += delta
  const entry = viewHistory[viewHistoryIndex]
  search.value = entry.query
  lane = entry.lane
  setHideDone(Boolean(entry.hideDone))
  cycleId = entry.cycleId
  folderId = entry.folderId
  clusterId = entry.clusterId
  assigneeFilter = entry.assigneeFilter
  priorityFilter = entry.priorityFilter
  sortOrder = entry.sortOrder
  selectedTags = entry.selectedTags.slice()
  tagMode = entry.tagMode
  if (el("list-sort")) el("list-sort").value = sortOrder
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  updateHistoryButtons()
  if (!el("inbox-filter-menu")?.hidden) refreshInboxFilterMenu()
  void load({ navigate: true, fromHistory: true })
}

function clearCaches() {
  listCache.clear()
  briefCache.clear()
}

function rememberList(keyStr, data) {
  if (listCache.has(keyStr)) listCache.delete(keyStr)
  listCache.set(keyStr, { digest: data.snapshot?.digest, data })
  if (listCache.size > MAX_LIST_CACHE) listCache.delete(listCache.keys().next().value)
}

function rememberBrief(ticket, snapshotDigest = digest) {
  if (!ticket?.id) return
  if (briefCache.has(ticket.id)) briefCache.delete(ticket.id)
  briefCache.set(ticket.id, { digest: snapshotDigest, ticket })
  if (briefCache.size > MAX_BRIEF_CACHE) briefCache.delete(briefCache.keys().next().value)
}

function syncNavSelection() {
  for (const btn of el("sidebar").querySelectorAll("[data-lane]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.lane === lane))
  }
  if (el("toggle-hide-done")) el("toggle-hide-done").setAttribute("aria-pressed", String(Boolean(hideDone)))
  if (el("filter-hide-done")) el("filter-hide-done").checked = Boolean(hideDone)
  const activePersonKey = assigneeFilter.toLowerCase()
  for (const btn of el("people-nav").querySelectorAll("[data-person]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.person.toLowerCase() === activePersonKey))
  }
  for (const btn of el("cycles-nav").querySelectorAll("[data-cycle]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.cycle === cycleId))
  }
  for (const btn of el("folders-nav").querySelectorAll("[data-folder]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.folder === folderId))
  }
  const tagKeys = new Set(selectedTags.map(t => t.toLowerCase()))
  for (const btn of el("tags-nav").querySelectorAll("[data-filter-tag]")) {
    btn.setAttribute("aria-pressed", String(tagKeys.has(btn.dataset.filterTag.toLowerCase())))
  }
  for (const btn of el("clusters-nav").querySelectorAll("[data-cluster]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.cluster === clusterId))
  }
  const activeCycle = cycles.find(c => c.id === cycleId) ?? null
  const activeFolder = folders.find(f => f.id === folderId) ?? null
  const activeCluster = clusters.find(c => c.id === clusterId) ?? null
  const activePerson = assigneeFilter && assigneeFilter !== "none"
    ? (findPerson(people, assigneeFilter) ?? null) : null
  el("heading").textContent = activeCycle?.name || activeFolder?.name ||
    activeCluster?.name || (clusterId === "none" ? "Unclustered tickets" : "") ||
    activePerson?.username || lane
}
let folderColor = "pine", tagColor = "slate", statusColor = "slate", personColor = "pine"
let personAvatarData = "", rolloverFromId = ""
let manageTab = "cycles", manageFilter = "", confirmDeleteKey = "", confirmDeleteTicketId = ""
let confirmDeleteAttachmentId = "", pendingTicketFiles = [], lightboxAttachment = null
let hideRail = false, hideInbox = false, prevPaneState = { rail: false, inbox: false }
const PANE_RESIZE = {
  rail: {
    min: 180, max: 460, cssVar: "--rail-width", elId: "rail", handleId: "resize-rail",
    storageKey: "donket:railWidth",
    defaultWidth: vw => Math.min(260, Math.max(216, vw * 0.18)),
  },
  inbox: {
    min: 240, max: 720, cssVar: "--inbox-width", elId: "inbox", handleId: "resize-inbox",
    storageKey: "donket:inboxWidth",
    defaultWidth: vw => Math.min(430, Math.max(295, vw * 0.29)),
  },
}
const MIN_READER_WIDTH = 320
const paneWidths = { rail: null, inbox: null }
let lastLanes = [], statusReorderPromise = null, statusReorderDirty = false
let statusReorderRollback = null, statusReorderGen = 0, movedStatusId = "", movedStatusTimer
const attachmentBlobUrls = new Map()
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

const ORG_BUTTON_IDS = [
  "new-ticket", "new-status", "manage-statuses", "new-person", "manage-people",
  "new-cycle", "new-folder", "new-tag",
  "manage-cycles", "manage-folders", "manage-tags", "manage-clusters",
]

function readStoredPaneWidth(pane) {
  const cfg = PANE_RESIZE[pane]
  try {
    const raw = localStorage.getItem(cfg.storageKey)
    if (raw == null || raw === "") return null
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) return null
    return Math.round(Math.min(cfg.max, Math.max(cfg.min, parsed)))
  } catch {
    return null
  }
}

function writeStoredPaneWidth(pane, width) {
  const cfg = PANE_RESIZE[pane]
  try {
    if (width == null) localStorage.removeItem(cfg.storageKey)
    else localStorage.setItem(cfg.storageKey, String(Math.round(width)))
  } catch { /* ignore storage restrictions */ }
}

function paneWidthMax(pane) {
  const cfg = PANE_RESIZE[pane]
  const vw = window.innerWidth
  const other = pane === "rail"
    ? (hideInbox ? 0 : (paneWidths.inbox ?? PANE_RESIZE.inbox.defaultWidth(vw)))
    : (hideRail ? 0 : (paneWidths.rail ?? PANE_RESIZE.rail.defaultWidth(vw)))
  const available = Math.floor(vw - MIN_READER_WIDTH - other)
  return Math.max(cfg.min, Math.min(cfg.max, available))
}

function clampPaneWidth(pane, width) {
  const cfg = PANE_RESIZE[pane]
  return Math.round(Math.min(paneWidthMax(pane), Math.max(cfg.min, width)))
}

function syncPaneResizerAria() {
  for (const pane of ["rail", "inbox"]) {
    const cfg = PANE_RESIZE[pane]
    const handle = el(cfg.handleId)
    const target = el(cfg.elId)
    if (!handle) continue
    handle.setAttribute("aria-valuemin", String(cfg.min))
    handle.setAttribute("aria-valuemax", String(paneWidthMax(pane)))
    const current = target ? Math.round(target.getBoundingClientRect().width) : 0
    if (current > 0) handle.setAttribute("aria-valuenow", String(current))
    else handle.removeAttribute("aria-valuenow")
  }
}

function applyPaneWidths() {
  const rootStyle = document.documentElement.style
  const vw = window.innerWidth
  if (vw <= 800) {
    rootStyle.removeProperty(PANE_RESIZE.rail.cssVar)
    rootStyle.removeProperty(PANE_RESIZE.inbox.cssVar)
    syncPaneResizerAria()
    return
  }
  const budget = Math.max(0, Math.floor(vw - MIN_READER_WIDTH))
  let effRail = paneWidths.rail != null
    ? Math.min(PANE_RESIZE.rail.max, Math.max(PANE_RESIZE.rail.min, paneWidths.rail))
    : null
  let effInbox = paneWidths.inbox != null
    ? Math.min(PANE_RESIZE.inbox.max, Math.max(PANE_RESIZE.inbox.min, paneWidths.inbox))
    : null

  if (!hideRail && !hideInbox && (effRail != null || effInbox != null)) {
    const railVal = effRail ?? PANE_RESIZE.rail.defaultWidth(vw)
    const inboxVal = effInbox ?? PANE_RESIZE.inbox.defaultWidth(vw)
    let excess = Math.ceil(railVal + inboxVal - budget)
    if (excess > 0 && effInbox != null) {
      const shrink = Math.min(excess, Math.max(0, effInbox - PANE_RESIZE.inbox.min))
      effInbox -= shrink
      excess -= shrink
    }
    if (excess > 0 && effRail != null) {
      effRail -= Math.min(excess, Math.max(0, effRail - PANE_RESIZE.rail.min))
    }
  } else {
    if (!hideRail && effRail != null) {
      effRail = Math.max(PANE_RESIZE.rail.min, Math.min(effRail, budget))
    }
    if (!hideInbox && effInbox != null) {
      effInbox = Math.max(PANE_RESIZE.inbox.min, Math.min(effInbox, budget))
    }
  }

  if (effRail != null) rootStyle.setProperty(PANE_RESIZE.rail.cssVar, `${Math.round(effRail)}px`)
  else rootStyle.removeProperty(PANE_RESIZE.rail.cssVar)
  if (effInbox != null) rootStyle.setProperty(PANE_RESIZE.inbox.cssVar, `${Math.round(effInbox)}px`)
  else rootStyle.removeProperty(PANE_RESIZE.inbox.cssVar)
  syncPaneResizerAria()
}

function resetPaneWidth(pane) {
  paneWidths[pane] = null
  writeStoredPaneWidth(pane, null)
  applyPaneWidths()
}

function setupPaneResizer(pane) {
  const cfg = PANE_RESIZE[pane]
  const handle = el(cfg.handleId)
  const target = el(cfg.elId)
  if (!handle || !target) return

  let dragging = false
  let activePointerId = null
  let startX = 0
  let startWidth = 0
  let moved = false

  const stopDrag = ({ persist = true } = {}) => {
    if (!dragging) return
    dragging = false
    handle.classList.remove("is-dragging")
    document.body.classList.remove("is-resizing-pane")
    if (activePointerId != null && handle.hasPointerCapture?.(activePointerId)) {
      try { handle.releasePointerCapture(activePointerId) } catch { /* ignore */ }
    }
    activePointerId = null
    if (persist && moved && paneWidths[pane] != null) {
      writeStoredPaneWidth(pane, paneWidths[pane])
    }
    syncPaneResizerAria()
  }

  handle.addEventListener("pointerdown", event => {
    if (window.innerWidth <= 800) return
    if (event.pointerType === "mouse" && event.button !== 0) return
    event.preventDefault()
    dragging = true
    moved = false
    activePointerId = event.pointerId
    startX = event.clientX
    startWidth = target.getBoundingClientRect().width
    handle.classList.add("is-dragging")
    document.body.classList.add("is-resizing-pane")
    try { handle.setPointerCapture(event.pointerId) } catch { /* ignore */ }
  })

  handle.addEventListener("pointermove", event => {
    if (!dragging || event.pointerId !== activePointerId) return
    const delta = event.clientX - startX
    if (Math.abs(delta) >= 1) moved = true
    paneWidths[pane] = clampPaneWidth(pane, startWidth + delta)
    applyPaneWidths()
  })

  handle.addEventListener("pointerup", event => {
    if (event.pointerId !== activePointerId) return
    stopDrag({ persist: true })
  })

  handle.addEventListener("pointercancel", event => {
    if (event.pointerId !== activePointerId) return
    stopDrag({ persist: true })
  })

  handle.addEventListener("lostpointercapture", () => {
    stopDrag({ persist: true })
  })

  handle.addEventListener("dblclick", event => {
    event.preventDefault()
    resetPaneWidth(pane)
  })

  handle.addEventListener("keydown", event => {
    if (window.innerWidth <= 800) return
    const step = event.shiftKey ? 48 : 16
    const current = target.getBoundingClientRect().width
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault()
      const delta = event.key === "ArrowLeft" ? -step : step
      paneWidths[pane] = clampPaneWidth(pane, current + delta)
      applyPaneWidths()
      writeStoredPaneWidth(pane, paneWidths[pane])
    } else if (event.key === "Home") {
      event.preventDefault()
      paneWidths[pane] = cfg.min
      applyPaneWidths()
      writeStoredPaneWidth(pane, paneWidths[pane])
    } else if (event.key === "End") {
      event.preventDefault()
      paneWidths[pane] = paneWidthMax(pane)
      applyPaneWidths()
      writeStoredPaneWidth(pane, paneWidths[pane])
    } else if (event.key === "0" || event.key === "Enter") {
      event.preventDefault()
      resetPaneWidth(pane)
    }
  })
}

function initPaneResizers() {
  paneWidths.rail = readStoredPaneWidth("rail")
  paneWidths.inbox = readStoredPaneWidth("inbox")
  setupPaneResizer("rail")
  setupPaneResizer("inbox")
  window.addEventListener("resize", applyPaneWidths)
}

function syncPaneLayout() {
  document.body.dataset.hideRail = String(hideRail)
  document.body.dataset.hideInbox = String(hideInbox)
  const railBtn = el("toggle-rail")
  if (railBtn) {
    railBtn.setAttribute("aria-expanded", String(!hideRail))
    const label = hideRail ? "Show sidebar" : "Hide sidebar"
    railBtn.setAttribute("aria-label", label)
    railBtn.title = `${label} ([)`
  }
  const inboxBtn = el("toggle-inbox")
  if (inboxBtn) {
    inboxBtn.setAttribute("aria-expanded", String(!hideInbox))
    const label = hideInbox ? "Show ticket list" : "Hide ticket list"
    inboxBtn.setAttribute("aria-label", label)
    inboxBtn.title = `${label} (])`
  }
  const focusBtn = el("toggle-fullscreen")
  if (focusBtn) {
    const maximized = hideRail && hideInbox
    focusBtn.setAttribute("aria-pressed", String(maximized))
    const label = maximized ? "Restore panels" : "Maximize ticket"
    focusBtn.setAttribute("aria-label", label)
    focusBtn.title = `${label} (F)`
  }
  applyPaneWidths()
}

function toggleRailPane() {
  hideRail = !hideRail
  syncPaneLayout()
}

function toggleInboxPane() {
  hideInbox = !hideInbox
  syncPaneLayout()
}

function toggleFullscreenTicket() {
  if (hideRail && hideInbox) {
    hideRail = prevPaneState.rail && prevPaneState.inbox ? false : prevPaneState.rail
    hideInbox = prevPaneState.rail && prevPaneState.inbox ? false : prevPaneState.inbox
  } else {
    prevPaneState = { rail: hideRail, inbox: hideInbox }
    hideRail = true
    hideInbox = true
  }
  syncPaneLayout()
}

function setManageBusy(label = "") {
  const box = el("manage-busy")
  if (!box) return
  if (!label) {
    box.hidden = true
    box.replaceChildren()
  } else {
    box.replaceChildren(inlineLoading(label))
    box.hidden = false
  }
}

function syncSidebarLanesOrder() {
  if (!lastLanes.length) return
  const countByName = new Map(lastLanes.map(item => [item.name, item.count]))
  const statusNamesSet = new Set(statuses.map(s => s.name))
  const extra = lastLanes.filter(
    item => item.name !== "All tickets" && item.name !== "Archived" && !statusNamesSet.has(item.name),
  )
  lastLanes = [
    { name: "All tickets", count: countByName.get("All tickets") ?? 0 },
    ...statuses.map(s => ({ name: s.name, count: countByName.get(s.name) ?? s.count ?? 0 })),
    ...extra,
    { name: "Archived", count: countByName.get("Archived") ?? 0 },
  ]
  renderLanes(lastLanes, lane, statuses)
}

async function flushStatusReorder(gen) {
  try {
    let saved = null
    while (statusReorderDirty) {
      if (gen !== statusReorderGen) return
      statusReorderDirty = false
      const ids = statuses.map(s => s.id)
      saved = await api("statuses", { action: "reorder", ids })
      if (gen !== statusReorderGen) return
      if (Array.isArray(saved) && saved.length) {
        const countById = new Map(statuses.map(s => [s.id, s.count ?? 0]))
        statusReorderRollback = saved.map(s => ({ ...s, count: countById.get(s.id) ?? 0 }))
      }
    }
    if (gen !== statusReorderGen) return
    if (Array.isArray(saved) && saved.length) {
      const countById = new Map(statuses.map(s => [s.id, s.count ?? 0]))
      const nextStatuses = saved.map(s => ({ ...s, count: countById.get(s.id) ?? 0 }))
      const orderDiffers = nextStatuses.map(s => s.id).join(",") !== statuses.map(s => s.id).join(",")
      statuses = nextStatuses
      if (orderDiffers) {
        syncSidebarLanesOrder()
        if (manageDialog.open && manageTab === "statuses") {
          const listEl = el("manage-list")
          const prevScroll = listEl.scrollTop
          refreshManageDialog()
          listEl.scrollTop = prevScroll
        }
      }
      if (currentTicket) {
        renderDetail(currentTicket, detailContext({ preserveState: true }))
        hydrateAttachmentImages()
      }
    }
    statusReorderRollback = null
  } catch (error) {
    if (gen !== statusReorderGen) return
    if (statusReorderRollback) {
      statuses = statusReorderRollback
      statusReorderRollback = null
      syncSidebarLanesOrder()
      if (manageDialog.open) refreshManageDialog()
    }
    el("manage-error").textContent = error.detail || "Could not reorder status."
  } finally {
    if (gen === statusReorderGen) {
      statusReorderPromise = null
      setManageBusy("")
    }
  }
}

function reorderStatusOptimistic(id, direction) {
  const idx = statuses.findIndex(s => s.id === id)
  if (idx < 0) return
  const target = direction === "up" ? idx - 1 : idx + 1
  if (target < 0 || target >= statuses.length) return
  el("manage-error").textContent = ""
  if (!statusReorderPromise) {
    statusReorderRollback = statuses.map(s => ({ ...s }))
  }
  const next = statuses.map(s => ({ ...s }))
  ;[next[idx], next[target]] = [next[target], next[idx]]
  statuses = next.map((s, position) => ({ ...s, position }))

  clearTimeout(movedStatusTimer)
  movedStatusId = id
  movedStatusTimer = setTimeout(() => {
    movedStatusId = ""
    const movedRow = el("manage-list")?.querySelector(`.manage-item.is-moved`)
    if (movedRow) movedRow.classList.remove("is-moved")
  }, 360)

  const listEl = el("manage-list")
  const prevScroll = listEl ? listEl.scrollTop : 0
  refreshManageDialog()
  if (listEl) {
    listEl.scrollTop = prevScroll
    const sameBtnSel = direction === "up"
      ? `[data-move-status-up="${CSS.escape(id)}"]`
      : `[data-move-status-down="${CSS.escape(id)}"]`
    const altBtnSel = direction === "up"
      ? `[data-move-status-down="${CSS.escape(id)}"]`
      : `[data-move-status-up="${CSS.escape(id)}"]`
    const sameBtn = listEl.querySelector(sameBtnSel)
    const focusTarget = sameBtn && !sameBtn.disabled ? sameBtn : listEl.querySelector(altBtnSel)
    focusTarget?.focus({ preventScroll: true })
  }
  syncSidebarLanesOrder()

  statusReorderDirty = true
  setManageBusy("Saving order…")
  if (!statusReorderPromise) {
    const gen = statusReorderGen
    statusReorderPromise = flushStatusReorder(gen)
  }
}

const RAIL_SECTIONS = {
  tickets: "sidebar",
  people: "people-nav",
  cycles: "cycles-nav",
  folders: "folders-nav",
  tags: "tags-nav",
  clusters: "clusters-nav",
}

function setRailSection(name, open) {
  const bodyId = RAIL_SECTIONS[name]
  if (!bodyId) return
  const btn = document.querySelector(`[data-toggle-section="${name}"]`)
  const body = el(bodyId)
  if (btn) btn.setAttribute("aria-expanded", String(open))
  if (body) body.hidden = !open
}

function resetRailSections() {
  for (const name of Object.keys(RAIL_SECTIONS)) {
    setRailSection(name, name === "tickets")
  }
}

function hasMore() {
  return rows.length < totalCount
}

function syncListFooter() {
  const listWrap = el("list")?.parentElement
  const sentinel = el("list-sentinel")
  if (sentinel) sentinel.hidden = !hasMore()
  const jumpBottomBtn = el("jump-bottom")
  if (jumpBottomBtn) jumpBottomBtn.disabled = rows.length === 0 || jumpingBottom
  const jumpTopBtn = el("jump-top")
  if (jumpTopBtn && listWrap) jumpTopBtn.hidden = !rows.length || listWrap.scrollTop < 240
  const footer = el("list-footer")
  if (!footer) return
  if (jumpingBottom) {
    footer.replaceChildren(inlineLoading("Jumping to bottom…"))
    footer.hidden = false
  } else if (loadingMore) {
    footer.replaceChildren(inlineLoading("Loading more tickets…"))
    footer.hidden = false
  } else {
    footer.hidden = true
    footer.replaceChildren()
  }
}

function refreshInboxFilterMenu() {
  renderInboxFilterMenu({
    heading: el("heading")?.textContent || lane,
    statuses, lanes: lastLanes, lane, hideDone,
    people, cycles, folders, clusters, tags, unclusteredCount,
    assignee: assigneeFilter, priority: priorityFilter,
    folderId, cycleId, clusterId, selectedTags, tagMode,
    tagQuery: inboxTagQuery,
    clusterQuery: inboxClusterQuery,
  })
}

function closeInboxFilterMenu() {
  const menu = el("inbox-filter-menu")
  const trigger = el("inbox-filter-btn")
  if (menu) menu.hidden = true
  if (trigger) trigger.setAttribute("aria-expanded", "false")
}

function clearAllFilters() {
  lane = "All tickets"
  setHideDone(false)
  cycleId = ""
  folderId = ""
  clusterId = ""
  assigneeFilter = ""
  priorityFilter = ""
  selectedTags = []
  tagMode = "all"
  inboxTagQuery = ""
  inboxClusterQuery = ""
  if (el("filter-tag-search")) el("filter-tag-search").value = ""
  if (el("filter-cluster-search")) el("filter-cluster-search").value = ""
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}

async function jumpToBottom() {
  const listWrap = el("list")?.parentElement
  if (!listWrap || !rows.length || jumpingBottom) return
  if (!hasMore()) {
    listWrap.scrollTo({ top: listWrap.scrollHeight, behavior: "smooth" })
    syncListFooter()
    return
  }
  const startView = viewVersion
  jumpingBottom = true
  syncListFooter()
  try {
    while (hasMore() && viewVersion === startView) {
      if (loadingMore) {
        await new Promise(resolve => setTimeout(resolve, 40))
        continue
      }
      const prevLen = rows.length
      await load({ more: true, limit: 500 })
      if (viewVersion !== startView || rows.length <= prevLen) break
    }
    if (viewVersion === startView) {
      listWrap.scrollTop = listWrap.scrollHeight
    }
  } finally {
    if (viewVersion === startView) jumpingBottom = false
    syncListFooter()
  }
}

function jumpToTop() {
  const listWrap = el("list")?.parentElement
  if (!listWrap) return
  listWrap.scrollTo({ top: 0, behavior: "smooth" })
}

function browseState() {
  const idx = rows.findIndex(row => row.id === selected)
  const canPrev = rows.length > 0 && idx > 0
  const canNext = rows.length > 0 && (
    idx < 0 || idx < rows.length - 1 || hasMore()
  )
  return { idx, canPrev, canNext }
}

function updateBrowseButtons() {
  const { canPrev, canNext } = browseState()
  if (el("prev-ticket")) el("prev-ticket").disabled = !canPrev
  if (el("next-ticket")) el("next-ticket").disabled = !canNext
  for (const btn of el("detail").querySelectorAll("[data-step-ticket]")) {
    const step = Number(btn.dataset.stepTicket)
    btn.disabled = step < 0 ? !canPrev : !canNext
  }
}

async function stepTicket(delta, { focusList = false } = {}) {
  if (!rows.length) return
  if (loadedQuery !== search.value) return
  const currentIdx = rows.findIndex(row => row.id === selected)
  const next = currentIdx < 0 ? 0 : currentIdx + delta
  if (next < 0) return
  if (next === rows.length && hasMore()) await load({ more: true })
  if (rows[next]) {
    if (focusList) el("list").children[next]?.focus()
    void select(rows[next].id, document.body.dataset.detail === "true")
  }
}

function detailContext(extra = {}) {
  const { canPrev, canNext } = browseState()
  return {
    statuses, people, cycles, folders, editable, hosted, canPrev, canNext,
    attachmentUrls: attachmentBlobUrls,
    confirmDeleteTicket: confirmDeleteTicketId,
    confirmDeleteAttachment: confirmDeleteAttachmentId,
    ...extra,
  }
}

function revokePendingTicketFiles() {
  for (const item of pendingTicketFiles) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
  }
  pendingTicketFiles = []
  renderPendingAttachments("ticket-pending-attachments", [])
}

function revokeAllAttachmentBlobs() {
  for (const url of attachmentBlobUrls.values()) {
    URL.revokeObjectURL(url)
  }
  attachmentBlobUrls.clear()
}

function normalizeUploadFile(file) {
  if (!file) return null
  if (file.name && file.name !== "image.png") return file
  const ext = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
  }[file.type] || ""
  if (!ext && file.name) return file
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
  const name = ext ? `screenshot-${stamp}.${ext}` : (file.name || `attachment-${stamp}`)
  return new File([file], name, { type: file.type || "application/octet-stream" })
}

function addPendingTicketFiles(fileList) {
  const errEl = el("ticket-error")
  for (const raw of Array.from(fileList ?? [])) {
    const file = normalizeUploadFile(raw)
    if (!file) continue
    if (file.size === 0) {
      if (errEl) errEl.textContent = `${file.name} is empty and cannot be attached.`
      continue
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      if (errEl) errEl.textContent = `${file.name} exceeds the 20 MB attachment limit.`
      continue
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const isImage = /^image\/(png|jpeg|webp|gif|avif)$/.test(file.type)
    const previewUrl = isImage ? URL.createObjectURL(file) : ""
    pendingTicketFiles = [...pendingTicketFiles, { id, file, previewUrl }]
  }
  renderPendingAttachments("ticket-pending-attachments", pendingTicketFiles)
}

async function ensureAttachmentBlobUrl(attachmentId) {
  if (hosted) return `/attachments/${attachmentId}`
  if (attachmentBlobUrls.has(attachmentId)) return attachmentBlobUrls.get(attachmentId)
  const response = await fetch(`/attachments/${attachmentId}`, {
    method: "GET",
    credentials: "omit",
    redirect: "error",
    headers: { Authorization: "Bearer " + key },
  })
  if (!response.ok) throw new Error(String(response.status))
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  attachmentBlobUrls.set(attachmentId, url)
  return url
}

function hydrateAttachmentImages() {
  if (hosted) return
  for (const img of el("detail").querySelectorAll("img[data-attachment-id]")) {
    const id = img.dataset.attachmentId
    if (!id || img.getAttribute("src")) continue
    ensureAttachmentBlobUrl(id).then(url => {
      if (img.isConnected && img.dataset.attachmentId === id) img.src = url
    }).catch(() => { /* ignore broken or revoked preview */ })
  }
}

async function uploadSingleAttachment(ticketId, rawFile) {
  const file = normalizeUploadFile(rawFile)
  if (!file || file.size === 0) {
    const err = new Error("400")
    err.detail = "Attachment file is empty."
    throw err
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    const err = new Error("413")
    err.detail = `${file.name} exceeds the 20 MB limit.`
    throw err
  }
  const form = new FormData()
  form.append("ticketId", ticketId)
  form.append("file", file, file.name)
  const response = await fetch("/attachments/upload", {
    method: "POST",
    credentials: hosted ? "same-origin" : "omit",
    redirect: "error",
    headers: hosted ? {} : { Authorization: "Bearer " + key },
    body: form,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const err = new Error(String(response.status))
    err.detail = payload?.error || "Could not upload attachment."
    throw err
  }
  clearCaches()
  return payload
}

async function uploadFilesToTicket(ticketId, fileList) {
  const files = Array.from(fileList ?? []).filter(Boolean)
  if (!files.length || !ticketId) return
  ticketMutation++
  let uploaded = 0
  let lastAttachment = null
  try {
    for (let i = 0; i < files.length; i++) {
      el("status").textContent = files.length > 1
        ? `Uploading attachment ${i + 1} of ${files.length}…`
        : `Uploading ${files[i].name || "attachment"}…`
      const res = await uploadSingleAttachment(ticketId, files[i])
      if (res?.attachment) {
        uploaded++
        lastAttachment = res.attachment
        if (currentTicket && currentTicket.id === ticketId) {
          currentTicket = {
            ...currentTicket,
            attachments: [...(currentTicket.attachments ?? []), res.attachment],
          }
          renderDetail(currentTicket, detailContext({ preserveState: true, forceOpenAttachments: true }))
          hydrateAttachmentImages()
        }
      }
    }
    const msg = uploaded === 1 && lastAttachment
      ? `Attached ${lastAttachment.filename} to ${ticketId}.`
      : `Attached ${uploaded} file(s) to ${ticketId}.`
    await load({ silent: true, preserve: true, refreshDetail: true, statusMessage: msg })
  } catch (error) {
    problem(error)
  }
}

async function downloadAttachmentById(attachmentId, filename = "attachment") {
  try {
    if (hosted) {
      const a = document.createElement("a")
      a.href = `/attachments/${attachmentId}/download`
      a.download = filename
      document.body.append(a)
      a.click()
      a.remove()
      return
    }
    const response = await fetch(`/attachments/${attachmentId}/download`, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: { Authorization: "Bearer " + key },
    })
    if (!response.ok) {
      const err = new Error(String(response.status))
      err.detail = "Could not download attachment."
      throw err
    }
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) {
    problem(error)
  }
}

async function openAttachmentLightbox(attachment) {
  if (!attachment) return
  lightboxAttachment = attachment
  el("lightbox-title").textContent = attachment.filename || attachment.title || "Attachment"
  el("lightbox-info").textContent = [
    formatFileSize(attachment.size),
    attachment.contentType,
  ].filter(Boolean).join(" · ")
  const img = el("lightbox-img")
  img.alt = attachment.filename || attachment.title || "Attachment"
  img.removeAttribute("src")
  lightboxDialog.showModal()
  try {
    const src = await ensureAttachmentBlobUrl(attachment.id)
    if (lightboxAttachment?.id === attachment.id) img.src = src
  } catch (error) {
    lightboxDialog.close()
    problem(error)
  }
}

function statusNames() {
  return (statuses.length ? statuses : DEFAULT_STATUSES).map(s => s.name)
}

function currentPersonAvatar() {
  return personAvatarData || el("person-avatar-url").value.trim()
}

function updatePersonPreview() {
  renderAvatarPreview("person-avatar-preview", {
    username: el("person-username").value.trim() || "?",
    displayName: el("person-display-name").value.trim(),
    avatar: currentPersonAvatar(),
    color: personColor,
  })
  el("person-avatar-clear").hidden = !currentPersonAvatar()
}

async function resizeAvatarFile(file) {
  if (!file) return ""
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("Please choose a PNG, JPEG, or WebP image.")
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("Image file must be under 5 MB.")
  }
  const sourceUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ""))
    reader.onerror = () => reject(new Error("Could not read image file."))
    reader.readAsDataURL(file)
  })
  const img = await new Promise((resolve, reject) => {
    const node = new Image()
    node.onload = () => resolve(node)
    node.onerror = () => reject(new Error("Could not decode image file."))
    node.src = sourceUrl
  })
  const size = 128
  const canvas = document.createElement("canvas")
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext("2d")
  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height)
  const sx = Math.floor(((img.naturalWidth || img.width) - side) / 2)
  const sy = Math.floor(((img.naturalHeight || img.height) - side) / 2)
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size)
  for (const mime of ["image/webp", "image/jpeg"]) {
    for (const quality of [0.86, 0.72, 0.55]) {
      const out = canvas.toDataURL(mime, quality)
      if (out.startsWith(`data:${mime};base64,`) && out.length <= 48000) return out
    }
  }
  const png = canvas.toDataURL("image/png")
  if (png.length <= 60000) return png
  throw new Error("Avatar image is still too large after resizing. Try a simpler image.")
}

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
  if (path === "login" || path === "list") keepSignedIn = Boolean(payload?.keepSignedIn)
  else if (path === "logout") keepSignedIn = false
  if (path !== "list" && path !== "brief" && path !== "login") clearCaches()
  clearTimeout(idle)
  if (path !== "logout" && !keepSignedIn) idle = setTimeout(() => {
    if (hosted) return signIn()
    clear()
    sessionStorage.removeItem("launch")
    el("status").textContent = "Session expired. Run aq open again."
  }, 30 * 60000)
  return payload
}

function closeOrgDialogs() {
  for (const d of [
    ticketDialog, cycleDialog, rolloverDialog, folderDialog, tagDialog,
    statusDialog, personDialog, manageDialog, lightboxDialog,
  ]) {
    if (d.open) d.close()
  }
  revokePendingTicketFiles()
  confirmDeleteKey = ""
  confirmDeleteTicketId = ""
  confirmDeleteAttachmentId = ""
  lightboxAttachment = null
}

function setPasswordVisible(visible) {
  const input = el("password")
  const toggle = el("password-toggle")
  if (!input || !toggle) return
  const show = Boolean(visible)
  input.type = show ? "text" : "password"
  toggle.setAttribute("aria-pressed", String(show))
  const label = show ? "Hide password" : "Show password"
  toggle.setAttribute("aria-label", label)
  toggle.title = label
}

function setStatus(text = "", { loading = false } = {}) {
  const box = el("status")
  if (!text) box.replaceChildren()
  else if (loading) box.replaceChildren(inlineLoading(text))
  else box.textContent = text
}

function setMessage(text = "", { loading = false } = {}) {
  const box = el("message")
  if (!text) box.replaceChildren()
  else if (loading) box.replaceChildren(inlineLoading(text))
  else box.textContent = text
}

function setSearching(active) {
  const busy = Boolean(active)
  if (!searchBox) return
  searchBox.classList.toggle("is-searching", busy)
  if (busy) searchBox.setAttribute("aria-busy", "true")
  else searchBox.removeAttribute("aria-busy")
}

function signIn(message = "", { loading = false } = {}) {
  clear()
  setPasswordVisible(false)
  setMessage(message, { loading })
  if (!dialog.open) dialog.showModal()
}

function clear() {
  clearTimeout(idle)
  closeOrgDialogs()
  closeInboxFilterMenu()
  clearCaches()
  listing++
  viewVersion++
  reading++
  loadingList = false
  loadingMore = false
  jumpingBottom = false
  statusReorderGen++
  statusReorderDirty = false
  statusReorderRollback = null
  statusReorderPromise = null
  movedStatusId = ""
  clearTimeout(movedStatusTimer)
  setManageBusy("")
  lastLanes = []
  hideRail = false
  hideInbox = false
  prevPaneState = { rail: false, inbox: false }
  syncPaneLayout()
  clearTimeout(timer)
  loadedQuery = undefined
  rows = []
  totalCount = 0
  statuses = DEFAULT_STATUSES
  people = []
  cycles = []
  folders = []
  tags = []
  clusters = []
  clusterMeta = null
  unclusteredCount = 0
  editable = false
  currentUser = ""
  selected = digest = null
  currentTicket = null
  confirmDeleteTicketId = ""
  confirmDeleteAttachmentId = ""
  revokeAllAttachmentBlobs()
  signedIn = false
  keepSignedIn = false
  lane = "All tickets"
  hideDone = false
  cycleId = ""
  folderId = ""
  clusterId = ""
  assigneeFilter = ""
  priorityFilter = ""
  sortOrder = "newest"
  selectedTags = []
  tagMode = "all"
  inboxTagQuery = ""
  inboxClusterQuery = ""
  sidebarClusterQuery = ""
  viewHistory = []
  viewHistoryIndex = -1
  search.value = ""
  if (el("list-sort")) el("list-sort").value = "newest"
  if (el("filter-tag-search")) el("filter-tag-search").value = ""
  if (el("filter-cluster-search")) el("filter-cluster-search").value = ""
  if (el("sidebar-cluster-search")) el("sidebar-cluster-search").value = ""
  updateHistoryButtons()
  setStatus("")
  setSearching(false)
  el("refresh").classList.remove("is-loading")
  el("refresh").disabled = false
  el("heading").textContent = lane
  el("count").textContent = ""
  el("account").textContent = "Sign in"
  for (const id of ORG_BUTTON_IDS) el(id).hidden = true
  resetRailSections()
  document.body.dataset.detail = "false"
  renderLanes([], lane, statuses)
  renderPeople([], "")
  renderCycles([], "")
  renderFolders([], "")
  renderTags([], [])
  renderClusters([], "", 0, "")
  renderContextBar({ cycle: null, folder: null, cluster: null, clusterId: "", tag: null, person: null, editable: false, cycleCount: 0 })
  renderFilterBar({ lane, hideDone, cycle: null, folder: null, cluster: null, cycleId: "", folderId: "", clusterId: "", assignee: "", person: null, priority: "", selectedTags: [], tagMode })
  refreshInboxFilterMenu()
  renderList([], null, { statuses, people, sort: sortOrder })
  renderDetail(null)
  syncListFooter()
  updateBrowseButtons()
}

function problem(error) {
  if (error.message === "401") {
    account = true
    signIn()
  } else if (error.message === "409") {
    el("status").textContent = error.detail || "Tickets changed. Refresh to load the latest copy."
  } else if (error.message === "400" || error.message === "404") {
    el("status").textContent = error.detail || "No ticket found or invalid search. Try 1 to 40 words."
  } else if (error.message === "413") {
    el("status").textContent = error.detail || "Attachment is too large (maximum 20 MB)."
  } else if (error.message === "403") {
    el("status").textContent = error.detail || "This session is read-only."
  } else {
    if (hosted) return signIn("Donket is unavailable. Try again in a moment.")
    clear()
    el("status").textContent = "Session unavailable. Run aq open again."
  }
}

function captureTicketSnapshot() {
  return {
    id: currentTicket?.id ?? null,
    ticket: currentTicket ? { ...currentTicket } : null,
    rows: rows.slice(),
    lastLanes: lastLanes.map(l => ({ ...l })),
  }
}

function restoreTicketSnapshot(snap) {
  if (!snap) return
  lastLanes = snap.lastLanes
  renderLanes(lastLanes, lane, statuses)
  rows = snap.rows
  const listWrap = el("list").parentElement
  const scrollTop = listWrap.scrollTop
  renderList(rows, selected, { statuses, people, sort: sortOrder })
  listWrap.scrollTop = scrollTop
  if (snap.ticket && selected === snap.id) {
    currentTicket = snap.ticket
    renderDetail(currentTicket, detailContext({ preserveState: true }))
    hydrateAttachmentImages()
    rememberBrief(currentTicket)
  }
  listCache.clear()
}

function adjustLaneCounts(prevTicket, nextTicket) {
  if (!prevTicket || !nextTicket || !lastLanes.length) return
  const wasArchived = Boolean(prevTicket.archivedAt)
  const nowArchived = Boolean(nextTicket.archivedAt)
  const prevStatus = prevTicket.status
  const nextStatus = nextTicket.status
  if (wasArchived === nowArchived && prevStatus === nextStatus) return
  const delta = new Map()
  const add = (name, n) => {
    if (!name) return
    delta.set(name, (delta.get(name) ?? 0) + n)
  }
  if (!wasArchived && nowArchived) {
    add("All tickets", -1)
    add(prevStatus, -1)
    add("Archived", 1)
  } else if (wasArchived && !nowArchived) {
    add("All tickets", 1)
    add(nextStatus, 1)
    add("Archived", -1)
  } else if (!wasArchived && !nowArchived && prevStatus !== nextStatus) {
    add(prevStatus, -1)
    add(nextStatus, 1)
  }
  if (!delta.size) return
  lastLanes = lastLanes.map(item => {
    const d = delta.get(item.name) ?? 0
    return d ? { ...item, count: Math.max(0, Number(item.count ?? 0) + d) } : item
  })
  renderLanes(lastLanes, lane, statuses)
  if (!el("inbox-filter-menu")?.hidden) refreshInboxFilterMenu()
}

function applyTicketPatch(updated, options = {}) {
  if (!updated || !currentTicket || currentTicket.id !== updated.id) return
  const prevTicket = currentTicket
  const nextAssignee = updated.assignee !== undefined ? updated.assignee : currentTicket.assignee
  const resolvedPerson = findPerson(people, nextAssignee)
  currentTicket = {
    ...currentTicket,
    ...updated,
    cycle: updated.cycle !== undefined ? updated.cycle : currentTicket.cycle,
    folder: updated.folder !== undefined ? updated.folder : currentTicket.folder,
    tags: updated.tags !== undefined ? updated.tags : currentTicket.tags,
    decisions: updated.decisions !== undefined ? updated.decisions : currentTicket.decisions,
    assigneePerson: resolvedPerson ? {
      id: resolvedPerson.id,
      username: resolvedPerson.username,
      displayName: resolvedPerson.displayName,
      avatar: resolvedPerson.avatar,
      color: resolvedPerson.color,
    } : null,
  }
  adjustLaneCounts(prevTicket, currentTicket)
  const idx = rows.findIndex(r => r.id === updated.id)
  if (idx >= 0) {
    const listWrap = el("list").parentElement
    const scrollTop = listWrap.scrollTop
    rows = rows.map((row, i) => i === idx ? {
      ...row,
      title: currentTicket.title,
      status: currentTicket.status,
      archivedAt: currentTicket.archivedAt,
      createdAt: currentTicket.createdAt ?? row.createdAt,
      updatedAt: currentTicket.updatedAt,
      assignee: currentTicket.assignee,
      assigneePerson: currentTicket.assigneePerson,
      cycleId: currentTicket.cycle?.id ?? null,
      cycleNumber: currentTicket.cycle?.number ?? null,
      cycleName: currentTicket.cycle?.name ?? null,
      folderId: currentTicket.folder?.id ?? null,
      folderName: currentTicket.folder?.name ?? null,
      folderColor: currentTicket.folder?.color ?? null,
      tags: currentTicket.tags ?? row.tags,
      source: currentTicket.source || row.source,
    } : row)
    renderList(rows, selected, { statuses, people, sort: sortOrder })
    listWrap.scrollTop = scrollTop
  }
  renderDetail(currentTicket, detailContext({ preserveState: true, ...options }))
  hydrateAttachmentImages()
  listCache.clear()
  rememberBrief(currentTicket)
}

async function select(id, open = true, {
  silent = false, clearCommentDraft = false, clearTagDraft = false, prefetched = false,
} = {}) {
  const version = ++reading
  const sameTicket = Boolean(id && currentTicket?.id === id)
  selected = id
  confirmDeleteTicketId = ""
  confirmDeleteAttachmentId = ""
  document.body.dataset.detail = String(open)
  el("list").querySelector("[aria-current]")?.removeAttribute("aria-current")
  const row = Array.from(el("list").children).find(item => item.dataset.id === id)
  if (row) {
    row.setAttribute("aria-current", "true")
    if (!silent) row.scrollIntoView({ block: "nearest" })
  }
  updateBrowseButtons()
  if (!id) {
    currentTicket = null
    if (hosted && signedIn) syncTicketUrl("")
    return renderDetail(null)
  }
  const cachedEntry = !silent && digest ? briefCache.get(id) : null
  const cachedTicket = cachedEntry && cachedEntry.digest === digest ? cachedEntry.ticket : null
  if (cachedTicket) {
    currentTicket = cachedTicket
    if (hosted && signedIn) syncTicketUrl(cachedTicket.id)
    renderDetail(cachedTicket, detailContext({
      preserveState: sameTicket,
      clearCommentDraft,
      clearTagDraft,
    }))
    hydrateAttachmentImages()
    if (prefetched) return
  } else if (!silent && !sameTicket) {
    renderDetailLoading("Loading ticket…")
  }
  try {
    const ticket = await api("brief", { id, digest })
    if (version !== reading) return
    currentTicket = ticket
    rememberBrief(ticket)
    if (hosted && signedIn) syncTicketUrl(ticket.id)
    renderDetail(ticket, detailContext({
      preserveState: silent || sameTicket || Boolean(cachedTicket),
      clearCommentDraft,
      clearTagDraft,
    }))
    hydrateAttachmentImages()
    if (!silent) setStatus("")
  } catch (error) {
    if (version !== reading) return
    if (!silent && !cachedTicket) {
      currentTicket = null
      renderDetail(null)
    }
    problem(error)
  }
}

async function load({
  more = false, refresh = false, preserve = false, silent = false, navigate = false,
  searching = false, fromHistory = false, refreshDetail = true, clearCommentDraft = false,
  clearTagDraft = false, statusMessage = "", limit,
} = {}) {
  if (more && (loadingMore || loadingList)) return
  clearTimeout(timer)
  const version = ++listing
  if (!more) {
    viewVersion++
    loadingList = !silent
    loadingMore = false
    jumpingBottom = false
    if (!silent) setSearching(searching)
    if (!silent && el("list-sentinel")) el("list-sentinel").hidden = true
    if (!silent && !fromHistory) recordViewHistory()
  }
  const query = search.value
  const cacheKey = listCacheKey(query)
  const show = document.body.dataset.detail === "true" && (refresh || preserve || silent)
  const listWrap = el("list").parentElement
  const prevListScroll = (silent || more) ? listWrap.scrollTop : 0
  const myTicketId = selected
  const myMutation = ticketMutation
  if (refresh) clearCaches()
  if (navigate) syncNavSelection()
  if (!more && !silent) reading++

  const cachedList = (!more && !refresh && !silent && digest) ? listCache.get(cacheKey) : null
  const servedFromCache = Boolean(cachedList && cachedList.digest === digest)

  const applyListData = async (data, { fromCache = false, revalidating = false } = {}) => {
    const isSilentPass = silent || revalidating
    const prevOrgSig = isSilentPass
      ? JSON.stringify([statuses, people, cycles, folders]) : ""
    const prevRowSig = revalidating
      ? JSON.stringify(rows.map(r => [r.id, r.status, r.createdAt, r.updatedAt, r.assignee, r.title, r.archivedAt])) : ""
    if (digest && data.snapshot?.digest && data.snapshot.digest !== digest) clearCaches()
    loadedQuery = query
    account = signedIn = data.account
    editable = !!data.editable
    if (typeof data.currentUser === "string" && data.currentUser) currentUser = data.currentUser
    digest = data.snapshot.digest
    statuses = data.statuses?.length ? data.statuses : DEFAULT_STATUSES
    people = data.people ?? []
    cycles = data.cycles ?? []
    folders = data.folders ?? []
    tags = data.tags ?? []
    clusters = data.clusters ?? []
    clusterMeta = data.clusterMeta ?? null
    unclusteredCount = data.unassigned?.cluster ?? 0
    if (data.firstTicket) rememberBrief(data.firstTicket, digest)
    if (!fromCache && !more) rememberList(cacheKey, data)
    const orgChanged = isSilentPass && JSON.stringify([statuses, people, cycles, folders]) !== prevOrgSig
    if (lane !== "All tickets" && lane !== "Archived" &&
        !data.lanes?.some(l => l.name === lane)) {
      lane = "All tickets"
    }
    if (cycleId && cycleId !== "none" && !cycles.some(c => c.id === cycleId)) cycleId = ""
    if (folderId && folderId !== "none" && !folders.some(f => f.id === folderId)) folderId = ""
    if (clusterId && clusterId !== "none" && !clusters.some(c => c.id === clusterId)) clusterId = ""
    if (assigneeFilter && assigneeFilter !== "none") {
      const matched = findPerson(people, assigneeFilter)
      if (matched) assigneeFilter = matched.username
    }
    if (selectedTags.length) {
      const known = new Map(tags.map(t => [t.name.toLowerCase(), t.name]))
      selectedTags = selectedTags.map(t => known.get(t.toLowerCase())).filter(Boolean)
    }
    const activeCycle = cycles.find(c => c.id === cycleId) ?? null
    const activeFolder = folders.find(f => f.id === folderId) ?? null
    const activeCluster = clusters.find(c => c.id === clusterId) ?? null
    const activePerson = assigneeFilter && assigneeFilter !== "none"
      ? (findPerson(people, assigneeFilter) ?? null) : null
    const activeTag = selectedTags.length === 1
      ? (tags.find(t => t.name.toLowerCase() === selectedTags[0].toLowerCase()) ?? null)
      : null

    el("account").textContent = account ? "Sign out" : "This device"
    for (const id of ORG_BUTTON_IDS) el(id).hidden = !editable
    el("heading").textContent = activeCycle?.name || activeFolder?.name ||
      activeCluster?.name || (clusterId === "none" ? "Unclustered tickets" : "") ||
      activePerson?.username || lane
    totalCount = Number(data.total ?? 0)
    el("count").textContent = totalCount.toLocaleString()
    const nextRows = more ? [...rows, ...data.rows] : data.rows
    const nextRowSig = revalidating
      ? JSON.stringify(nextRows.map(r => [r.id, r.status, r.createdAt, r.updatedAt, r.assignee, r.title, r.archivedAt])) : ""
    const rowsChanged = !revalidating || nextRowSig !== prevRowSig || orgChanged
    rows = nextRows
    if (rowsChanged) {
      lastLanes = data.lanes ?? []
      renderLanes(lastLanes, lane, statuses)
      renderPeople(people, assigneeFilter)
      renderCycles(cycles, cycleId)
      renderFolders(folders, folderId)
      renderTags(tags, selectedTags)
      renderClusters(clusters, clusterId, unclusteredCount, sidebarClusterQuery)
      renderContextBar({
        cycle: activeCycle, folder: activeFolder, cluster: activeCluster, clusterId,
        tag: activeTag, person: activePerson, editable, cycleCount: cycles.length,
      })
      renderFilterBar({
        lane, hideDone, cycle: activeCycle, folder: activeFolder, cluster: activeCluster,
        cycleId, folderId, clusterId,
        assignee: assigneeFilter, person: activePerson, priority: priorityFilter,
        selectedTags, tagMode,
      })
      refreshInboxFilterMenu()
      if (manageDialog.open) refreshManageDialog()
    }
    const inRows = rows.some(row => row.id === selected)
    const keepCurrent = isSilentPass && Boolean(selected && currentTicket?.id === selected)
    const keep = keepCurrent || ((more || refresh || preserve) && inRows)
    const id = (!more && pendingTicketId) ? pendingTicketId : (keep ? selected : rows[0]?.id)
    if (rowsChanged) {
      renderList(rows, id, { statuses, people, sort: sortOrder })
      if (isSilentPass || more) listWrap.scrollTop = prevListScroll
      else listWrap.scrollTop = 0
    }
    syncListFooter()
    updateBrowseButtons()
    if (viewHistory[viewHistoryIndex] && viewHistory[viewHistoryIndex].key === listCacheKey(query)) {
      viewHistory[viewHistoryIndex].label = describeViewState()
    }
    updateHistoryButtons()
    const rolloverNotice = formatRollovers(data.rollovers)
    const notice = [statusMessage, rolloverNotice].filter(Boolean).join(" ")
    if (!isSilentPass || notice) setStatus(notice)
    if (!more) {
      const hasPrefetched = Boolean(id && data.firstTicket?.id === id)
      if (pendingTicketId) {
        const targetId = pendingTicketId
        pendingTicketId = ""
        await select(targetId, true, { prefetched: hasPrefetched })
        if (notice && !el("status").textContent) setStatus(notice)
      } else if (revalidating) {
        if (rowsChanged && id && id !== selected) {
          await select(id, show && keep, { silent: true, prefetched: hasPrefetched })
        } else if (orgChanged && id && id === selected && currentTicket?.id === id) {
          renderDetail(currentTicket, detailContext({ preserveState: true }))
          hydrateAttachmentImages()
        }
      } else if (silent) {
        const needsBrief = Boolean(id && (refreshDetail || data.rollovers?.length))
        if (needsBrief && id === myTicketId && ticketMutation === myMutation) {
          await select(id, show, { silent: true, clearCommentDraft, clearTagDraft })
          if (notice && !el("status").textContent) setStatus(notice)
        } else if (!id) {
          currentTicket = null
          renderDetail(null)
        } else if (orgChanged && id === selected && currentTicket?.id === id) {
          renderDetail(currentTicket, detailContext({ preserveState: true }))
          hydrateAttachmentImages()
        }
      } else {
        await select(id, show && keep, { prefetched: hasPrefetched || fromCache })
        if (notice && !el("status").textContent) setStatus(notice)
      }
    }
  }

  if (servedFromCache) {
    await applyListData(cachedList.data, { fromCache: true })
    if (version !== listing) return
    setSearching(false)
  } else {
    if (!silent) {
      setStatus(refresh ? "Refreshing tickets…" : "", { loading: refresh })
      el("refresh").classList.add("is-loading")
      el("refresh").disabled = true
    }
    if (more) {
      loadingMore = true
      syncListFooter()
    }
    if (!more && !silent && (navigate || searching || !digest)) {
      const initialBoot = !digest
      if (searching) {
        renderListLoading(query.trim() ? "Searching tickets…" : "Hauling tickets…")
      } else {
        renderListLoading(refresh ? "Refreshing queue…" : "Hauling tickets…")
        renderDetailLoading(initialBoot ? "Hauling tickets…" : "Loading tickets…", {
          showWordmark: initialBoot,
        })
      }
    }
  }

  const pageLimit = Number.isSafeInteger(limit) && limit >= 1
    ? Math.min(limit, 500)
    : (!more && silent && preserve && rows.length > 50 ? Math.min(rows.length, 500) : 50)

  try {
    const data = await api("list", {
      query, lane, hideDone, cycleId, folderId, clusterId, assignee: assigneeFilter,
      priority: priorityFilter, sort: sortOrder, tags: selectedTags, tagMode,
      offset: more ? rows.length : 0,
      limit: pageLimit,
      digest: more ? digest : undefined, refresh,
      ...(silent && !refreshDetail ? { includeFirstTicket: false } : {}),
    })
    if (version !== listing) return
    await applyListData(data, { revalidating: servedFromCache })
  } catch (error) {
    if (version !== listing) return
    if (!more && !silent && error.message === "400") {
      rows = []
      totalCount = 0
      selected = null
      renderList([], null, { statuses, people, sort: sortOrder })
      renderDetail(null)
      el("count").textContent = "0"
      syncListFooter()
    }
    problem(error)
  } finally {
    if (version === listing && !silent) {
      setSearching(false)
      el("refresh").classList.remove("is-loading")
      el("refresh").disabled = false
    }
    if (version === listing) {
      if (!more) loadingList = false
      if (more) loadingMore = false
      syncListFooter()
    }
  }
}

function toggleTagFilter(tagName) {
  const key = tagName.toLowerCase()
  const idx = selectedTags.findIndex(t => t.toLowerCase() === key)
  if (idx >= 0) selectedTags = selectedTags.filter((_, i) => i !== idx)
  else selectedTags = [...selectedTags, tagName]
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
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
  const allStatuses = statusNames()
  const defaultStatus = editing
    ? ticket.status
    : (allStatuses.includes(lane) ? lane : (allStatuses.includes("Todo") ? "Todo" : allStatuses[0]))
  const statusOptions = allStatuses.includes(defaultStatus) || !defaultStatus
    ? allStatuses : [defaultStatus, ...allStatuses]
  statusSelect.replaceChildren(...statusOptions.map(s => {
    const opt = document.createElement("option")
    opt.value = s
    opt.textContent = s
    if (s === defaultStatus) opt.selected = true
    return opt
  }))

  el("ticket-priority").value = String(priorityValue(ticket?.priority))
  el("ticket-assignee").value = ticket?.assigneePerson?.username ?? ticket?.assignee ?? ""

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
  revokePendingTicketFiles()
  el("ticket-attachment-input").value = ""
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
    `Move incomplete tickets from #${source.number} ${source.name} into another cycle. Completed, cancelled and archived tickets stay put.`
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
    tab: manageTab, statuses, people, cycles, folders, tags,
    clusters, clusterMeta, filter: manageFilter, confirmKey: confirmDeleteKey, movedStatusId,
  })
}

function openManageModal(tab = "cycles") {
  manageTab = tab
  confirmDeleteKey = ""
  el("manage-error").textContent = ""
  el("manage-filter").value = manageFilter
  refreshManageDialog()
  if (!manageDialog.open) manageDialog.showModal()
}

function openStatusModal(status = null) {
  el("status-error").textContent = ""
  const editing = !!status
  el("status-id").value = status?.id ?? ""
  el("status-dialog-title").textContent = editing ? "Edit status" : "New status"
  el("status-save").textContent = editing ? "Save changes" : "Create status"
  el("status-name").value = status?.name ?? ""
  el("status-category").value = status?.category ?? "todo"
  statusColor = status?.color ?? "slate"
  renderSwatches("status-colors", statusColor)
  statusDialog.showModal()
  el("status-name").focus()
}

function openPersonModal(person = null) {
  el("person-error").textContent = ""
  const editing = Boolean(person?.id)
  el("person-id").value = person?.id ?? ""
  el("person-dialog-title").textContent = editing ? "Edit person" : "New person"
  el("person-save").textContent = editing ? "Save changes" : "Add person"
  const rawName = person?.username ?? ""
  const looksLikeEmail = !editing && rawName.includes("@") && !person?.email
  el("person-username").value = looksLikeEmail ? rawName.split("@")[0] : rawName
  el("person-display-name").value = person?.displayName ?? ""
  el("person-email").value = person?.email || (looksLikeEmail ? rawName : "")
  const existingAvatar = person?.avatar ?? ""
  if (existingAvatar.startsWith("data:")) {
    personAvatarData = existingAvatar
    el("person-avatar-url").value = ""
  } else {
    personAvatarData = ""
    el("person-avatar-url").value = existingAvatar
  }
  el("person-avatar-file").value = ""
  personColor = person?.color ?? "pine"
  renderSwatches("person-colors", personColor)
  updatePersonPreview()
  personDialog.showModal()
  el("person-username").focus()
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
  await load({ silent: true, preserve: true, refreshDetail: true })
}

async function deleteFolderById(id) {
  await api("folders", { action: "delete", id })
  if (folderId === id) folderId = ""
  confirmDeleteKey = ""
  await load({ silent: true, preserve: true, refreshDetail: true })
}

async function deleteTagByName(name) {
  await api("tags", { action: "delete", name })
  confirmDeleteKey = ""
  await load({ silent: true, preserve: true, refreshDetail: true })
}

async function deleteStatusById(id) {
  if (statusReorderPromise) await statusReorderPromise
  const target = statuses.find(s => s.id === id)
  await api("statuses", { action: "delete", id })
  if (target && lane === target.name) lane = "All tickets"
  confirmDeleteKey = ""
  await load({ silent: true, preserve: true, refreshDetail: true })
}

async function deletePersonById(id) {
  const target = people.find(p => p.id === id)
  await api("people", { action: "delete", id })
  if (target && assigneeFilter.toLowerCase() === target.username.toLowerCase()) assigneeFilter = ""
  confirmDeleteKey = ""
  await load({ silent: true, preserve: true, refreshDetail: true })
}

async function recomputeClustersNow(includeArchived) {
  setStatus("Recomputing clusters…", { loading: true })
  const payload = {
    action: "recompute",
    ...(typeof includeArchived === "boolean" ? { includeArchived } : {}),
  }
  try {
    const res = await api("clusters", payload)
    const count = res?.meta?.clusterCount ?? res?.clusters?.length ?? 0
    await load({
      silent: true, preserve: true, refreshDetail: true,
      statusMessage: `Cluster analysis updated (${count} cluster${count === 1 ? "" : "s"}).`,
    })
  } catch (err) {
    setStatus("")
    throw err
  }
}

el("refresh").onclick = () => load({ refresh: true })
el("toggle-rail").onclick = toggleRailPane
el("toggle-inbox").onclick = toggleInboxPane
el("toggle-fullscreen").onclick = toggleFullscreenTicket
el("jump-bottom").onclick = () => void jumpToBottom()
el("jump-top").onclick = jumpToTop
el("list-sort").onchange = event => {
  sortOrder = event.target.value || "newest"
  loadedQuery = undefined
  void load({ navigate: true })
}
el("inbox-filter-btn").onclick = () => {
  const menu = el("inbox-filter-menu")
  const opening = menu.hidden
  if (opening) {
    closePropMenus()
    refreshInboxFilterMenu()
    menu.hidden = false
    el("inbox-filter-btn").setAttribute("aria-expanded", "true")
  } else {
    closeInboxFilterMenu()
  }
}
el("inbox-filter-reset").onclick = () => clearAllFilters()
el("toggle-hide-done").onclick = () => {
  setHideDone(!hideDone)
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-hide-done").onchange = event => {
  setHideDone(event.target.checked)
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-status").onchange = event => {
  lane = event.target.value || "All tickets"
  if (hideDone && isTerminalLane(lane)) setHideDone(false)
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-priority").onchange = event => {
  priorityFilter = event.target.value
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-assignee").onchange = event => {
  assigneeFilter = event.target.value
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-folder").onchange = event => {
  folderId = event.target.value
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-cycle").onchange = event => {
  cycleId = event.target.value
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("filter-cluster-search").oninput = event => {
  inboxClusterQuery = event.target.value
  refreshInboxFilterMenu()
}
el("inbox-filter-cluster-clear").onclick = () => {
  if (!clusterId) return
  clusterId = ""
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("inbox-filter-clusters-list").onclick = event => {
  const btn = event.target.closest("[data-filter-cluster]")
  if (!btn) return
  const target = btn.dataset.filterCluster
  clusterId = clusterId === target ? "" : target
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}
el("sidebar-cluster-search").oninput = event => {
  sidebarClusterQuery = event.target.value
  renderClusters(clusters, clusterId, unclusteredCount, sidebarClusterQuery)
}
el("sidebar-cluster-search").onkeydown = event => {
  if (event.key !== "Escape") return
  event.preventDefault()
  event.stopPropagation()
  if (sidebarClusterQuery) {
    sidebarClusterQuery = ""
    event.currentTarget.value = ""
    renderClusters(clusters, clusterId, unclusteredCount, "")
  } else {
    event.currentTarget.blur()
  }
}
el("filter-tag-search").oninput = event => {
  inboxTagQuery = event.target.value
  refreshInboxFilterMenu()
}
el("inbox-filter-tag-mode").onclick = () => {
  tagMode = tagMode === "all" ? "any" : "all"
  loadedQuery = undefined
  void load({ navigate: true })
}
el("inbox-filter-tags-list").onclick = event => {
  const btn = event.target.closest("[data-filter-tag]")
  if (btn) toggleTagFilter(btn.dataset.filterTag)
}
el("inbox-filter-menu").addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closeInboxFilterMenu()
    el("inbox-filter-btn")?.focus()
  }
})
{
  const listWrap = el("list").parentElement
  listWrap.addEventListener("scroll", () => {
    const jumpTopBtn = el("jump-top")
    if (jumpTopBtn) jumpTopBtn.hidden = !rows.length || listWrap.scrollTop < 240
    if (hasMore() && !loadingList && !loadingMore && !jumpingBottom &&
        listWrap.scrollTop + listWrap.clientHeight >= listWrap.scrollHeight - 240) {
      void load({ more: true })
    }
  }, { passive: true })
  if (typeof IntersectionObserver !== "undefined") {
    const sentinelObserver = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting) && hasMore() && !loadingList && !loadingMore && !jumpingBottom) {
        void load({ more: true })
      }
    }, { root: listWrap, rootMargin: "220px 0px" })
    sentinelObserver.observe(el("list-sentinel"))
  }
}
el("filter-back").onclick = () => stepViewHistory(-1)
el("filter-forward").onclick = () => stepViewHistory(1)
el("prev-ticket").onclick = () => stepTicket(-1)
el("next-ticket").onclick = () => stepTicket(1)
el("new-ticket").onclick = () => openTicketModal()
el("new-status").onclick = () => openStatusModal()
el("new-person").onclick = () => openPersonModal()
el("new-cycle").onclick = () => openCycleModal()
el("new-folder").onclick = () => openFolderModal()
el("new-tag").onclick = () => openTagModal()
for (const id of [
  "manage-statuses", "manage-people", "manage-cycles", "manage-folders", "manage-tags", "manage-clusters",
]) {
  el(id).onclick = () => openManageModal(el(id).dataset.openManage)
}

document.querySelector(".rail-scroll").addEventListener("click", event => {
  const toggle = event.target.closest("[data-toggle-section]")
  if (!toggle) return
  const name = toggle.dataset.toggleSection
  const expanded = toggle.getAttribute("aria-expanded") === "true"
  setRailSection(name, !expanded)
})

el("sidebar").onclick = event => {
  const button = event.target.closest("[data-lane]")
  if (!button) return
  lane = button.dataset.lane
  if (hideDone && isTerminalLane(lane)) setHideDone(false)
  loadedQuery = undefined
  void load({ navigate: true })
}

el("people-nav").onclick = event => {
  const button = event.target.closest("[data-person]")
  if (!button) return
  const target = button.dataset.person
  assigneeFilter = assigneeFilter.toLowerCase() === target.toLowerCase() ? "" : target
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}

el("cycles-nav").onclick = event => {
  const button = event.target.closest("[data-cycle]")
  if (!button) return
  cycleId = cycleId === button.dataset.cycle ? "" : button.dataset.cycle
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}

el("folders-nav").onclick = event => {
  const button = event.target.closest("[data-folder]")
  if (!button) return
  folderId = folderId === button.dataset.folder ? "" : button.dataset.folder
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}

el("tags-nav").onclick = event => {
  const button = event.target.closest("[data-filter-tag]")
  if (button) toggleTagFilter(button.dataset.filterTag)
}

el("clusters-nav").onclick = event => {
  const button = event.target.closest("[data-cluster]")
  if (!button) return
  clusterId = clusterId === button.dataset.cluster ? "" : button.dataset.cluster
  loadedQuery = undefined
  document.body.dataset.detail = "false"
  void load({ navigate: true })
}

el("context-bar").onclick = async event => {
  const editPersonId = event.target.closest("[data-edit-person-id]")
  if (editPersonId) {
    return openPersonModal(people.find(p => p.id === editPersonId.dataset.editPersonId))
  }
  const editPersonName = event.target.closest("[data-edit-person-name]")
  if (editPersonName) {
    return openPersonModal(findPerson(people, editPersonName.dataset.editPersonName)
      ?? { username: editPersonName.dataset.editPersonName })
  }
  const delPerson = event.target.closest("[data-delete-person]")
  if (delPerson) {
    try {
      await deletePersonById(delPerson.dataset.deletePerson)
    } catch (error) { problem(error) }
    return
  }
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
    return
  }
  if (event.target.closest("[data-recompute-clusters]")) {
    try {
      await recomputeClustersNow()
    } catch (error) { problem(error) }
  }
}

el("filter-bar").onclick = event => {
  if (event.target.closest("[data-clear-hide-done]")) {
    setHideDone(false)
    loadedQuery = undefined
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-status]")) {
    lane = "All tickets"
    loadedQuery = undefined
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-priority]")) {
    priorityFilter = ""
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-assignee]")) {
    assigneeFilter = ""
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-cycle]")) {
    cycleId = ""
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-folder]")) {
    folderId = ""
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-cluster]")) {
    clusterId = ""
    return void load({ navigate: true })
  }
  const tagBtn = event.target.closest("[data-filter-tag]")
  if (tagBtn) return toggleTagFilter(tagBtn.dataset.filterTag)
  if (event.target.closest("[data-toggle-tag-mode]")) {
    tagMode = tagMode === "all" ? "any" : "all"
    return void load({ navigate: true })
  }
  if (event.target.closest("[data-clear-filters]")) {
    clearAllFilters()
  }
}

el("workspace").addEventListener("click", async event => {
  const stepBtn = event.target.closest("[data-step-ticket]")
  if (stepBtn) {
    void stepTicket(Number(stepBtn.dataset.stepTicket))
    return
  }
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
    const myMutation = ++ticketMutation
    const snap = captureTicketSnapshot()
    const nowIso = new Date().toISOString()
    const msg = currentlyArchived ? `Restored ${id}.` : `Archived ${id}.`
    if (currentTicket && currentTicket.id === id) {
      applyTicketPatch({ id, archivedAt: currentlyArchived ? null : nowIso, updatedAt: nowIso })
    }
    setStatus(msg)
    try {
      const saved = await api("ticket", { action: "update", id, archived: !currentlyArchived })
      if (myMutation === ticketMutation) {
        applyTicketPatch(saved)
        await load({ silent: true, preserve: true, refreshDetail: false, statusMessage: msg })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
    return
  }
  const delTicket = event.target.closest("[data-delete-ticket]")
  if (delTicket) {
    const id = delTicket.dataset.deleteTicket
    if (confirmDeleteTicketId !== id) {
      confirmDeleteTicketId = id
      if (currentTicket) {
        renderDetail(currentTicket, detailContext({ preserveState: true }))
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
    const id = removeTag.dataset.ticketId
    const tag = removeTag.dataset.removeTag
    const myMutation = ++ticketMutation
    const snap = captureTicketSnapshot()
    if (currentTicket && currentTicket.id === id) {
      const existing = currentTicket.tags ?? (currentTicket.labels ?? []).map(label => ({
        name: label, color: "slate", source: "linear",
      }))
      const nextTags = existing.filter(t => t.name.toLowerCase() !== tag.toLowerCase())
      applyTicketPatch({ id, tags: nextTags })
    }
    try {
      await api("ticket", { action: "remove-tag", id, tag })
      if (myMutation === ticketMutation) {
        await load({ silent: true, preserve: true, refreshDetail: false })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
    return
  }
  const detailTag = event.target.closest("#detail [data-filter-tag]")
  if (detailTag) return toggleTagFilter(detailTag.dataset.filterTag)
  const detailPerson = event.target.closest("#detail [data-person]")
  if (detailPerson) {
    assigneeFilter = detailPerson.dataset.person
    document.body.dataset.detail = "false"
    return void load()
  }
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
  const detailCluster = event.target.closest("#detail [data-cluster]")
  if (detailCluster) {
    clusterId = detailCluster.dataset.cluster
    setRailSection("clusters", true)
    document.body.dataset.detail = "false"
    return void load()
  }
  const button = event.target.closest("[data-id]")
  if (button) void select(button.dataset.id)
})

function closePropMenus(except = null) {
  for (const menu of document.querySelectorAll(".prop-menu:not([hidden])")) {
    if (menu === except) continue
    menu.hidden = true
    menu.classList.remove("open-up")
    const trigger = menu.parentElement?.querySelector("[data-prop-trigger]")
    if (trigger) trigger.setAttribute("aria-expanded", "false")
  }
}

async function applyPropSelection(field, id, value) {
  if (!field || !id) return
  const myMutation = ++ticketMutation
  const snap = captureTicketSnapshot()
  const nowIso = new Date().toISOString()
  if (field === "status") {
    if (currentTicket && currentTicket.id === id) {
      const history = Array.isArray(currentTicket.stateHistory)
        ? currentTicket.stateHistory.map(e => ({ ...e })) : []
      if (value !== currentTicket.status) {
        if (history.length && !history.at(-1).endedAt) history.at(-1).endedAt = nowIso
        history.push({ state: value, startedAt: nowIso })
      }
      applyTicketPatch({ id, status: value, stateHistory: history, updatedAt: nowIso })
    }
    try {
      const saved = await api("ticket", { action: "update", id, status: value })
      if (myMutation === ticketMutation) {
        applyTicketPatch(saved)
        await load({ silent: true, preserve: true, refreshDetail: false })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
    return
  }
  if (field === "priority") {
    const num = Number(value)
    if (currentTicket && currentTicket.id === id) {
      applyTicketPatch({
        id,
        priority: { value: num, name: PRIORITY_NAMES[num] ?? "None" },
        updatedAt: nowIso,
      })
    }
    try {
      const saved = await api("ticket", { action: "update", id, priority: num })
      if (myMutation === ticketMutation) {
        applyTicketPatch(saved)
        await load({ silent: true, preserve: true, refreshDetail: false })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
    return
  }
  if (field === "assignee") {
    if (currentTicket && currentTicket.id === id) {
      applyTicketPatch({ id, assignee: value || null, updatedAt: nowIso })
    }
    try {
      const saved = await api("ticket", { action: "update", id, assignee: value || null })
      if (myMutation === ticketMutation) {
        applyTicketPatch(saved)
        await load({ silent: true, preserve: true, refreshDetail: false })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
    return
  }
  if (field === "cycle") {
    const nextCycleId = value || null
    if (currentTicket && currentTicket.id === id) {
      applyTicketPatch({
        id,
        cycle: nextCycleId ? (cycles.find(c => c.id === nextCycleId) ?? null) : null,
      })
    }
    try {
      await api("ticket", { action: "set-cycle", id, cycleId: nextCycleId })
      if (myMutation === ticketMutation) {
        await load({ silent: true, preserve: true, refreshDetail: false })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
    return
  }
  if (field === "folder") {
    const nextFolderId = value || null
    if (currentTicket && currentTicket.id === id) {
      applyTicketPatch({
        id,
        folder: nextFolderId ? (folders.find(f => f.id === nextFolderId) ?? null) : null,
      })
    }
    try {
      await api("ticket", { action: "set-folder", id, folderId: nextFolderId })
      if (myMutation === ticketMutation) {
        await load({ silent: true, preserve: true, refreshDetail: false })
      }
    } catch (error) {
      if (myMutation === ticketMutation) restoreTicketSnapshot(snap)
      else void load({ silent: true, preserve: true, refreshDetail: true })
      problem(error)
    }
  }
}

document.addEventListener("click", event => {
  const path = typeof event.composedPath === "function" ? event.composedPath() : []
  if (!event.target.closest(".prop-dropdown") &&
      !path.some(node => node?.classList?.contains?.("prop-dropdown"))) closePropMenus()
  if (!event.target.closest(".inbox-filter-wrap") &&
      !path.some(node => node?.classList?.contains?.("inbox-filter-wrap"))) closeInboxFilterMenu()
})

el("detail").addEventListener("click", async event => {
  const attachTrigger = event.target.closest("[data-attach-trigger]")
  if (attachTrigger) {
    const fileInput = el("detail").querySelector("[data-attach-file-input]")
    if (fileInput) fileInput.click()
    return
  }
  const previewBtn = event.target.closest("[data-preview-attachment]")
  if (previewBtn) {
    const attId = previewBtn.dataset.previewAttachment
    const item = (currentTicket?.attachments ?? []).find(a => a.id === attId)
    if (item) await openAttachmentLightbox(item)
    return
  }
  const downloadBtn = event.target.closest("[data-download-attachment]")
  if (downloadBtn) {
    await downloadAttachmentById(downloadBtn.dataset.downloadAttachment, downloadBtn.dataset.filename)
    return
  }
  const deleteAtt = event.target.closest("[data-delete-attachment]")
  if (deleteAtt) {
    const attId = deleteAtt.dataset.deleteAttachment
    const ticketId = deleteAtt.dataset.ticketId
    if (confirmDeleteAttachmentId !== attId) {
      confirmDeleteAttachmentId = attId
      if (currentTicket) {
        renderDetail(currentTicket, detailContext({ preserveState: true }))
        hydrateAttachmentImages()
      }
      return
    }
    ticketMutation++
    try {
      await api("attachments", { action: "delete", id: attId, ticketId })
      confirmDeleteAttachmentId = ""
      const cached = attachmentBlobUrls.get(attId)
      if (cached) {
        URL.revokeObjectURL(cached)
        attachmentBlobUrls.delete(attId)
      }
      if (currentTicket && currentTicket.id === ticketId) {
        currentTicket = {
          ...currentTicket,
          attachments: (currentTicket.attachments ?? []).filter(a => a.id !== attId),
        }
        renderDetail(currentTicket, detailContext({ preserveState: true }))
        hydrateAttachmentImages()
      }
      await load({ silent: true, preserve: true, refreshDetail: true, statusMessage: "Deleted attachment." })
    } catch (error) { problem(error) }
    return
  }
  const trigger = event.target.closest("[data-prop-trigger]")
  if (trigger) {
    const menu = trigger.parentElement?.querySelector(".prop-menu")
    if (!menu) return
    const opening = menu.hidden
    closePropMenus(opening ? menu : null)
    if (opening) {
      menu.hidden = false
      trigger.setAttribute("aria-expanded", "true")
      const rect = trigger.getBoundingClientRect()
      const spaceBelow = window.innerHeight - rect.bottom
      menu.classList.toggle("open-up", spaceBelow < 260 && rect.top > spaceBelow)
      const current = menu.querySelector("[aria-selected='true']") || menu.querySelector(".prop-option")
      current?.focus({ preventScroll: true })
    } else {
      menu.hidden = true
      menu.classList.remove("open-up")
      trigger.setAttribute("aria-expanded", "false")
    }
    return
  }
  const option = event.target.closest("[data-prop-field]")
  if (option) {
    const { propField, ticketId, value } = option.dataset
    const triggerBtn = option.closest(".prop-dropdown")?.querySelector("[data-prop-trigger]")
    closePropMenus()
    triggerBtn?.focus({ preventScroll: true })
    if (triggerBtn && triggerBtn.dataset.value === value) return
    await applyPropSelection(propField, ticketId, value)
  }
})

el("detail").addEventListener("keydown", event => {
  const menu = event.target.closest(".prop-menu")
  if (!menu) return
  const options = Array.from(menu.querySelectorAll(".prop-option"))
  if (!options.length) return
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    const idx = options.indexOf(document.activeElement)
    const next = event.key === "ArrowDown"
      ? (idx + 1) % options.length
      : (idx - 1 + options.length) % options.length
    options[next].focus()
  } else if (event.key === "Home") {
    event.preventDefault()
    options[0].focus()
  } else if (event.key === "End") {
    event.preventDefault()
    options.at(-1).focus()
  } else if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    const triggerBtn = menu.parentElement?.querySelector("[data-prop-trigger]")
    closePropMenus()
    triggerBtn?.focus({ preventScroll: true })
  }
})

el("detail").addEventListener("submit", async event => {
  const commentForm = event.target.closest("[data-add-comment-form]")
  if (commentForm) {
    event.preventDefault()
    const input = commentForm.querySelector("textarea")
    const id = commentForm.dataset.addCommentForm
    const body = input.value.trim()
    if (!body) return
    const myMutation = ++ticketMutation
    const snap = captureTicketSnapshot()
    const nowIso = new Date().toISOString()
    const tempId = "pending-" + myMutation
    input.value = ""
    if (currentTicket && currentTicket.id === id) {
      const optimisticComment = {
        id: tempId,
        author: currentUser || "Leisure user",
        body,
        createdAt: nowIso,
      }
      applyTicketPatch({
        id,
        comments: [...(currentTicket.comments ?? []), optimisticComment],
        updatedAt: nowIso,
      }, { clearCommentDraft: true })
    }
    try {
      const res = await api("ticket", { action: "comment", id, body })
      if (res?.ticket && currentTicket?.id === id) {
        if (myMutation === ticketMutation) {
          applyTicketPatch(res.ticket)
          await load({ silent: true, preserve: true, refreshDetail: false })
        } else if (res.comment) {
          const patched = (currentTicket.comments ?? []).map(c => c.id === tempId ? res.comment : c)
          applyTicketPatch({ id, comments: patched })
        }
      } else if (myMutation === ticketMutation) {
        await load({ silent: true, preserve: true, refreshDetail: true, clearCommentDraft: true })
      }
    } catch (error) {
      if (myMutation === ticketMutation) {
        restoreTicketSnapshot(snap)
        const box = el("detail").querySelector("[data-add-comment-form] textarea")
        if (box && !box.value) box.value = body
      } else {
        void load({ silent: true, preserve: true, refreshDetail: true })
      }
      problem(error)
    }
    return
  }
  const form = event.target.closest("[data-add-tag-form]")
  if (!form) return
  event.preventDefault()
  const input = form.querySelector("input")
  const id = form.dataset.addTagForm
  const value = input.value.trim()
  if (!value) return
  const myMutation = ++ticketMutation
  const snap = captureTicketSnapshot()
  input.value = ""
  if (currentTicket && currentTicket.id === id) {
    const existing = currentTicket.tags ?? (currentTicket.labels ?? []).map(label => ({
      name: label, color: "slate", source: "linear",
    }))
    if (!existing.some(t => t.name.toLowerCase() === value.toLowerCase())) {
      const known = tags.find(t => t.name.toLowerCase() === value.toLowerCase())
      const nextTags = [...existing, {
        name: known?.name ?? value,
        color: known?.color ?? "slate",
        source: "custom",
      }].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
      applyTicketPatch({ id, tags: nextTags }, { clearTagDraft: true })
    }
  }
  try {
    const res = await api("ticket", { action: "add-tag", id, tag: value })
    if (myMutation === ticketMutation) {
      if (res?.tag && currentTicket?.id === id) {
        const currentTags = currentTicket.tags ?? []
        const updatedTags = currentTags.map(t =>
          t.name.toLowerCase() === value.toLowerCase()
            ? { ...t, name: res.tag, color: res.color || t.color }
            : t,
        )
        applyTicketPatch({ id, tags: updatedTags })
      }
      await load({ silent: true, preserve: true, refreshDetail: false })
    }
  } catch (error) {
    if (myMutation === ticketMutation) {
      restoreTicketSnapshot(snap)
      const box = el("detail").querySelector("[data-add-tag-form] input")
      if (box && !box.value) box.value = value
    } else {
      void load({ silent: true, preserve: true, refreshDetail: true })
    }
    problem(error)
  }
})

el("detail").addEventListener("change", async event => {
  const fileInput = event.target.closest("[data-attach-file-input]")
  if (!fileInput || !fileInput.files?.length) return
  const ticketId = fileInput.dataset.attachFileInput
  const files = Array.from(fileInput.files)
  fileInput.value = ""
  await uploadFilesToTicket(ticketId, files)
})

el("detail").addEventListener("dragover", event => {
  if (!editable || !currentTicket || !event.dataTransfer?.types?.includes("Files")) return
  event.preventDefault()
  event.dataTransfer.dropEffect = "copy"
  el("detail").classList.add("is-drag-over")
})

el("detail").addEventListener("dragleave", event => {
  if (!el("detail").contains(event.relatedTarget)) {
    el("detail").classList.remove("is-drag-over")
  }
})

el("detail").addEventListener("drop", async event => {
  el("detail").classList.remove("is-drag-over")
  if (!editable || !currentTicket || !event.dataTransfer?.files?.length) return
  event.preventDefault()
  await uploadFilesToTicket(currentTicket.id, event.dataTransfer.files)
})

// Modal forms
el("lightbox-close").onclick = () => lightboxDialog.close()
lightboxDialog.onclose = () => {
  lightboxAttachment = null
  el("lightbox-img").removeAttribute("src")
}
el("lightbox-download").onclick = () => {
  if (lightboxAttachment) {
    void downloadAttachmentById(lightboxAttachment.id, lightboxAttachment.filename || lightboxAttachment.title)
  }
}

el("ticket-attachment-input").onchange = event => {
  if (event.target.files?.length) {
    addPendingTicketFiles(event.target.files)
    event.target.value = ""
  }
}
el("ticket-pending-attachments").onclick = event => {
  const removeBtn = event.target.closest("[data-remove-pending-attachment]")
  if (!removeBtn) return
  const removeId = removeBtn.dataset.removePendingAttachment
  const target = pendingTicketFiles.find(item => item.id === removeId)
  if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
  pendingTicketFiles = pendingTicketFiles.filter(item => item.id !== removeId)
  renderPendingAttachments("ticket-pending-attachments", pendingTicketFiles)
}
el("ticket-attachments-field").addEventListener("dragover", event => {
  if (!event.dataTransfer?.types?.includes("Files")) return
  event.preventDefault()
  event.dataTransfer.dropEffect = "copy"
  el("ticket-attachments-field").classList.add("is-drag-over")
})
el("ticket-attachments-field").addEventListener("dragleave", event => {
  if (!el("ticket-attachments-field").contains(event.relatedTarget)) {
    el("ticket-attachments-field").classList.remove("is-drag-over")
  }
})
el("ticket-attachments-field").addEventListener("drop", event => {
  el("ticket-attachments-field").classList.remove("is-drag-over")
  if (!event.dataTransfer?.files?.length) return
  event.preventDefault()
  addPendingTicketFiles(event.dataTransfer.files)
})

document.addEventListener("paste", event => {
  if (!editable) return
  const items = Array.from(event.clipboardData?.items ?? [])
  const files = items
    .filter(item => item.kind === "file")
    .map(item => item.getAsFile())
    .filter(Boolean)
  if (!files.length) return
  if (ticketDialog.open) {
    event.preventDefault()
    addPendingTicketFiles(files)
    return
  }
  if (document.querySelector("dialog[open]") || !currentTicket) return
  event.preventDefault()
  void uploadFilesToTicket(currentTicket.id, files)
})

el("ticket-cancel").onclick = () => {
  revokePendingTicketFiles()
  ticketDialog.close()
}
ticketDialog.onclose = () => revokePendingTicketFiles()
el("ticket-desc-write").onclick = () => setTicketDescMode("write")
el("ticket-desc-preview-tab").onclick = () => setTicketDescMode("preview")
el("ticket-form").onsubmit = async event => {
  event.preventDefault()
  el("ticket-error").textContent = ""
  const uuid = el("ticket-uuid").value
  const queued = pendingTicketFiles.map(item => item.file)
  const payload = {
    action: uuid ? "update" : "create",
    ...(uuid ? { uuid } : {}),
    title: el("ticket-title").value,
    description: el("ticket-desc").value,
    status: el("ticket-status").value,
    priority: Number(el("ticket-priority").value),
    assignee: el("ticket-assignee").value,
    cycleId: el("ticket-cycle").value || null,
    folderId: el("ticket-folder").value || null,
    ...(uuid ? {} : { tags: el("ticket-tags").value }),
  }
  try {
    const saved = await api("ticket", payload)
    let uploadWarning = ""
    if (saved?.id && queued.length) {
      let ok = 0
      for (const file of queued) {
        try {
          await uploadSingleAttachment(saved.id, file)
          ok++
        } catch (err) {
          uploadWarning = err.detail || "Some attachments could not be uploaded."
        }
      }
      if (ok && !uploadWarning) {
        uploadWarning = ok === 1 ? " Attached 1 file." : ` Attached ${ok} files.`
      }
    }
    revokePendingTicketFiles()
    ticketDialog.close()
    if (!uuid && saved?.id) {
      if (lane !== "All tickets" && lane !== saved.status) lane = "All tickets"
      if (hideDone && isTerminalLane(saved.status)) setHideDone(false)
      selected = saved.id
      document.body.dataset.detail = "true"
      await load({ preserve: true })
      el("status").textContent = `Created ${saved.id}.${uploadWarning}`
    } else {
      ticketMutation++
      applyTicketPatch(saved)
      await load({
        silent: true, preserve: true, refreshDetail: true,
        statusMessage: saved?.id ? `Updated ${saved.id}.${uploadWarning}` : uploadWarning.trim(),
      })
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
    if (!id) setRailSection("cycles", true)
    const rolledMsg = formatRollovers(saved?.rollovers)
    const baseMsg = !id && saved?.name ? `Created cycle #${saved.number} ${saved.name}.`
      : saved?.name ? `Updated cycle #${saved.number} ${saved.name}.` : ""
    const combined = [baseMsg, rolledMsg].filter(Boolean).join(" ")
    await load({ silent: true, preserve: true, refreshDetail: true, statusMessage: combined })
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
    if (!id) setRailSection("folders", true)
    await load({
      silent: true, preserve: true, refreshDetail: true,
      statusMessage: !id && saved?.name ? `Created folder ${saved.name}.` : "",
    })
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
      setRailSection("tags", true)
      await load({
        silent: true, preserve: true, refreshDetail: true,
        statusMessage: updated?.name ? `Updated tag #${updated.name}.` : "",
      })
    } else {
      const created = await api("tags", {
        action: "create", name: nextName, color: tagColor,
      })
      tagDialog.close()
      setRailSection("tags", true)
      await load({
        silent: true, preserve: true, refreshDetail: true,
        statusMessage: created?.name ? `Created tag #${created.name}.` : "",
      })
    }
  } catch (error) {
    el("tag-error").textContent = error.detail || (original ? "Could not update tag." : "Could not create tag.")
  }
}

el("status-colors").onclick = event => {
  const btn = event.target.closest("[data-swatch]")
  if (!btn) return
  statusColor = btn.dataset.swatch
  renderSwatches("status-colors", statusColor)
}
el("status-cancel").onclick = () => statusDialog.close()
el("status-form").onsubmit = async event => {
  event.preventDefault()
  el("status-error").textContent = ""
  const id = el("status-id").value
  const prev = id ? statuses.find(s => s.id === id) : null
  try {
    if (statusReorderPromise) await statusReorderPromise
    const saved = await api("statuses", {
      action: id ? "update" : "create",
      ...(id ? { id } : {}),
      name: el("status-name").value,
      category: el("status-category").value,
      color: statusColor,
    })
    if (prev && saved?.name && lane === prev.name) lane = saved.name
    statusDialog.close()
    await load({
      silent: true, preserve: true, refreshDetail: true,
      statusMessage: !id && saved?.name ? `Created status ${saved.name}.`
        : saved?.name ? `Updated status ${saved.name}.` : "",
    })
  } catch (error) {
    el("status-error").textContent = error.detail || "Could not save status."
  }
}

el("person-colors").onclick = event => {
  const btn = event.target.closest("[data-swatch]")
  if (!btn) return
  personColor = btn.dataset.swatch
  renderSwatches("person-colors", personColor)
  updatePersonPreview()
}
el("person-username").oninput = updatePersonPreview
el("person-display-name").oninput = updatePersonPreview
el("person-avatar-url").oninput = () => {
  personAvatarData = ""
  updatePersonPreview()
}
el("person-avatar-file").onchange = async event => {
  el("person-error").textContent = ""
  const file = event.target.files?.[0]
  if (!file) return
  try {
    personAvatarData = await resizeAvatarFile(file)
    el("person-avatar-url").value = ""
    updatePersonPreview()
  } catch (error) {
    el("person-error").textContent = error.message || "Could not process avatar image."
  } finally {
    event.target.value = ""
  }
}
el("person-avatar-clear").onclick = () => {
  personAvatarData = ""
  el("person-avatar-url").value = ""
  el("person-avatar-file").value = ""
  updatePersonPreview()
}
el("person-cancel").onclick = () => personDialog.close()
el("person-form").onsubmit = async event => {
  event.preventDefault()
  el("person-error").textContent = ""
  const id = el("person-id").value
  const prev = id ? people.find(p => p.id === id) : null
  try {
    const saved = await api("people", {
      action: id ? "update" : "create",
      ...(id ? { id } : {}),
      username: el("person-username").value,
      displayName: el("person-display-name").value,
      email: el("person-email").value,
      avatar: currentPersonAvatar(),
      color: personColor,
    })
    if (prev && saved?.username && assigneeFilter.toLowerCase() === prev.username.toLowerCase()) {
      assigneeFilter = saved.username
    }
    personDialog.close()
    if (!id) setRailSection("people", true)
    await load({
      silent: true, preserve: true, refreshDetail: true,
      statusMessage: !id && saved?.username ? `Added ${saved.username}.`
        : saved?.username ? `Updated ${saved.username}.` : "",
    })
  } catch (error) {
    el("person-error").textContent = error.detail || "Could not save person."
  }
}

el("manage-close").onclick = () => manageDialog.close()
manageDialog.onclose = () => { confirmDeleteKey = "" }
el("manage-filter").oninput = event => {
  manageFilter = event.target.value
  confirmDeleteKey = ""
  refreshManageDialog()
}
el("manage-new").onclick = async event => {
  const kind = event.currentTarget.dataset.manageNew
  if (kind === "status") openStatusModal()
  else if (kind === "person") openPersonModal()
  else if (kind === "cycle") openCycleModal()
  else if (kind === "folder") openFolderModal()
  else if (kind === "tag") openTagModal()
  else if (kind === "recompute-clusters") {
    el("manage-error").textContent = ""
    setManageBusy("Recomputing clusters…")
    try {
      await recomputeClustersNow()
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not recompute clusters."
    } finally {
      if (!statusReorderPromise) setManageBusy("")
    }
  }
}
manageDialog.addEventListener("click", async event => {
  const tabBtn = event.target.closest("[data-manage-tab]")
  if (tabBtn) {
    manageTab = tabBtn.dataset.manageTab
    confirmDeleteKey = ""
    movedStatusId = ""
    el("manage-error").textContent = ""
    refreshManageDialog()
    return
  }
  const moveUp = event.target.closest("[data-move-status-up]")
  if (moveUp) {
    reorderStatusOptimistic(moveUp.dataset.moveStatusUp, "up")
    return
  }
  const moveDown = event.target.closest("[data-move-status-down]")
  if (moveDown) {
    reorderStatusOptimistic(moveDown.dataset.moveStatusDown, "down")
    return
  }
  const viewStatus = event.target.closest("[data-manage-filter-status]")
  if (viewStatus) {
    lane = viewStatus.dataset.manageFilterStatus
    if (hideDone && isTerminalLane(lane)) setHideDone(false)
    manageDialog.close()
    document.body.dataset.detail = "false"
    return void load()
  }
  const editStatus = event.target.closest("[data-edit-status]")
  if (editStatus) {
    confirmDeleteKey = ""
    return openStatusModal(statuses.find(s => s.id === editStatus.dataset.editStatus))
  }
  const delStatus = event.target.closest("[data-manage-delete-status]")
  if (delStatus) {
    const id = delStatus.dataset.manageDeleteStatus
    const key = "status:" + id
    if (confirmDeleteKey !== key) {
      confirmDeleteKey = key
      refreshManageDialog()
      return
    }
    el("manage-error").textContent = ""
    try {
      await deleteStatusById(id)
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not delete status."
    }
    return
  }
  const viewPerson = event.target.closest("[data-manage-filter-person]")
  if (viewPerson) {
    assigneeFilter = viewPerson.dataset.manageFilterPerson
    manageDialog.close()
    document.body.dataset.detail = "false"
    return void load()
  }
  const editPersonId = event.target.closest("[data-edit-person-id]")
  if (editPersonId) {
    confirmDeleteKey = ""
    return openPersonModal(people.find(p => p.id === editPersonId.dataset.editPersonId))
  }
  const editPersonName = event.target.closest("[data-edit-person-name]")
  if (editPersonName) {
    confirmDeleteKey = ""
    return openPersonModal(findPerson(people, editPersonName.dataset.editPersonName)
      ?? { username: editPersonName.dataset.editPersonName })
  }
  const delPerson = event.target.closest("[data-manage-delete-person]")
  if (delPerson) {
    const id = delPerson.dataset.manageDeletePerson
    const key = "person:" + id
    if (confirmDeleteKey !== key) {
      confirmDeleteKey = key
      refreshManageDialog()
      return
    }
    el("manage-error").textContent = ""
    try {
      await deletePersonById(id)
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not delete person."
    }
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
  const viewCluster = event.target.closest("[data-manage-filter-cluster]")
  if (viewCluster) {
    clusterId = viewCluster.dataset.manageFilterCluster
    setRailSection("clusters", true)
    manageDialog.close()
    document.body.dataset.detail = "false"
    return void load()
  }
  const toggleClusterArch = event.target.closest("[data-toggle-cluster-archived]")
  if (toggleClusterArch) {
    el("manage-error").textContent = ""
    try {
      await recomputeClustersNow(toggleClusterArch.dataset.toggleClusterArchived === "true")
    } catch (error) {
      el("manage-error").textContent = error.detail || "Could not update cluster scope."
    }
    return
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
  if (search.value === loadedQuery && !loadingList && !el("list").querySelector(".donket-loader-list")) {
    setSearching(false)
    return
  }
  setSearching(true)
  timer = setTimeout(() => void load({ searching: true }), hosted ? 280 : 100)
}

document.addEventListener("keydown", async event => {
  if (!document.querySelector("dialog[open]") &&
      event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.isComposing) {
    const inEditable = ["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName)
    if (!inEditable && event.key === "ArrowLeft" && canStepHistory(-1)) {
      event.preventDefault()
      stepViewHistory(-1)
      return
    }
    if (!inEditable && event.key === "ArrowRight" && canStepHistory(1)) {
      event.preventDefault()
      stepViewHistory(1)
      return
    }
  }
  if (document.querySelector("dialog[open]") ||
      event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  const inField = event.target !== search &&
    ["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName)
  if (inField) return
  if (event.key === "/" && event.target !== search) {
    event.preventDefault()
    search.focus()
    search.select()
  } else if (event.key === "[" && event.target !== search) {
    event.preventDefault()
    toggleRailPane()
  } else if (event.key === "]" && event.target !== search) {
    event.preventDefault()
    toggleInboxPane()
  } else if ((event.key === "f" || event.key === "F") && event.target !== search) {
    event.preventDefault()
    toggleFullscreenTicket()
  } else if ((event.key === "c" || event.key === "C") && event.target !== search && editable) {
    event.preventDefault()
    openTicketModal()
  } else if (event.key === "Escape") {
    if (!el("inbox-filter-menu").hidden) {
      closeInboxFilterMenu()
    } else if (document.querySelector(".prop-menu:not([hidden])")) {
      closePropMenus()
    } else if (document.body.dataset.detail === "true") el("back").click()
    else if (search.value) {
      search.value = ""
      void load({ searching: true })
    } else search.blur()
  } else if (event.key === "Enter" && event.target === search) {
    event.preventDefault()
    if (loadedQuery !== search.value || el("list").querySelector(".donket-loader-list")) {
      await load({ searching: true })
    }
    if (selected && loadedQuery === search.value) {
      document.body.dataset.detail = "true"
      el("detail").focus()
    }
  } else if (["ArrowUp", "ArrowDown"].includes(event.key) && rows.length &&
      loadedQuery === search.value) {
    event.preventDefault()
    await stepTicket(event.key === "ArrowUp" ? -1 : 1, {
      focusList: el("list").contains(event.target),
    })
  }
})

el("account").onclick = async () => {
  if (!account) {
    el("status").textContent = "Reading the offline copy. Run aq open --account to sign in."
  } else if (signedIn) {
    if (hosted) {
      pendingTicketId = ""
      syncTicketUrl("")
      signIn("Signing out…", { loading: true })
      el("submit").disabled = true
      try {
        await api("logout")
        setMessage("")
      } catch {
        setMessage("Could not confirm sign-out. Clear this site's cookies.")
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
el("password-toggle").onclick = () => {
  setPasswordVisible(el("password").type === "password")
}
el("cancel").onclick = () => dialog.close()
dialog.onclose = () => {
  el("login").reset()
  setPasswordVisible(false)
  el("message").textContent = ""
}
el("login").onsubmit = async event => {
  event.preventDefault()
  el("submit").disabled = el("cancel").disabled =
    el("password-toggle").disabled = el("keep-signed-in").disabled = true
  setMessage(hosted ? "Checking dev access…" :
    "Checking access and downloading tickets…", { loading: true })
  try {
    const submit = api("login", {
      username: el("user").value,
      password: el("password").value,
      keepSignedIn: el("keep-signed-in").checked,
    })
    el("password").value = ""
    setPasswordVisible(false)
    await submit
    dialog.close()
    hideDone = readStoredHideDone()
    await load()
  } catch (error) {
    setMessage(!hosted ?
      "Could not load Donket. Check your connection, sign-in and reader access." :
      error.message === "429" ? "Too many attempts. Wait a few minutes and try again." :
      error.message === "401" ? "Check your sign-in details and dev access." :
      "Could not reach Donket. Try again in a moment.")
  } finally {
    el("submit").disabled = el("cancel").disabled =
      el("password-toggle").disabled = el("keep-signed-in").disabled = false
  }
}
dialog.oncancel = event => { if (hosted || el("submit").disabled) event.preventDefault() }
if (hosted) {
  dialog.classList.add("hosted")
  el("login").prepend(document.querySelector(".brand").cloneNode(true))
  el("signin-title").textContent = "Sign in to view tickets"
  el("intro").textContent = "Use your team account. You can browse tickets and organize cycles, folders and tags here."
  el("cancel").hidden = true
  if (sessions) sessions.onmessage = () => {
    pendingTicketId = ""
    syncTicketUrl("")
    signIn()
  }
  window.addEventListener("hashchange", () => {
    const targetId = parseTicketRoute(location.pathname, location.hash)
    if (!targetId) return
    syncTicketUrl(targetId)
    if (signedIn && digest) void select(targetId, true)
    else pendingTicketId = targetId
  })
  window.addEventListener("pagehide", () => {
    clear()
    el("login").reset()
    setPasswordVisible(false)
  })
  window.addEventListener("pageshow", event => {
    if (event.persisted && !dialog.open) void load()
  })
}
initPaneResizers()
syncPaneLayout()
void load()
