// Standalone tooling smoke test. No live app, real account or operator data.
import { chromium, expect } from "@playwright/test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { dashboard } from "../leisure/dash.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"
import { explorer } from "../leisure/explorer.mjs"
import { install, openLedger } from "../leisure/local.mjs"
import { snapshot } from "../leisure/snapshot.mjs"
import { decisionsBase, project } from "../leisure/web/site.mjs"

const dir = mkdtempSync(join(tmpdir(), "leisure-browser-"))
process.env.LEISURE_DECISIONS_DIR = dir
writeFileSync(join(dir, "0021-example.md"), "# 0021 Example decision\nAQU-101\n")
const local = openLedger(dir, true)
const rows = Array.from({ length: 54 }, (_, n) =>
  n === 4 ? sample(n + 1, { createdAt: "2026-10-15T09:00:00Z", updatedAt: "2026-12-20T09:00:00Z" }) : sample(n + 1))
rows.push(sample(101, {
  title: "Review the example project", assignee: "Ada", project: "Editor",
  labels: ["LinearSync"],
  description: [
    "Test the **workflow** with `inline_code`, [Docs](https://example.com/docs),",
    "[Bad](javascript:alert(1)), ![Shot](https://example.com/shot.png),",
    "and <img src=x onerror=alert(1)>.",
    "",
    "- [x] Parse markdown",
    "- [ ] Verify styles",
    "",
    "```js",
    "const rendered = true",
    "```",
    "",
    "| Column | Value |",
    "| :--- | ---: |",
    "| Format | Markdown |",
  ].join("\n"),
  comments: [{ id: "comment-md", author: "Ada", body: "Looks **great** with ~~old~~ fix." }],
  documents: [{ title: "Design note", content: "> Quoted *spec* note" }],
  attachments: [
    { title: "Test pull", url: `${project}/pull/1?test` },
    { title: "Invalid", url: "javascript:alert(1)" },
  ],
  relations: { blockedBy: [], relatedTo: [{ id: "AQU-3", title: "Offline notebook 3" }] },
}), sample(90, { archivedAt: rows[0].updatedAt, status: "Done" }))
install(local, snapshot(rows))
local.close()
const { url, server } = await explorer({ dir })
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage()
  const errors = [], external = []
  page.on("pageerror", err => errors.push(err.message))
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue()
    external.push(route.request().url())
    return route.abort()
  })
  await page.goto(url)
  const detail = page.locator("#detail")
  const chooseProp = async (fieldLabel, optionText) => {
    await detail.getByRole("button", { name: fieldLabel, exact: true }).click()
    const menu = detail.getByRole("listbox", { name: fieldLabel })
    await expect(menu).toBeVisible()
    await expect(menu.locator(".prop-option-icon").first()).toBeVisible()
    await menu.getByRole("option", { name: optionText }).click()
  }
  await expect(page.locator(".brand")).toContainText("DONKET")
  await expect(page.locator(".brand svg.donket-mascot")).toBeVisible()
  const dashboardLink = page.locator("header.top").getByRole("link", { name: "Dashboard" })
  await expect(dashboardLink).toBeVisible()
  await expect(dashboardLink).toHaveAttribute("href", "https://dashboard.aquilla.app")
  await expect(dashboardLink).toHaveAttribute("target", "_blank")
  await expect(dashboardLink).toHaveAttribute("rel", "noopener noreferrer")
  await expect(page).toHaveTitle("Leisure · Team tickets")
  await expect(detail.getByRole("heading")).toHaveText(rows[54].title)
  await expect(detail.getByRole("link", { name: "Open in Linear" })).toHaveCount(0)
  await expect(detail.locator(".properties dt", { hasText: "Project" })).toHaveCount(0)
  await expect(page.locator("#ticket-project")).toHaveCount(0)
  await expect(page.locator("header.top")).not.toContainText("Linear mirror")
  await expect(page.locator("#freshness")).toHaveCount(0)
  await expect(detail.locator(".detail-sticky")).toHaveCSS("position", "sticky")
  // Clickable browse arrows step through tickets in both directions
  await expect(page.locator("#prev-ticket")).toBeDisabled()
  await page.locator("#next-ticket").click()
  await expect(detail.locator(".byline .number")).toHaveText("AQU-90")
  await detail.locator("[data-step-ticket='-1']").click()
  await expect(detail.getByRole("heading")).toHaveText(rows[54].title)
  await expect(detail.getByRole("link", { name: /0021/ })).toBeVisible()
  await expect(detail.getByRole("link", { name: /0021/ })).toHaveAttribute(
    "href", decisionsBase + "0021-example.md",
  )
  await detail.getByText("Attachments").click()
  await expect(detail.getByRole("link", { name: "Test pull" }))
    .toHaveAttribute("href", project + "/pull/1")
  await expect(detail.getByRole("link", { name: "Invalid" })).toHaveCount(0)
  await expect(detail.locator("img")).toHaveCount(0)
  await expect(detail).toContainText("<img")
  await expect(detail.locator(".description strong")).toHaveText("workflow")
  await expect(detail.locator(".description p code")).toHaveText("inline_code")
  await expect(detail.locator(".description a", { hasText: "Docs" }))
    .toHaveAttribute("href", "https://example.com/docs")
  await expect(detail.locator(".description a", { hasText: "Bad" })).toHaveCount(0)
  await expect(detail.locator(".description a.md-image-link", { hasText: "Shot" }))
    .toHaveAttribute("href", "https://example.com/shot.png")
  await expect(detail.locator(".description input[type=checkbox]")).toHaveCount(2)
  await expect(detail.locator(".description pre.md-code-block code")).toContainText("const rendered = true")
  await expect(detail.locator(".description table td").last()).toHaveText("Markdown")
  await expect(detail.locator(".entry .prose strong")).toHaveText("great")
  await expect(detail.locator(".entry .prose del")).toHaveText("old")
  await detail.getByText("Documents").click()
  await expect(detail.locator(".entry .prose blockquote em")).toHaveText("spec")
  expect(new URL(page.url()).hash).toBe("")
  await page.getByText("Status history").click()
  await expect(detail.locator("details[open] time").last()).toBeVisible()
  await detail.getByRole("button", { name: /AQU-3/ }).click()
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 3")
  // Endless scroll replaces the "Show more tickets" button
  await expect(page.getByRole("button", { name: /Show more/ })).toHaveCount(0)
  await expect(page.locator("#list button")).toHaveCount(50)
  await page.locator(".results").evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect(page.locator("#list button")).toHaveCount(56)
  // Reload and verify one-click "Go to bottom" loads remaining tickets and scrolls to bottom
  await page.reload()
  await expect(page.locator("#list button")).toHaveCount(50)
  await page.getByRole("button", { name: "Go to bottom" }).click()
  await expect(page.locator("#list button")).toHaveCount(56)
  await expect(page.getByRole("button", { name: "Back to top" })).toBeVisible()
  const atBottom = await page.locator(".results").evaluate(
    node => node.scrollTop + node.clientHeight >= node.scrollHeight - 4,
  )
  expect(atBottom).toBe(true)
  await page.getByRole("button", { name: "Back to top" }).click()

  // Header filter popover (within current lane/box) + sort controls
  await page.locator("#list-sort").selectOption("oldest")
  await expect(page.locator("#list button").first()).toHaveAttribute("data-id", "AQU-1")
  await page.locator("#list-sort").selectOption("oldest_date")
  await expect(page.locator("#list button").first()).toHaveAttribute("data-id", "AQU-5")
  await expect(page.locator("#list button").first().locator("time")).toHaveAttribute("datetime", "2026-10-15T09:00:00.000Z")
  await page.locator("#list-sort").selectOption("newest_date")
  await expect(page.locator("#list button").first()).toHaveAttribute("data-id", "AQU-101")
  await page.locator("#list-sort").selectOption("updated")
  await expect(page.locator("#list button").first()).toHaveAttribute("data-id", "AQU-5")
  await expect(page.locator("#list button").first().locator("time")).toHaveAttribute("datetime", "2026-12-20T09:00:00.000Z")
  await page.locator("#list-sort").selectOption("newest")
  await expect(page.locator("#list button").first()).toHaveAttribute("data-id", "AQU-101")

  await page.locator("#inbox-filter-btn").click()
  const filterMenu = page.locator("#inbox-filter-menu")
  await expect(filterMenu).toBeVisible()
  await filterMenu.getByLabel("Status").selectOption("Archived")
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(page.locator("#inbox-filter-count")).toHaveText("1")
  await expect(page.locator("#filter-bar")).toContainText("Status: Archived")
  await page.keyboard.press("Escape")
  await expect(filterMenu).toBeHidden()
  await page.locator("#filter-bar").getByRole("button", { name: "Status: Archived ×" }).click()
  await expect(page.locator("#list button")).toHaveCount(50)
  await expect(page.locator("#inbox-filter-count")).toBeHidden()
  await page.locator("#inbox-filter-btn").click()
  await expect(filterMenu).toBeVisible()
  await filterMenu.getByLabel("Assignee").selectOption("Ada")
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(page.locator("#inbox-filter-count")).toHaveText("1")
  await expect(page.locator("#filter-bar")).toContainText("Assignee: Ada")
  await filterMenu.getByRole("button", { name: "Reset" }).click()
  await expect(page.locator("#list button")).toHaveCount(50)
  await expect(page.locator("#inbox-filter-count")).toBeHidden()
  await filterMenu.getByLabel("Assignee").selectOption("none")
  await expect(page.locator("#filter-bar")).toContainText("Assignee: Unassigned")
  await filterMenu.getByRole("button", { name: "Reset" }).click()
  await page.keyboard.press("Escape")
  await expect(filterMenu).toBeHidden()

  // Sidebar uses Canadian/British "Cancelled" spelling and Hide done toggle filters out Done/Deployed/Cancelled/Duplicate/Archived
  await expect(page.locator("#sidebar [data-lane='Cancelled']")).toBeVisible()
  await expect(page.locator("#sidebar [data-lane='Canceled']")).toHaveCount(0)
  const hideDoneBtn = page.locator("#toggle-hide-done")
  await expect(hideDoneBtn).toHaveAttribute("aria-pressed", "false")
  await hideDoneBtn.click()
  await expect(hideDoneBtn).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator("#count")).toHaveText("55")
  await expect(page.locator("#list button[data-id='AQU-90']")).toHaveCount(0)
  await expect(page.locator("#filter-bar")).toContainText("Hide done")
  await expect(page.locator("#inbox-filter-count")).toHaveText("1")
  // Preference persists across page reloads
  await page.reload()
  await expect(hideDoneBtn).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator("#count")).toHaveText("55")
  // Clicking a terminal lane in the sidebar clears Hide done so those tickets are shown
  await page.getByRole("button", { name: /^Archived/ }).click()
  await expect(hideDoneBtn).toHaveAttribute("aria-pressed", "false")
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 90")
  await page.locator("#filter-bar").getByRole("button", { name: "Clear filters" }).click()
  await expect(page.locator("#count")).toHaveText("56")

  await page.keyboard.press("/")
  const search = page.getByRole("searchbox")
  const searchBox = page.locator("#search-box")
  await expect(search).toBeFocused()

  // Search loading animation shows in both search bar and ticket list while searching
  let releaseSearch
  const searchGate = new Promise(resolve => { releaseSearch = resolve })
  const slowSearchRoute = async route => {
    const body = route.request().postDataJSON?.()
    if (body?.query === "notebook 2") await searchGate
    await route.continue()
  }
  await page.route("**/list", slowSearchRoute)
  await search.fill("notebook 2")
  await expect(searchBox).toHaveClass(/is-searching/)
  await expect(searchBox.locator(".search-spinner")).toBeVisible()
  await expect(searchBox.locator(".search-icon")).toBeHidden()
  await expect(page.locator("#list .donket-loader-list")).toContainText("Searching tickets…")
  releaseSearch()
  await page.unroute("**/list", slowSearchRoute)
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 29")
  await expect(searchBox).not.toHaveClass(/is-searching/)
  await expect(searchBox.locator(".search-spinner")).toBeHidden()
  await expect(searchBox.locator(".search-icon")).toBeVisible()

  await page.keyboard.press("ArrowDown")
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 28")
  await search.press("Enter")
  await expect(detail).toBeFocused()
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 28")
  await search.fill("AQU-2")
  await search.press("Enter")
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 2")
  await search.fill("")
  await page.getByRole("button", { name: /^Archived/ }).click()
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 90")
  await page.reload()
  await expect(page.locator("#list button")).toHaveCount(50)

  // Left-hand pane sections start with only Tickets open and all others collapsed
  await expect(page.locator("[data-toggle-section='tickets']")).toHaveAttribute("aria-expanded", "true")
  await expect(page.locator("#sidebar")).toBeVisible()
  for (const [sec, navId] of [
    ["people", "#people-nav"], ["cycles", "#cycles-nav"], ["folders", "#folders-nav"],
    ["tags", "#tags-nav"], ["clusters", "#clusters-nav"],
  ]) {
    await expect(page.locator(`[data-toggle-section='${sec}']`)).toHaveAttribute("aria-expanded", "false")
    await expect(page.locator(navId)).toBeHidden()
  }
  await page.locator("[data-toggle-section='tickets']").click()
  await expect(page.locator("#sidebar")).toBeHidden()
  await page.locator("[data-toggle-section='tickets']").click()
  await expect(page.locator("#sidebar")).toBeVisible()

  // Cycles, Folders and unified Tags UI workflow
  await page.getByRole("button", { name: "New cycle" }).click()
  const cycleModal = page.locator("#cycle-dialog")
  await expect(cycleModal).toBeVisible()
  await cycleModal.getByLabel("Name").fill("Winter Sprint")
  await cycleModal.getByLabel("Start date").fill("2026-12-01")
  await cycleModal.getByLabel("End date").fill("2026-12-31")
  await cycleModal.getByRole("button", { name: "Create cycle" }).click()
  await expect(page.locator("#cycles-nav")).toContainText("Winter Sprint")

  await page.getByRole("button", { name: "New cycle" }).click()
  await cycleModal.getByLabel("Name").fill("Next Sprint")
  await cycleModal.getByLabel("Start date").fill("2027-01-01")
  await cycleModal.getByLabel("End date").fill("2027-01-14")
  await cycleModal.getByRole("button", { name: "Create cycle" }).click()
  await expect(page.locator("#cycles-nav")).toContainText("Next Sprint")

  await page.getByRole("button", { name: "New folder" }).click()
  const folderModal = page.locator("#folder-dialog")
  await expect(folderModal).toBeVisible()
  await folderModal.getByLabel("Name").fill("Platform")
  await folderModal.getByRole("button", { name: "teal" }).click()
  await folderModal.getByRole("button", { name: "Create folder" }).click()
  await expect(page.locator("#folders-nav")).toContainText("Platform")

  // Assign AQU-101 to Cycle, Folder and add a custom tag
  await expect(detail.getByRole("heading")).toHaveText(rows[54].title)
  const pillOverflow = await detail.locator(".prop-pill-text").evaluateAll(nodes =>
    nodes.map(n => ({ text: n.textContent, scrollWidth: n.scrollWidth, clientWidth: n.clientWidth }))
      .filter(r => r.scrollWidth > r.clientWidth),
  )
  expect(pillOverflow).toEqual([])
  const emptyCycleBox = await detail.locator("[data-prop-trigger='cycle'] .cycle-dot.is-empty").boundingBox()
  expect(emptyCycleBox.width).toBeLessThanOrEqual(16)
  expect(emptyCycleBox.height).toBeLessThanOrEqual(16)
  // Wide two-letter initials fit on a single line inside the assignee avatar circle
  const avatarFit = await detail.locator("[data-prop-trigger='assignee'] .avatar").evaluate(node => {
    const prev = node.textContent
    node.textContent = "RW"
    const range = document.createRange()
    range.selectNodeContents(node)
    const rects = range.getClientRects()
    const ok = rects.length === 1 && node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight
    node.textContent = prev
    return { ok, lines: rects.length, sw: node.scrollWidth, cw: node.clientWidth }
  })
  expect(avatarFit.ok).toBe(true)
  await chooseProp("Cycle", /#1 Winter Sprint/)
  await chooseProp("Folder", "Platform")
  await detail.getByLabel("Add tag").fill("urgent")
  await detail.getByRole("button", { name: "Add", exact: true }).click()
  await expect(detail).toContainText("urgent")
  await expect(detail).toContainText("LinearSync")

  // Filter by Cycle and roll over incomplete ticket into Next Sprint
  await page.locator("#cycles-nav").getByRole("button", { name: /Winter Sprint/ }).click()
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(page.locator("#context-bar")).toContainText("0/1 done (0%)")
  await page.locator("#context-bar").getByRole("button", { name: "Roll over" }).click()
  await page.locator("#rollover-dialog").getByRole("button", { name: "Roll over" }).click()
  await expect(page.locator("#heading")).toHaveText("Next Sprint")
  await expect(page.locator("#list button")).toHaveCount(1)

  // Filter by Folder and unified Tags (Linear label + custom tag)
  await page.locator("#filter-bar").getByRole("button", { name: "Clear filters" }).click()
  await page.locator("#folders-nav").getByRole("button", { name: /Platform/ }).click()
  await expect(page.locator("#list button")).toHaveCount(1)
  await page.locator("[data-toggle-section='tags']").click()
  await expect(page.locator("#tags-nav")).toBeVisible()
  await page.locator("#tags-nav").getByRole("button", { name: /LinearSync/ }).click()
  await page.locator("#tags-nav").getByRole("button", { name: /urgent/ }).click()
  await expect(page.locator("#filter-bar")).toContainText("Match: All tags")
  await expect(page.locator("#list button")).toHaveCount(1)
  await page.locator("#filter-bar").getByRole("button", { name: "Clear filters" }).click()
  await expect(page.locator("#list button")).toHaveCount(50)

  // Manage Tags, Folders, and Cycles modal workflow + expired cycle auto-rollover
  await page.getByRole("button", { name: "Manage tags" }).click()
  const manageModal = page.locator("#manage-dialog")
  await expect(manageModal).toBeVisible()
  await expect(manageModal).toContainText("#urgent")
  await expect(manageModal).toContainText("#LinearSync")

  // Edit custom tag (rename + recolor)
  const urgentRow = manageModal.locator(".manage-item", { hasText: "#urgent" })
  await urgentRow.getByRole("button", { name: "Edit" }).click()
  const tagModal = page.locator("#tag-dialog")
  await expect(tagModal).toBeVisible()
  await tagModal.getByLabel("Tag name").fill("priority-high")
  await tagModal.getByRole("button", { name: "coral" }).click()
  await tagModal.getByRole("button", { name: "Save changes" }).click()
  await expect(manageModal).toContainText("#priority-high")
  await expect(page.locator("#tags-nav")).toContainText("priority-high")

  // Recolor Linear-synced label (name input stays disabled)
  const linearRow = manageModal.locator(".manage-item", { hasText: "#LinearSync" })
  await linearRow.getByRole("button", { name: "Edit" }).click()
  await expect(tagModal.getByLabel("Tag name")).toBeDisabled()
  await tagModal.getByRole("button", { name: "indigo" }).click()
  await tagModal.getByRole("button", { name: "Save changes" }).click()
  await expect(linearRow.getByRole("button", { name: "Reset color" })).toBeVisible()

  // Delete custom tag with two-step confirm
  const renamedRow = manageModal.locator(".manage-item", { hasText: "#priority-high" })
  await renamedRow.getByRole("button", { name: "Delete" }).click()
  await renamedRow.getByRole("button", { name: "Confirm delete" }).click()
  await expect(manageModal).not.toContainText("#priority-high")

  // Switch to Folders tab and rename folder
  await manageModal.getByRole("tab", { name: /Folders/ }).click()
  const folderRow = manageModal.locator(".manage-item", { hasText: "Platform" })
  await folderRow.getByRole("button", { name: "Edit" }).click()
  await folderModal.getByLabel("Name").fill("Core Platform")
  await folderModal.getByRole("button", { name: "Save changes" }).click()
  await expect(manageModal).toContainText("Core Platform")

  // Switch to Cycles tab and verify expired cycle auto-rolls into next cycle
  await manageModal.getByRole("tab", { name: /Cycles/ }).click()
  await manageModal.getByRole("button", { name: "New cycle" }).click()
  await cycleModal.getByLabel("Name").fill("Expired Sprint")
  await cycleModal.getByLabel("Start date").fill("2020-01-01")
  await cycleModal.getByLabel("End date").fill("2020-01-14")
  await cycleModal.getByRole("button", { name: "Create cycle" }).click()
  await expect(manageModal).toContainText("Expired Sprint")
  await manageModal.getByRole("button", { name: "Close" }).click()

  // Assign AQU-101 to the expired cycle and verify it immediately rolls into the active cycle
  await expect(detail.getByRole("heading")).toHaveText(rows[54].title)
  await chooseProp("Cycle", /#3 Expired Sprint/)
  await expect(page.locator("#status")).toContainText("Rolled over 1 incomplete ticket(s)")
  await expect(detail.getByRole("button", { name: "Cycle", exact: true })).toContainText("Winter Sprint")
  await expect(page.locator("#cycles-nav").getByRole("button", { name: /Winter Sprint/ }))
    .toContainText("0/1")

  // Create a native Leisure ticket (AQU-102), preview Markdown, edit, comment, and delete
  await expect(page.locator("#new-ticket")).toHaveText("")
  await expect(page.locator("#new-ticket")).toHaveAttribute("title", "New ticket (C)")
  await page.getByRole("button", { name: "New ticket" }).click()
  const ticketModal = page.locator("#ticket-dialog")
  await expect(ticketModal).toBeVisible()
  await ticketModal.getByLabel("Title").fill("Ship native Leisure tickets")
  await ticketModal.getByLabel("Description (Markdown)").fill("Create **custom** tickets with `AQU-###` IDs.")
  await ticketModal.getByRole("tab", { name: "Preview" }).click()
  await expect(ticketModal.locator("#ticket-desc-preview strong")).toHaveText("custom")
  await ticketModal.getByRole("tab", { name: "Write" }).click()
  await ticketModal.getByLabel("Status").selectOption("Todo")
  await ticketModal.getByLabel("Priority").selectOption("2")
  await ticketModal.getByLabel("Assignee").fill("Matt")
  await ticketModal.getByLabel("Tags").fill("roadmap")
  await ticketModal.getByRole("button", { name: "Create ticket" }).click()

  await expect(page.locator("#status")).toContainText("Created AQU-102.")
  await expect(detail.locator(".byline .number")).toHaveText("AQU-102")
  await expect(detail.locator(".byline .local-badge")).toHaveCount(0)
  await expect(page.locator("#list .local-badge")).toHaveCount(0)
  await expect(detail.getByRole("link", { name: "Open in Linear" })).toHaveCount(0)
  await expect(detail.getByRole("heading")).toHaveText("Ship native Leisure tickets")
  await expect(detail.locator(".description strong")).toHaveText("custom")
  await expect(detail.locator(".description code")).toHaveText("AQU-###")

  // Inline status and priority updates, and Markdown comment on AQU-102
  await expect(detail.getByRole("button", { name: "Priority", exact: true })).toHaveAttribute("data-value", "2")
  await chooseProp("Priority", "Urgent")
  await expect(detail.getByRole("button", { name: "Priority", exact: true })).toHaveAttribute("data-value", "1")
  await chooseProp("Status", "Dispatched")
  await expect(detail.getByRole("button", { name: "Status", exact: true })).toHaveAttribute("data-value", "Dispatched")
  await expect(detail.getByRole("button", { name: "Priority", exact: true })).toHaveAttribute("data-value", "1")
  await detail.getByLabel("Add comment").fill("First **native** comment.")
  await detail.getByRole("button", { name: "Post comment" }).click()
  await expect(detail.locator(".entry .prose strong")).toHaveText("native")

  // Edit title and priority via modal, then delete with two-step confirm
  await expect(detail.locator(".byline-actions button")).toHaveText(["", "", "", ""])
  await expect(detail.locator(".byline-actions [data-attach-trigger]")).toHaveAttribute("title", "Attach files")
  await expect(detail.locator(".byline-actions [data-edit-ticket]")).toHaveAttribute("title", "Edit ticket")
  await expect(detail.locator(".byline-actions [data-toggle-archive-ticket]")).toHaveAttribute("title", "Archive ticket")
  await expect(detail.locator(".byline-actions [data-delete-ticket]")).toHaveAttribute("title", "Delete ticket")
  await detail.getByRole("button", { name: "Edit" }).click()
  await expect(ticketModal).toBeVisible()
  await expect(ticketModal.getByLabel("Priority")).toHaveValue("1")
  await ticketModal.getByLabel("Title").fill("Ship native Leisure tickets v2")
  await ticketModal.getByLabel("Priority").selectOption("3")
  await ticketModal.getByRole("button", { name: "Save changes" }).click()
  await expect(detail.getByRole("heading")).toHaveText("Ship native Leisure tickets v2")
  await expect(detail.getByRole("button", { name: "Priority", exact: true })).toHaveAttribute("data-value", "3")

  await detail.getByRole("button", { name: "Delete" }).click()
  await detail.getByRole("button", { name: "Confirm delete" }).click()
  await expect(page.locator("#status")).toContainText("Deleted AQU-102.")
  await expect(detail.locator(".byline .number")).toHaveText("AQU-101")

  // Upload a screenshot and a text file directly to AQU-101, preview in lightbox, and delete one
  const shotPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  )
  await detail.locator("input[data-attach-file-input]").setInputFiles([
    { name: "ui-screenshot.png", mimeType: "image/png", buffer: shotPng },
    { name: "debug-log.txt", mimeType: "text/plain", buffer: Buffer.from("line 1\nline 2\n") },
  ])
  await expect(detail.locator("details[data-section='attachments']")).toHaveAttribute("open", "")
  await expect(detail.locator(".attachment-card img.attachment-thumb")).toHaveCount(1)
  await expect(detail.locator(".attachment-card img.attachment-thumb")).toHaveAttribute("src", /^blob:/)
  await expect(detail.locator(".attachment-file-row")).toContainText("debug-log.txt")
  await expect(page.locator("#list button[data-id='AQU-101'] .attach-chip")).toHaveText("2")

  // Preview image in lightbox modal
  await detail.locator("[data-preview-attachment]").first().click()
  const lightbox = page.locator("#attachment-lightbox")
  await expect(lightbox).toBeVisible()
  await expect(lightbox.locator("#lightbox-title")).toHaveText("ui-screenshot.png")
  await expect(lightbox.locator("#lightbox-img")).toHaveAttribute("src", /^blob:/)
  await lightbox.getByRole("button", { name: "Close" }).click()
  await expect(lightbox).toBeHidden()

  // Delete the text file attachment with two-step confirmation
  const logRow = detail.locator(".attachment-file-row", { hasText: "debug-log.txt" })
  await logRow.getByRole("button", { name: "Delete" }).click()
  await logRow.getByRole("button", { name: "Confirm delete" }).click()
  await expect(detail.locator(".attachment-file-row")).toHaveCount(0)
  await expect(page.locator("#list button[data-id='AQU-101'] .attach-chip")).toHaveText("1")

  // Create a new ticket with an attached screenshot right in the ticket modal
  await page.getByRole("button", { name: "New ticket" }).click()
  await expect(ticketModal).toBeVisible()
  await ticketModal.getByLabel("Title").fill("Ticket created with screenshot")
  await ticketModal.locator("#ticket-attachment-input").setInputFiles({
    name: "modal-shot.png", mimeType: "image/png", buffer: shotPng,
  })
  await expect(ticketModal.locator("#ticket-pending-attachments")).toContainText("modal-shot.png")
  await ticketModal.getByRole("button", { name: "Create ticket" }).click()
  await expect(detail.getByRole("heading")).toHaveText("Ticket created with screenshot")
  await expect(detail.locator(".attachment-card")).toContainText("modal-shot.png")
  await detail.locator(".byline-actions").getByRole("button", { name: "Delete" }).click()
  await detail.locator(".byline-actions").getByRole("button", { name: "Confirm delete" }).click()
  await expect(detail.locator(".byline .number")).toHaveText("AQU-101")

  // Remove the screenshot from AQU-101 so subsequent avatar count assertions stay clean
  const shotCard = detail.locator(".attachment-card", { hasText: "ui-screenshot.png" })
  await shotCard.getByRole("button", { name: "Delete" }).click()
  await shotCard.getByRole("button", { name: "Confirm delete" }).click()
  await expect(detail.locator(".attachment-card")).toHaveCount(0)

  // Inline priority update on a Linear-mirrored ticket
  await chooseProp("Priority", "High")
  await expect(detail.getByRole("button", { name: "Priority", exact: true })).toHaveAttribute("data-value", "2")

  // Filter by Priority right from the inbox header popover
  await page.locator("#inbox-filter-btn").click()
  await page.locator("#filter-priority").selectOption("2")
  await expect(page.locator("#filter-bar")).toContainText("Priority: High")
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(page.locator("#list button").first()).toHaveAttribute("data-id", "AQU-101")
  await page.locator("#inbox-filter-reset").click()
  await page.keyboard.press("Escape")

  // Remove a Linear-synced tag directly from the ticket's tag list
  await expect(detail.getByRole("button", { name: "Remove tag LinearSync" })).toBeVisible()
  await detail.getByRole("button", { name: "Remove tag LinearSync" }).click()
  await expect(detail.locator(".tag-chip", { hasText: "LinearSync" })).toHaveCount(0)

  // People management (username-first + uploaded avatar picture) & inline assignment
  await page.getByRole("button", { name: "New person" }).click()
  const personModal = page.locator("#person-dialog")
  await expect(personModal).toBeVisible()
  await personModal.getByLabel("Username").fill("mthomas")
  await personModal.getByLabel("Display name").fill("Matt Thomas")
  await personModal.getByLabel("Email").fill("matt@example.invalid")
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  )
  await personModal.locator("#person-avatar-file").setInputFiles({
    name: "avatar.png", mimeType: "image/png", buffer: tinyPng,
  })
  await expect(personModal.locator("#person-avatar-preview img.avatar-img")).toHaveCount(1)
  await personModal.getByRole("button", { name: "Add person" }).click()
  await expect(page.locator("#people-nav")).toContainText("mthomas")
  await expect(page.locator("#people-nav img.avatar-img")).toHaveCount(1)

  // Status management (create, reorder, rename, delete) via Manage modal
  await page.getByRole("button", { name: "Manage statuses" }).click()
  await expect(manageModal).toBeVisible()
  await manageModal.getByRole("button", { name: "New status" }).click()
  const statusModal = page.locator("#status-dialog")
  await expect(statusModal).toBeVisible()
  await statusModal.getByLabel("Status name").fill("In Review")
  await statusModal.getByLabel("Category").selectOption("in_progress")
  await statusModal.getByRole("button", { name: "indigo" }).click()
  await statusModal.getByRole("button", { name: "Create status" }).click()
  await expect(manageModal).toContainText("In Review")
  await expect(page.locator("#sidebar")).toContainText("In Review")

  // Move "In Review" up one position
  await manageModal.getByRole("button", { name: "Move In Review up" }).click()
  const inReviewRow = manageModal.locator(".manage-item", { hasText: "In Review" })
  await inReviewRow.getByRole("button", { name: "Edit" }).click()
  await statusModal.getByLabel("Status name").fill("Code Review")
  await statusModal.getByRole("button", { name: "Save changes" }).click()
  await expect(manageModal).toContainText("Code Review")
  await expect(page.locator("#sidebar")).toContainText("Code Review")
  await manageModal.getByRole("button", { name: "Close" }).click()

  // Verify inline dropdown updates and comments save WITHOUT flashing "Loading ticket…" or resetting scroll/details
  await detail.getByText("Status history").click()
  await expect(detail.locator("details[data-section='history']")).toHaveAttribute("open", "")
  await page.evaluate(() => {
    globalThis.__detailFlashed = false
    const node = document.getElementById("detail")
    node.scrollTop = 180
    globalThis.__observer = new globalThis.MutationObserver(() => {
      if (node.textContent.includes("Loading ticket")) globalThis.__detailFlashed = true
    })
    globalThis.__observer.observe(node, { childList: true, subtree: true, characterData: true })
  })

  await chooseProp("Assignee", /mthomas/)
  await expect(detail.getByRole("button", { name: "Assignee", exact: true })).toHaveAttribute("data-value", "mthomas")
  await expect(detail.locator("[data-prop-trigger='assignee'] img.avatar-img")).toHaveCount(1)
  await chooseProp("Status", "Code Review")
  await expect(detail.getByRole("button", { name: "Status", exact: true })).toHaveAttribute("data-value", "Code Review")
  await detail.getByLabel("Add comment").fill("Smooth **no-flash** comment.")
  await detail.getByRole("button", { name: "Post comment" }).click()
  await expect(detail.locator(".entry .prose strong", { hasText: "no-flash" })).toBeVisible()

  const flashCheck = await page.evaluate(() => {
    globalThis.__observer.disconnect()
    const node = document.getElementById("detail")
    const hist = node.querySelector("details[data-section='history']")
    return { flashed: globalThis.__detailFlashed, scrollTop: node.scrollTop, historyOpen: Boolean(hist?.open) }
  })
  expect(flashCheck.flashed).toBe(false)
  expect(flashCheck.scrollTop).toBeGreaterThan(0)
  expect(flashCheck.historyOpen).toBe(true)

  // Filter by person mthomas in sidebar
  await page.locator("#people-nav").getByRole("button", { name: /mthomas/ }).click()
  await expect(page.locator("#list button")).toHaveCount(1)
  await expect(page.locator("#filter-bar")).toContainText("Assignee: mthomas")
  await expect(page.locator("#context-bar .context-actions button")).toHaveText(["", ""])
  await expect(page.locator("#context-bar .context-actions [data-edit-person-id]")).toHaveAttribute("title", "Edit person")
  await expect(page.locator("#context-bar .context-actions [data-delete-person]")).toHaveAttribute("title", "Delete person")
  await page.locator("#filter-bar").getByRole("button", { name: "Clear filters" }).click()

  // Automatic Clusters sidebar, search, filtering, and Analyze panel workflow
  await page.locator("[data-toggle-section='clusters']").click()
  await expect(page.locator("#clusters-nav")).toBeVisible()
  await expect(page.locator("#clusters-nav button[data-cluster]").first()).toBeVisible()
  const firstClusterLabel = (await page.locator("#clusters-nav button[data-cluster] .lane-name").first().textContent()).trim()
  await page.locator("#sidebar-cluster-search").fill("zzzz-no-cluster-match")
  await expect(page.locator("#clusters-nav")).toContainText("No matching clusters")
  await page.locator("#sidebar-cluster-search").fill(firstClusterLabel.slice(0, 4))
  await expect(page.locator("#clusters-nav button[data-cluster]").first()).toContainText(firstClusterLabel)
  await page.locator("#sidebar-cluster-search").fill("")
  await page.locator("#clusters-nav button[data-cluster]").first().click()
  await expect(page.locator("#filter-bar")).toContainText("Cluster:")
  await expect(page.locator("#context-bar")).toContainText("cohesion")
  await page.locator("#filter-bar").getByRole("button", { name: "Clear filters" }).click()
  // Also search and select a cluster from the inbox Filter popover, then use Back/Forward history
  await page.locator("#inbox-filter-btn").click()
  await expect(page.locator("#inbox-filter-menu")).toBeVisible()
  await page.locator("#filter-cluster-search").fill("zzzz-no-cluster-match")
  await expect(page.locator("#inbox-filter-clusters-list")).toContainText("No matching clusters")
  await page.locator("#filter-cluster-search").fill(firstClusterLabel.slice(0, 4))
  await expect(page.locator("#inbox-filter-clusters-list button[data-filter-cluster]").first()).toContainText(firstClusterLabel)
  await page.locator("#inbox-filter-clusters-list button[data-filter-cluster]").first().click()
  await expect(page.locator("#filter-bar")).toContainText("Cluster:")
  await page.keyboard.press("Escape")
  await expect(page.locator("#filter-back")).toBeEnabled()
  await expect(page.locator("#filter-forward")).toBeDisabled()
  await page.locator("#filter-back").click()
  await expect(page.locator("#filter-bar")).toBeHidden()
  await expect(page.locator("#filter-forward")).toBeEnabled()
  await page.locator("#filter-forward").click()
  await expect(page.locator("#filter-bar")).toContainText("Cluster:")
  await page.locator("#inbox-filter-btn").click()
  await page.locator("#inbox-filter-reset").click()
  await expect(page.locator("#filter-cluster-search")).toHaveValue("")
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Analyze clusters" }).click()
  await expect(manageModal).toBeVisible()
  await expect(manageModal.locator("#tab-clusters")).toHaveAttribute("aria-selected", "true")
  await expect(manageModal).toContainText("tickets clustered")
  await manageModal.getByRole("button", { name: "Recompute now" }).click()
  await expect(page.locator("#status")).toContainText("Cluster analysis updated")
  await manageModal.getByRole("button", { name: "Close" }).click()

  // Clean up custom status via Manage modal
  await page.getByRole("button", { name: "Manage statuses" }).click()
  const codeReviewRow = manageModal.locator(".manage-item", { hasText: "Code Review" })
  await codeReviewRow.getByRole("button", { name: "Delete" }).click()
  await codeReviewRow.getByRole("button", { name: "Confirm delete" }).click()
  await expect(manageModal).not.toContainText("Code Review")

  // Verify instant optimistic status reorder, Donket loading spinner while saving, and coalesced rapid clicks
  let releaseStatusReorder = null
  let statusReorderCalls = 0
  await page.route("**/statuses", async route => {
    const body = route.request().postDataJSON?.()
    if (body?.action === "reorder") {
      statusReorderCalls++
      if (statusReorderCalls === 1) {
        await new Promise(resolve => { releaseStatusReorder = resolve })
      }
    }
    await route.continue()
  })
  const initialStatusOrder = await manageModal.locator("#manage-list .manage-item strong").allTextContents()
  const targetStatus = initialStatusOrder[2]
  await manageModal.getByRole("button", { name: `Move ${targetStatus} up` }).click()
  // Optimistically moves immediately before server responds, while showing the Donket spinner
  await expect(manageModal.locator("#manage-list .manage-item strong").nth(1)).toHaveText(targetStatus)
  await expect(page.locator("#sidebar [data-lane] .lane-name").nth(2)).toHaveText(targetStatus)
  await expect(manageModal.locator("#manage-busy")).toBeVisible()
  await expect(manageModal.locator("#manage-busy .donket-spinner")).toBeVisible()
  // Second rapid click while first request is still in-flight moves immediately to top
  await manageModal.getByRole("button", { name: `Move ${targetStatus} up` }).click()
  await expect(manageModal.locator("#manage-list .manage-item strong").first()).toHaveText(targetStatus)
  releaseStatusReorder?.()
  await expect(manageModal.locator("#manage-busy")).toBeHidden()
  // Restore original position cleanly
  await manageModal.getByRole("button", { name: `Move ${targetStatus} down` }).click()
  await manageModal.getByRole("button", { name: `Move ${targetStatus} down` }).click()
  await expect(manageModal.locator("#manage-busy")).toBeHidden()
  await expect(manageModal.locator("#manage-list .manage-item strong").nth(2)).toHaveText(targetStatus)
  await page.unroute("**/statuses")
  await manageModal.getByRole("button", { name: "Close" }).click()

  // Verify "Dev Shaped Task" built-in status appears between Backlog and Todo
  const sidebarLanes = await page.locator("#sidebar [data-lane] .lane-name").allTextContents()
  expect(sidebarLanes).toContain("Dev Shaped Task")
  expect(sidebarLanes.indexOf("Dev Shaped Task")).toBe(sidebarLanes.indexOf("Backlog") + 1)
  expect(sidebarLanes.indexOf("Todo")).toBe(sidebarLanes.indexOf("Dev Shaped Task") + 1)

  // Adjustable sidebar and ticket list widths via drag handles, keyboard, and double-click reset
  const railBoxBefore = await page.locator("#rail").boundingBox()
  const inboxBoxBefore = await page.locator("#inbox").boundingBox()
  const railHandle = page.locator("#resize-rail")
  const inboxHandle = page.locator("#resize-inbox")
  const railHandleBox = await railHandle.boundingBox()
  await page.mouse.move(railHandleBox.x + railHandleBox.width / 2, railHandleBox.y + 120)
  await page.mouse.down()
  await page.mouse.move(railHandleBox.x + railHandleBox.width / 2 + 80, railHandleBox.y + 120, { steps: 6 })
  await page.mouse.up()
  const railBoxAfter = await page.locator("#rail").boundingBox()
  expect(railBoxAfter.width).toBeGreaterThan(railBoxBefore.width + 60)

  const inboxHandleBox = await inboxHandle.boundingBox()
  await page.mouse.move(inboxHandleBox.x + inboxHandleBox.width / 2, inboxHandleBox.y + 120)
  await page.mouse.down()
  await page.mouse.move(inboxHandleBox.x + inboxHandleBox.width / 2 + 90, inboxHandleBox.y + 120, { steps: 6 })
  await page.mouse.up()
  const inboxBoxAfter = await page.locator("#inbox").boundingBox()
  expect(inboxBoxAfter.width).toBeGreaterThan(inboxBoxBefore.width + 70)
  expect((await page.locator(".reader").boundingBox()).width).toBeGreaterThanOrEqual(320)
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)

  // Keyboard resize adjusts width and updates aria-valuenow
  await inboxHandle.focus()
  await page.keyboard.press("ArrowLeft")
  const inboxBoxKey = await page.locator("#inbox").boundingBox()
  expect(inboxBoxKey.width).toBeLessThan(inboxBoxAfter.width)

  // Double-click resets both panels to default widths and clears stored overrides
  await railHandle.dblclick()
  await inboxHandle.dblclick()
  const railBoxReset = await page.locator("#rail").boundingBox()
  const inboxBoxReset = await page.locator("#inbox").boundingBox()
  expect(Math.abs(railBoxReset.width - railBoxBefore.width)).toBeLessThanOrEqual(2)
  expect(Math.abs(inboxBoxReset.width - inboxBoxBefore.width)).toBeLessThanOrEqual(2)
  expect(await page.evaluate(() => [
    localStorage.getItem("donket:railWidth"), localStorage.getItem("donket:inboxWidth"),
  ])).toEqual([null, null])

  // Collapsible sidebar and ticket list panes for near-fullscreen ticket viewing
  const baseReaderWidth = (await page.locator(".reader").boundingBox()).width
  await page.getByRole("button", { name: "Hide sidebar" }).click()
  await expect(page.locator("#rail")).toBeHidden()
  await expect(page.locator("#inbox")).toBeVisible()
  const noRailWidth = (await page.locator(".reader").boundingBox()).width
  expect(noRailWidth).toBeGreaterThan(baseReaderWidth)

  await page.getByRole("button", { name: "Hide ticket list" }).click()
  await expect(page.locator("#inbox")).toBeHidden()
  await expect(page.getByRole("button", { name: "Restore panels" })).toHaveAttribute("aria-pressed", "true")
  const fullReaderWidth = (await page.locator(".reader").boundingBox()).width
  expect(fullReaderWidth).toBeGreaterThan(noRailWidth)
  expect(fullReaderWidth).toBeGreaterThanOrEqual(page.viewportSize().width - 4)

  // Stepping tickets still works while ticket list is hidden
  const currentNum = await detail.locator(".byline .number").textContent()
  await detail.locator("[data-step-ticket='1']").click()
  await expect(detail.locator(".byline .number")).not.toHaveText(currentNum)
  await detail.locator("[data-step-ticket='-1']").click()
  await expect(detail.locator(".byline .number")).toHaveText(currentNum)

  // Keyboard shortcuts restore and toggle panes cleanly
  await page.keyboard.press("f")
  await expect(page.locator("#rail")).toBeVisible()
  await expect(page.locator("#inbox")).toBeVisible()
  await page.keyboard.press("[")
  await expect(page.locator("#rail")).toBeHidden()
  await page.keyboard.press("f")
  await expect(page.locator("#rail")).toBeHidden()
  await expect(page.locator("#inbox")).toBeHidden()
  await page.keyboard.press("f")
  await expect(page.locator("#rail")).toBeHidden()
  await expect(page.locator("#inbox")).toBeVisible()
  await page.keyboard.press("[")
  await expect(page.locator("#rail")).toBeVisible()
  await page.keyboard.press("]")
  await expect(page.locator("#inbox")).toBeHidden()
  await page.keyboard.press("]")
  await expect(page.locator("#inbox")).toBeVisible()

  await page.setViewportSize({ width: 375, height: 740 })
  await page.locator("#list button").first().click()
  await expect(detail.getByRole("heading")).toBeVisible()
  await page.getByRole("button", { name: "Tickets", exact: true }).click()
  await expect(page.locator("#list button").first()).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole("button", { name: "Refresh tickets" }).click()
  await expect(page.locator("#status")).toBeEmpty()
  const data = snapshot([sample(77)])
  let granted = false
  const online = await explorer({ account: true, request: async url => {
    switch (new URL(url).pathname) {
      case "/api/v2/auth/token": return Response.json({ access_token: "eyJsample.test.sig" })
      case "/api/v2/auth/logout": return Response.json({})
      case "/v1/snapshot": return granted ? Response.json(data.meta) : new Response(null, { status: 401 })
      case "/v1/tickets": return Response.json({ ...data.meta, issues: data.rows })
      default: throw new Error("Unexpected request")
    }
  } })
  try {
    const login = await browser.newPage()
    await login.goto(online.url)
    const dialog = login.getByRole("dialog")
    await expect(dialog).toBeVisible()
    await login.getByLabel("Username or email").fill("example")
    const pwInput = login.getByLabel("Password", { exact: true })
    await expect(pwInput).toHaveAttribute("type", "password")
    await pwInput.fill("synthetic")
    await dialog.getByRole("button", { name: "Show password" }).click()
    await expect(pwInput).toHaveAttribute("type", "text")
    await expect(dialog.getByRole("button", { name: "Hide password" })).toHaveAttribute("aria-pressed", "true")
    await dialog.getByRole("button", { name: "Hide password" }).click()
    await expect(pwInput).toHaveAttribute("type", "password")
    await dialog.getByRole("button", { name: "Show password" }).click()
    await expect(pwInput).toHaveAttribute("type", "text")
    await dialog.getByRole("button", { name: "Sign in" }).click()
    await expect(dialog).toContainText("Could not load Donket")
    await expect(pwInput).toHaveValue("")
    await expect(pwInput).toHaveAttribute("type", "password")
    granted = true
    await pwInput.fill("synthetic")
    await dialog.getByLabel("Keep me signed in").check()
    await dialog.getByRole("button", { name: "Sign in" }).click()
    await expect(login.locator("#detail")).toContainText("Offline notebook 77")
    await login.getByRole("button", { name: "Sign out" }).click()
    await expect(login.locator("#status")).toContainText("Signed out.")
    await expect(login.locator("body")).not.toContainText("Offline notebook 77")
  } finally { online.server.close() }
  const hosted = fixture(rows)
  const context = await browser.newContext({ serviceWorkers: "block" })
  try {
    // Only synthetic identity and data. Never send credentials to the network.
    await context.route("**/*", async route => {
      const request = route.request()
      if (new URL(request.url()).origin !== site) {
        external.push(request.url())
        return route.abort()
      }
      const response = await dashboard(new Request(request.url(), {
        method: request.method(), headers: await request.allHeaders(), body: request.postDataBuffer(),
      }), hosted.env)
      return route.fulfill({
        status: response.status, headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      })
    })
    const tab = await context.newPage()
    tab.on("pageerror", err => errors.push(err.message))
    await tab.goto(site + "/#ignore-device-keys")
    const form = tab.getByRole("dialog")
    await expect(form).toBeVisible()
    await tab.getByLabel("Username or email").fill("qa")
    const submit = async () => {
      await tab.getByLabel("Password", { exact: true }).fill("synthetic")
      await form.getByRole("button", { name: "Sign in" }).click()
    }
    await submit()
    await expect(form).toContainText("Check your sign-in details")
    await expect(tab.getByLabel("Password", { exact: true })).toHaveValue("")
    hosted.gate.status = 200
    await submit()
    await expect(tab.locator("#detail")).toContainText(rows[54].title)
    // Verify file upload and direct cookie-backed image preview in hosted dashboard mode
    await tab.locator("#detail input[data-attach-file-input]").setInputFiles({
      name: "hosted-shot.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    })
    await expect(tab.locator("#detail .attachment-card img.attachment-thumb")).toHaveAttribute(
      "src", /^\/attachments\/[0-9a-f-]+$/i,
    )
    const hostedShotCard = tab.locator("#detail .attachment-card", { hasText: "hosted-shot.png" })
    await hostedShotCard.getByRole("button", { name: "Delete" }).click()
    await hostedShotCard.getByRole("button", { name: "Confirm delete" }).click()
    await expect(tab.locator("#detail .attachment-card")).toHaveCount(0)
    expect(await tab.evaluate(() => [document.cookie, sessionStorage.length, localStorage.length]))
      .toEqual(["", 0, 0])
    await tab.getByRole("searchbox").fill("AQU-2")
    await expect(tab.locator("#detail")).toContainText("Offline notebook 2")
    const sibling = await context.newPage()
    await sibling.goto(site)
    await expect(sibling.locator("#list button")).toHaveCount(50)
    // Deep link opens the target ticket directly (even past page 1) and syncs URL
    const linked = await context.newPage()
    linked.on("pageerror", err => errors.push(err.message))
    await linked.goto(site + "/AQU-3")
    await expect(linked.locator("#detail")).toContainText("Offline notebook 3")
    expect(new URL(linked.url()).pathname).toBe("/AQU-3")
    await linked.close()
    await tab.getByRole("button", { name: "Sign out" }).click()
    await expect(sibling.getByRole("dialog")).toBeVisible()
    await expect(sibling.locator("#list button")).toHaveCount(0)
    await expect(tab.locator("#detail")).not.toContainText("Offline notebook 2")
    expect(await context.cookies(site)).toEqual([])
    // Deep link survives sign-in gate
    const gated = await context.newPage()
    gated.on("pageerror", err => errors.push(err.message))
    await gated.goto(site + "/AQU-2")
    const gatedForm = gated.getByRole("dialog")
    await expect(gatedForm).toBeVisible()
    await gated.getByLabel("Username or email").fill("qa")
    await gated.getByLabel("Password", { exact: true }).fill("synthetic")
    await gatedForm.getByRole("button", { name: "Sign in" }).click()
    await expect(gated.locator("#detail")).toContainText("Offline notebook 2")
    expect(new URL(gated.url()).pathname).toBe("/AQU-2")
    await gated.getByRole("button", { name: "Sign out" }).click()
    await gated.close()
    await tab.reload()
    await expect(form).toBeVisible()
    const keepBox = form.getByLabel("Keep me signed in")
    await expect(keepBox).not.toBeChecked()
    await tab.getByLabel("Username or email").fill("qa")
    const hostedPw = tab.getByLabel("Password", { exact: true })
    await hostedPw.fill("synthetic")
    await form.getByRole("button", { name: "Show password" }).click()
    await expect(hostedPw).toHaveAttribute("type", "text")
    await keepBox.check()
    await form.getByRole("button", { name: "Sign in" }).click()
    await expect(tab.locator("#detail")).toContainText(rows[54].title)
    const keepCookies = await context.cookies(site)
    expect(keepCookies).toHaveLength(1)
    expect(keepCookies[0].name).toBe("__Host-leisure")
    expect(keepCookies[0].value.startsWith("keep.")).toBe(true)
    expect(keepCookies[0].expires).toBeGreaterThan(Date.now() / 1000 + 25 * 24 * 60 * 60)
    expect(await tab.evaluate(() => [document.cookie, sessionStorage.length, localStorage.length]))
      .toEqual(["", 0, 0])
    await tab.reload()
    await expect(tab.locator("#detail")).toContainText(rows[54].title)
    hosted.gate.status = 403
    await tab.getByRole("button", { name: "Refresh tickets" }).click()
    await expect(form).toBeVisible()
    await expect(hostedPw).toHaveAttribute("type", "password")
    await expect(tab.locator("body")).not.toContainText(rows[54].title)
  } finally {
    await context.close()
    hosted.close()
  }
  expect(errors).toEqual([])
  expect(external).toEqual([])
  console.log("Leisure explorer passed desktop, mobile and simulated sign-in checks.")
} finally {
  await browser?.close()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
