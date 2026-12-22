// Pulse page: partner leaderboard, projects started, Bible projects, revenue,
// partner deliverables and quarterly rocks. Uses the dashboard's session cookie.
import { site } from "./site.mjs"

const el = id => document.getElementById(id)
const root = el("pulse")
const status = el("status")
const yearSelect = el("pulse-year")
const hosted = location.origin === site
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const PRODUCT_NAMES = { aquilla: "Aquilla", langquest: "LangQuest", codex: "Codex" }
const METRIC_NAMES = {
  cells_translated: "Cells translated",
  projects_started: "Projects started",
  bible_projects_started: "Bible projects started",
  bible_projects_running: "Bible projects running (end of month)",
}
const ROCK_STATUS_NAMES = { on_track: "On track", off_track: "Off track", done: "Done", dropped: "Dropped" }
const KIND_NAMES = { platform: "Platform", support: "Support", build: "Build", other: "Other" }
const whole = new Intl.NumberFormat("en-US")

let pulse = null
let year = new Date().getFullYear()
let keyOnly = true
let loading = 0

// Build DOM nodes without innerHTML, so partner-supplied text is never parsed as markup.
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue
    if (name === "class") node.className = value
    else if (name === "text") node.textContent = value
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value)
    else if (value === true) node.setAttribute(name, "")
    else node.setAttribute(name, String(value))
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

const count = value => value ? whole.format(value) : "·"
function money(value, currency) {
  if (!value) return "·"
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value)
  } catch {
    return whole.format(Math.round(value)) + " " + currency
  }
}

async function api(path, data = {}) {
  const response = await fetch("/pulse/" + path, {
    method: "POST", credentials: "same-origin", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(String(response.status))
    error.status = response.status
    error.detail = payload?.error || ""
    throw error
  }
  return payload
}

function problem(error) {
  if (error?.status === 401) {
    pulse = null
    root.replaceChildren(h("section", { class: "pulse-card pulse-notice" },
      h("h2", { text: "Sign in to see Pulse" }),
      h("p", {}, "Sign in on the ", h("a", { href: "/" }, "tickets page"), ", then come back here."),
    ))
    status.textContent = ""
    return
  }
  if (error?.status === 403) {
    pulse = null
    root.replaceChildren(h("section", { class: "pulse-card pulse-notice" },
      h("h2", { text: "You do not have access to Pulse" }),
      h("p", { text: "Pulse is limited to a named list of people. Ask an operator to add your account." }),
    ))
    status.textContent = ""
    return
  }
  status.textContent = error?.detail || "Pulse is unavailable. Try again."
}

async function save(action, data, message) {
  try {
    await api("save", { action, ...data })
    await load(message)
    return true
  } catch (error) {
    problem(error)
    return false
  }
}

async function load(message = "") {
  const turn = ++loading
  try {
    const data = await api("data", { year })
    if (turn !== loading) return
    pulse = data
    year = data.year
    status.textContent = message
    render()
  } catch (error) {
    if (turn === loading) problem(error)
  }
}

// --- Tables ---------------------------------------------------------------

function currentMonthIndex() {
  return pulse.today.startsWith(String(pulse.year)) ? Number(pulse.today.slice(5, 7)) - 1 : -1
}

function monthHead(firstLabel, extra = []) {
  const now = currentMonthIndex()
  return h("thead", {}, h("tr", {},
    h("th", { scope: "col", class: "pulse-name", text: firstLabel }),
    MONTHS.map((name, i) => h("th", { scope: "col", class: i === now ? "pulse-now" : null, text: name })),
    h("th", { scope: "col", class: "pulse-total", text: String(pulse.year) }),
    h("th", { scope: "col", class: "pulse-total", text: "All time" }),
    extra.map(label => h("th", { scope: "col", class: "pulse-total", text: label })),
  ))
}

function monthCells(row, format) {
  const now = currentMonthIndex()
  return [
    row.months.map((value, i) => h("td", { class: i === now ? "pulse-now" : null, text: format(value) })),
    h("td", { class: "pulse-total", text: format(row.yearTotal) }),
    h("td", { class: "pulse-total", text: format(row.allTime) }),
  ]
}

function partnerLabel(row, rank) {
  return h("th", { scope: "row", class: "pulse-name" },
    rank ? h("span", { class: "pulse-rank", text: String(rank) }) : null,
    row.partner,
    row.keyPartner ? h("span", { class: "pulse-key", title: "Key partner", text: "Key" }) : null,
  )
}

function partnerTable(table, { format = count, ranked = false, onlyKey = false, empty }) {
  const rows = onlyKey ? table.rows.filter(row => row.keyPartner) : table.rows
  if (!rows.length) return h("p", { class: "empty", text: empty })
  // The total row always covers every partner, also when the list is filtered.
  return h("div", { class: "pulse-scroll" }, h("table", { class: "pulse-table" },
    monthHead("Partner"),
    h("tbody", {}, rows.map((row, i) => h("tr", {}, partnerLabel(row, ranked ? i + 1 : 0), monthCells(row, format)))),
    h("tfoot", {}, h("tr", {},
      h("th", { scope: "row", class: "pulse-name", text: onlyKey ? "All partners" : "Total" }),
      monthCells(table.totals, format))),
  ))
}

function card(title, note, ...body) {
  return h("section", { class: "pulse-card" },
    h("div", { class: "pulse-card-head" }, h("h2", { text: title }), note ? h("p", { class: "meta", text: note }) : null),
    body,
  )
}

// --- Forms ----------------------------------------------------------------

function field(label, control) {
  return h("label", { class: "pulse-field" }, h("span", { text: label }), control)
}

function partnerInput(name = "partner") {
  return h("input", { name, required: true, maxlength: 80, list: "pulse-partners", autocomplete: "off" })
}

function select(name, options, selected) {
  return h("select", { name }, options.map(([value, label]) =>
    h("option", { value, selected: value === selected }, label)))
}

function form(title, fields, submitLabel, onSubmit) {
  const node = h("form", { class: "pulse-form" }, fields,
    h("button", { type: "submit", class: "pulse-submit", text: submitLabel }))
  node.addEventListener("submit", async event => {
    event.preventDefault()
    const button = node.querySelector("button[type=submit]")
    button.disabled = true
    const values = Object.fromEntries(new FormData(node))
    if (await onSubmit(values) === false) button.disabled = false
  })
  return h("details", { class: "pulse-add" }, h("summary", { text: title }), node)
}

function dangerButton(label, question, run) {
  return h("button", {
    type: "button", class: "mini-btn danger", text: label,
    onclick: () => { if (confirm(question)) run() },
  })
}

// --- Sections -------------------------------------------------------------

function tiles() {
  const now = currentMonthIndex()
  const thisMonth = table => now < 0 ? null : table.totals.months[now]
  const rocksDone = pulse.rocks.filter(rock => rock.status === "done").length
  const liveRocks = pulse.rocks.filter(rock => rock.status !== "dropped").length
  const tile = (label, value, sub, alert = false) => h("div", { class: "pulse-tile" + (alert ? " alert" : "") },
    h("span", { class: "pulse-tile-label", text: label }),
    h("strong", { text: value }),
    sub ? h("span", { class: "meta", text: sub }) : null,
  )
  const monthSub = table => now < 0 ? "all time: " + count(table.totals.allTime)
    : MONTHS[now] + ": " + count(thisMonth(table))
  return h("section", { class: "pulse-tiles" },
    tile("Cells translated, " + pulse.year, count(pulse.cells.totals.yearTotal), monthSub(pulse.cells)),
    tile("Projects started, " + pulse.year, count(pulse.projects.totals.yearTotal), monthSub(pulse.projects)),
    tile("Bible projects running", pulse.bible.totals.running === null ? "·" : whole.format(pulse.bible.totals.running),
      "started in " + pulse.year + ": " + count(pulse.bible.totals.yearTotal)),
    tile("Deliverables overdue", whole.format(pulse.deliverables.overdue),
      pulse.deliverables.open.length + " open", pulse.deliverables.overdue > 0),
    tile("Rocks done, " + pulse.year, rocksDone + " of " + liveRocks,
      pulse.rocks.filter(rock => rock.status === "off_track").length + " off track"),
  )
}

function leaderboard() {
  const anyKey = pulse.cells.rows.some(row => row.keyPartner)
  const toggle = anyKey ? h("label", { class: "pulse-toggle" },
    h("input", {
      type: "checkbox", checked: keyOnly,
      onchange: event => { keyOnly = event.target.checked; render() },
    }), "Key partners only") : null
  return card("Partner leaderboard", "Cells translated each month, ranked by this year's total.",
    toggle,
    partnerTable(pulse.cells, {
      ranked: true, onlyKey: anyKey && keyOnly,
      empty: "No cell counts reported yet. Numbers arrive through the metrics feed.",
    }))
}

function projects() {
  return card("Projects started", "New projects each month, by partner.",
    partnerTable(pulse.projects, { empty: "No project counts reported yet." }))
}

function bible() {
  const { rows, totals } = pulse.bible
  const running = row => row.running === null ? "·" : whole.format(row.running)
  const reported = rows.some(row => row.allTime || row.running !== null)
  if (!reported) return card("Bible projects", "Started each month and running now, by product.",
    h("p", { class: "empty", text: "No Bible project counts reported yet." }))
  return card("Bible projects", "Started each month and running now, by product.",
    h("div", { class: "pulse-scroll" }, h("table", { class: "pulse-table" },
      monthHead("Product", ["Running now"]),
      h("tbody", {}, rows.map(row => h("tr", {},
        h("th", { scope: "row", class: "pulse-name", text: PRODUCT_NAMES[row.product] ?? row.product }),
        monthCells(row, count),
        h("td", { class: "pulse-total", title: row.runningAsOf ? "As of " + row.runningAsOf : null, text: running(row) }),
      ))),
      h("tfoot", {}, h("tr", {},
        h("th", { scope: "row", class: "pulse-name", text: "Total" }),
        monthCells(totals, count),
        h("td", { class: "pulse-total", text: totals.running === null ? "·" : whole.format(totals.running) }),
      )),
    )))
}

function revenue() {
  const { byCurrency, entries } = pulse.revenue
  const tables = byCurrency.length ? byCurrency.map(group => [
    byCurrency.length > 1 ? h("h3", { text: group.currency }) : null,
    partnerTable(group, { format: value => money(value, group.currency), empty: "" }),
  ]) : h("p", { class: "empty", text: "No revenue recorded yet." })
  const list = entries.length ? h("details", { class: "pulse-add" },
    h("summary", { text: `Entries in ${pulse.year} (${entries.length})` }),
    h("div", { class: "pulse-scroll" }, h("table", { class: "pulse-table pulse-list" },
      h("thead", {}, h("tr", {}, ["Month", "Client", "Kind", "Amount", "Note", ""].map(text => h("th", { scope: "col", text })))),
      h("tbody", {}, entries.map(entry => h("tr", {},
        h("td", { text: entry.month }), h("td", { text: entry.partner }),
        h("td", { text: KIND_NAMES[entry.kind] ?? entry.kind }),
        h("td", { class: "pulse-total", text: money(entry.amount, entry.currency) }),
        h("td", { text: entry.note }),
        h("td", {}, dangerButton("Delete", "Delete this revenue entry?",
          () => save("revenue-delete", { id: entry.id }, "Revenue entry deleted."))),
      ))),
    ))) : null
  const add = form("Add revenue", [
    field("Client", partnerInput()),
    field("Month", h("input", { name: "month", type: "month", required: true, value: pulse.today.slice(0, 7) })),
    field("Amount", h("input", { name: "amount", type: "number", step: "0.01", required: true })),
    field("Currency", h("input", { name: "currency", value: "USD", maxlength: 3, size: 4, required: true })),
    field("Kind", select("kind", pulse.revenueKinds.map(kind => [kind, KIND_NAMES[kind] ?? kind]), "platform")),
    field("Note", h("input", { name: "note", maxlength: 300 })),
  ], "Add revenue", values => save("revenue-add", { ...values, amount: Number(values.amount) }, "Revenue added."))
  return card("Commercial revenue", "Per client each month, with the total.", tables, list, add)
}

function deliverables() {
  const { open, closed, dueThisMonth, shippedOnTimeThisMonth } = pulse.deliverables
  const ticket = item => item.ticket ? h("a", { href: "/" + item.ticket, text: item.ticket }) : ""
  const openTable = open.length ? h("div", { class: "pulse-scroll" }, h("table", { class: "pulse-table pulse-list" },
    h("thead", {}, h("tr", {}, ["Due", "Partner", "Deliverable", "Owner", "Ticket", ""].map(text => h("th", { scope: "col", text })))),
    h("tbody", {}, open.map(item => h("tr", { class: item.overdue ? "pulse-overdue" : null },
      h("td", {}, item.due, item.overdue ? h("span", { class: "pulse-late", text: "Overdue" }) : null),
      h("td", { text: item.partner }),
      h("td", {}, item.title, item.note ? h("div", { class: "meta", text: item.note }) : null),
      h("td", { text: item.owner || "No owner" }),
      h("td", {}, ticket(item)),
      h("td", {}, h("div", { class: "pulse-actions" },
        h("button", { type: "button", class: "mini-btn", text: "Shipped",
          onclick: () => save("deliverable-update", { id: item.id, status: "shipped" }, "Marked shipped.") }),
        h("button", { type: "button", class: "mini-btn", text: "Drop",
          onclick: () => save("deliverable-update", { id: item.id, status: "dropped" }, "Deliverable dropped.") }),
        dangerButton("Delete", "Delete this deliverable?",
          () => save("deliverable-delete", { id: item.id }, "Deliverable deleted.")),
      )),
    ))),
  )) : h("p", { class: "empty", text: "Nothing is due. Add each promise made to a partner here." })
  const closedList = closed.length ? h("details", { class: "pulse-add" },
    h("summary", { text: `Recently closed (${closed.length})` }),
    h("ul", { class: "pulse-closed" }, closed.map(item => h("li", {},
      h("span", { class: "pulse-badge " + (item.status === "dropped" ? "dropped" : item.onTime ? "done" : "off_track"),
        text: item.status === "dropped" ? "Dropped" : item.onTime ? "On time" : "Late" }),
      `${item.partner}: ${item.title}`,
      h("span", { class: "meta", text: ` due ${item.due}` + (item.shippedAt ? `, shipped ${item.shippedAt}` : "") }),
      h("button", { type: "button", class: "mini-btn", text: "Reopen",
        onclick: () => save("deliverable-update", { id: item.id, status: "open" }, "Deliverable reopened.") }),
    )))) : null
  const add = form("Add deliverable", [
    field("Partner", partnerInput()),
    field("Deliverable", h("input", { name: "title", required: true, maxlength: 200 })),
    field("Owner", h("input", { name: "owner", maxlength: 80 })),
    field("Due", h("input", { name: "due", type: "date", required: true })),
    field("Ticket", h("input", { name: "ticket", maxlength: 20, placeholder: "AQU-123", pattern: "[Aa][Qq][Uu]-[1-9][0-9]*" })),
    field("Note", h("input", { name: "note", maxlength: 500 })),
  ], "Add deliverable", values => save("deliverable-create", values, "Deliverable added."))
  const note = `Due this month: ${dueThisMonth}. Shipped on time: ${shippedOnTimeThisMonth}.`
  return card("Partner deliverables due", note, openTable, closedList, add)
}

function rocks() {
  const quarters = [1, 2, 3, 4].map(quarter => {
    const items = pulse.rocks.filter(rock => rock.quarter === quarter)
    return h("div", { class: "pulse-quarter" },
      h("h3", { text: `Q${quarter}` }),
      items.length ? h("ul", { class: "pulse-rocks" }, items.map(rock => h("li", { class: "pulse-rock " + rock.status },
        h("div", { class: "pulse-rock-main" },
          h("strong", { text: rock.title }),
          h("span", { class: "meta", text: [rock.owner || "No owner", rock.goal].filter(Boolean).join(" · ") }),
          rock.doneMeans ? h("p", { class: "pulse-done-means", text: "Done means: " + rock.doneMeans }) : null,
        ),
        h("div", { class: "pulse-actions" },
          h("select", {
            "aria-label": "Status of " + rock.title, class: "pulse-badge " + rock.status,
            onchange: event => save("rock-update", { id: rock.id, status: event.target.value }, "Rock updated."),
          }, pulse.rockStatuses.map(value =>
            h("option", { value, selected: value === rock.status }, ROCK_STATUS_NAMES[value] ?? value))),
          dangerButton("Delete", "Delete this rock?", () => save("rock-delete", { id: rock.id }, "Rock deleted.")),
        ),
      ))) : h("p", { class: "empty", text: "No rocks." }),
    )
  })
  const thisQuarter = Math.floor((Number(pulse.today.slice(5, 7)) - 1) / 3) + 1
  const add = form("Add rock", [
    field("Quarter", select("quarter", [1, 2, 3, 4].map(q => [String(q), "Q" + q]), String(thisQuarter))),
    field("Rock", h("input", { name: "title", required: true, maxlength: 200 })),
    field("Owner", h("input", { name: "owner", maxlength: 80 })),
    field("Goal", h("input", { name: "goal", maxlength: 120 })),
    field("Done means", h("input", { name: "doneMeans", maxlength: 500 })),
  ], "Add rock", values => save("rock-create",
    { ...values, quarter: Number(values.quarter), year: pulse.year }, "Rock added."))
  return card("Rocks, " + pulse.year, "Each rock is a yes or no at the end of its quarter.",
    h("div", { class: "pulse-quarters" }, quarters), add)
}

function manage() {
  const partnerList = pulse.partners.length ? h("ul", { class: "pulse-closed" }, pulse.partners.map(partner => h("li", {},
    h("label", { class: "pulse-toggle" },
      h("input", {
        type: "checkbox", checked: partner.keyPartner,
        onchange: event => save("partner-save",
          { id: partner.id, name: partner.name, keyPartner: event.target.checked }, "Partner updated."),
      }), "Key"),
    partner.name,
    dangerButton("Delete", `Delete ${partner.name}?`,
      () => save("partner-delete", { id: partner.id }, "Partner deleted.")),
  ))) : h("p", { class: "empty", text: "No partners yet." })
  const addPartner = form("Add partner", [
    field("Name", h("input", { name: "name", required: true, maxlength: 80 })),
    h("label", { class: "pulse-toggle" }, h("input", { name: "keyPartner", type: "checkbox" }), "Key partner"),
  ], "Add partner", values => save("partner-save",
    { name: values.name, keyPartner: values.keyPartner === "on" }, "Partner added."))
  const addNumber = form("Enter a number by hand", [
    field("Partner", h("input", { name: "partner", maxlength: 80, list: "pulse-partners", autocomplete: "off",
      placeholder: "Leave empty if none" })),
    field("Product", select("product", pulse.products.map(p => [p, PRODUCT_NAMES[p] ?? p]), "aquilla")),
    field("Metric", select("metric", Object.entries(METRIC_NAMES), "cells_translated")),
    field("Month", h("input", { name: "month", type: "month", required: true, value: pulse.today.slice(0, 7) })),
    field("Count for the month", h("input", { name: "value", type: "number", min: 0, step: 1, required: true })),
  ], "Save number", values => save("metrics-record", {
    source: "manual",
    samples: [{ ...values, value: Number(values.value) }],
  }, "Number saved."))
  return card("Partners and manual entry",
    "The metrics feed fills these numbers in. A number typed here is replaced by the next report for the same month.",
    partnerList, addPartner, addNumber)
}

function render() {
  if (!pulse) return
  const years = new Set([year, new Date().getFullYear(), new Date().getFullYear() + 1])
  for (let y = new Date().getFullYear() - 3; y < new Date().getFullYear(); y++) years.add(y)
  yearSelect.replaceChildren(...[...years].sort((a, b) => b - a).map(value =>
    h("option", { value, selected: value === year }, String(value))))
  el("pulse-fresh").textContent = pulse.updatedAt
    ? "Numbers last reported " + new Date(pulse.updatedAt).toLocaleString() : ""
  if (!pulse.ready) {
    root.replaceChildren(h("section", { class: "pulse-card pulse-notice" },
      h("h2", { text: "Pulse is not set up yet" }),
      h("p", { text: "The database is missing the Pulse tables. Run the schema migration (pnpm deploy:migrate), then refresh." }),
    ))
    return
  }
  // Keep open forms open across a refresh.
  const open = new Set([...root.querySelectorAll("details[open] > summary")].map(node => node.textContent.replace(/\s*\(\d+\)$/, "")))
  root.replaceChildren(
    h("datalist", { id: "pulse-partners" }, pulse.partners.map(partner => h("option", { value: partner.name }))),
    tiles(), leaderboard(), projects(), bible(), revenue(), deliverables(), rocks(), manage(),
  )
  for (const summary of root.querySelectorAll("details > summary")) {
    if (open.has(summary.textContent.replace(/\s*\(\d+\)$/, ""))) summary.parentElement.open = true
  }
}

yearSelect.addEventListener("change", () => {
  year = Number(yearSelect.value)
  load()
})
el("pulse-refresh").addEventListener("click", () => load("Refreshed."))

if (hosted) {
  load()
} else {
  root.replaceChildren(h("section", { class: "pulse-card pulse-notice" },
    h("h2", { text: "Pulse runs on the hosted dashboard" }),
    h("p", { text: "Open Pulse from your team's dashboard address. The offline explorer holds tickets only." }),
  ))
}
