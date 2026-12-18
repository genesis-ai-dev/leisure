import { site } from "./site.mjs"
import { renderLanes, renderList, renderDetail } from "./views.mjs"

const el = id => document.getElementById(id)
const search = el("search")
const dialog = el("signin")
const hosted = location.origin === site
const key = !hosted && (location.hash.slice(1) || sessionStorage.getItem("launch"))
const sessions = hosted && typeof BroadcastChannel !== "undefined" ?
  new BroadcastChannel("leisure-session") : null
history.replaceState(null, "", "/")
if (key) sessionStorage.setItem("launch", key)

let lane = "All tickets", rows = [], selected, digest
let listing = 0, reading = 0, account = hosted, signedIn = false, timer
let freshness, loadedQuery, idle

async function api(path, data = {}) {
  const response = await fetch("/" + path, {
    method: "POST", credentials: hosted ? "same-origin" : "omit", redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(hosted ? {} : { Authorization: "Bearer " + key }),
    },
    body: JSON.stringify(data),
  })
  if (!response.ok) throw new Error(String(response.status))
  clearTimeout(idle)
  if (path !== "logout") idle = setTimeout(() => {
    if (hosted) return signIn()
    clear()
    sessionStorage.removeItem("launch")
    el("status").textContent = "Session expired. Run aq open again."
  }, 30 * 60000)
  return response.json()
}

function signIn(message = "") {
  clear()
  el("message").textContent = message
  if (!dialog.open) dialog.showModal()
}

function clear() {
  clearTimeout(idle)
  listing++
  reading++
  clearTimeout(timer)
  loadedQuery = undefined
  rows = []
  selected = digest = freshness = null
  signedIn = false
  lane = "All tickets"
  search.value = ""
  el("status").textContent = ""
  el("freshness").removeAttribute("title")
  el("heading").textContent = lane
  el("count").textContent = el("freshness").textContent = ""
  el("more").hidden = true
  el("account").textContent = "Sign in"
  document.body.dataset.detail = "false"
  renderLanes([], lane)
  renderList([], null)
  renderDetail(null)
}

function problem(error) {
  if (error.message === "401") {
    account = true
    signIn()
  } else if (error.message === "409") {
    el("status").textContent = "Tickets changed. Refresh to load the latest copy."
  } else if (error.message === "400") {
    el("status").textContent = "No ticket found or invalid search. Try 1 to 40 words."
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
  document.body.dataset.detail = String(open)
  el("list").querySelector("[aria-current]")?.removeAttribute("aria-current")
  const row = Array.from(el("list").children).find(item => item.dataset.id === id)
  if (row) {
    row.setAttribute("aria-current", "true")
    row.scrollIntoView({ block: "nearest" })
  }
  if (!id) return renderDetail(null)
  el("detail").textContent = "Loading ticket…"
  try {
    const ticket = await api("brief", { id, digest })
    if (version !== reading) return
    renderDetail(ticket)
    el("status").textContent = ""
  } catch (error) {
    if (version !== reading) return
    renderDetail(null)
    problem(error)
  }
}

async function load({ more = false, refresh = false } = {}) {
  clearTimeout(timer)
  const version = ++listing
  const query = search.value
  const show = document.body.dataset.detail === "true" && refresh
  if (!more) reading++
  el("status").textContent = refresh ? "Refreshing tickets…" : ""
  try {
    const data = await api("list", {
      query, lane, offset: more ? rows.length : 0,
      digest: more ? digest : undefined, refresh,
    })
    if (version !== listing) return
    loadedQuery = query
    account = signedIn = data.account
    digest = data.snapshot.digest
    freshness = data
    showFreshness()
    el("account").textContent = account ? "Sign out" : "This device"
    el("heading").textContent = lane
    el("count").textContent = data.total.toLocaleString()
    rows = more ? [...rows, ...data.rows] : data.rows
    renderLanes(data.lanes, lane)
    if (!more) el("list").parentElement.scrollTop = 0
    el("more").hidden = rows.length >= data.total
    const keep = (more || refresh) && rows.some(row => row.id === selected)
    const id = keep ? selected : rows[0]?.id
    renderList(rows, id)
    el("status").textContent = ""
    if (!more) await select(id, show && keep)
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

el("refresh").onclick = () => load({ refresh: true })
el("more").onclick = () => load({ more: true })
el("sidebar").onclick = event => {
  const button = event.target.closest("[data-lane]")
  if (!button) return
  lane = button.dataset.lane
  loadedQuery = undefined
  void load()
}
el("workspace").addEventListener("click", event => {
  const button = event.target.closest("[data-id]")
  if (button) void select(button.dataset.id)
})
el("back").onclick = () => { document.body.dataset.detail = "false" }
search.oninput = () => {
  listing++
  reading++
  clearTimeout(timer)
  timer = setTimeout(load, hosted ? 280 : 100)
}

document.addEventListener("keydown", async event => {
  if (dialog.open || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  if (event.key === "/" && event.target !== search) {
    event.preventDefault()
    search.focus()
    search.select()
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
  el("intro").textContent = "Use your team account. You can browse tickets and history here. Make changes in Linear."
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
