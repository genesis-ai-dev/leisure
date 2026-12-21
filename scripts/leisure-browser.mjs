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
import { decisionsBase, linearBase, project } from "../leisure/web/site.mjs"

const dir = mkdtempSync(join(tmpdir(), "leisure-browser-"))
process.env.LEISURE_DECISIONS_DIR = dir
writeFileSync(join(dir, "0021-example.md"), "# 0021 Example decision\nAQU-101\n")
const local = openLedger(dir, true)
const rows = Array.from({ length: 54 }, (_, n) => sample(n + 1))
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
  await expect(detail.getByRole("heading")).toHaveText(rows[54].title)
  await expect(detail.getByRole("link", { name: "Open in Linear" }))
    .toHaveAttribute("href", linearBase + "AQU-101")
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
  await page.getByRole("button", { name: /Show more/ }).click()
  await expect(page.locator("#list button")).toHaveCount(56)
  await page.keyboard.press("/")
  const search = page.getByRole("searchbox")
  await expect(search).toBeFocused()
  await search.fill("notebook 2")
  await expect(detail.getByRole("heading")).toHaveText("Offline notebook 29")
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
    ["people", "#people-nav"], ["cycles", "#cycles-nav"], ["folders", "#folders-nav"], ["tags", "#tags-nav"],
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
  const emptyCycleBox = await detail.locator("[data-prop-trigger='cycle'] .cycle-dot.is-empty").boundingBox()
  expect(emptyCycleBox.width).toBeLessThanOrEqual(16)
  expect(emptyCycleBox.height).toBeLessThanOrEqual(16)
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
  await page.getByRole("button", { name: "+ New ticket" }).click()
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
  await expect(detail.locator(".byline .local-badge")).toHaveText("Leisure")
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

  // Inline priority update on a Linear-mirrored ticket
  await chooseProp("Priority", "High")
  await expect(detail.getByRole("button", { name: "Priority", exact: true })).toHaveAttribute("data-value", "2")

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
  await page.locator("#filter-bar").getByRole("button", { name: "Clear filters" }).click()

  // Clean up custom status via Manage modal
  await page.getByRole("button", { name: "Manage statuses" }).click()
  const codeReviewRow = manageModal.locator(".manage-item", { hasText: "Code Review" })
  await codeReviewRow.getByRole("button", { name: "Delete" }).click()
  await codeReviewRow.getByRole("button", { name: "Confirm delete" }).click()
  await expect(manageModal).not.toContainText("Code Review")
  await manageModal.getByRole("button", { name: "Close" }).click()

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
    await login.getByLabel("Password").fill("synthetic")
    await dialog.getByRole("button", { name: "Sign in" }).click()
    await expect(dialog).toContainText("Could not load Leisure")
    await expect(login.getByLabel("Password")).toHaveValue("")
    granted = true
    await login.getByLabel("Password").fill("synthetic")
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
        method: request.method(), headers: await request.allHeaders(), body: request.postData(),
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
      await tab.getByLabel("Password").fill("synthetic")
      await form.getByRole("button", { name: "Sign in" }).click()
    }
    await submit()
    await expect(form).toContainText("Check your sign-in details")
    await expect(tab.getByLabel("Password")).toHaveValue("")
    hosted.gate.status = 200
    await submit()
    await expect(tab.locator("#detail")).toContainText(rows[54].title)
    expect(await tab.evaluate(() => [document.cookie, sessionStorage.length, localStorage.length]))
      .toEqual(["", 0, 0])
    await tab.getByRole("searchbox").fill("AQU-2")
    await expect(tab.locator("#detail")).toContainText("Offline notebook 2")
    const sibling = await context.newPage()
    await sibling.goto(site)
    await expect(sibling.locator("#list button")).toHaveCount(50)
    await tab.getByRole("button", { name: "Sign out" }).click()
    await expect(sibling.getByRole("dialog")).toBeVisible()
    await expect(sibling.locator("#list button")).toHaveCount(0)
    await expect(tab.locator("#detail")).not.toContainText("Offline notebook 2")
    expect(await context.cookies(site)).toEqual([])
    await tab.reload()
    await expect(form).toBeVisible()
    await tab.getByLabel("Username or email").fill("qa")
    await submit()
    await expect(tab.locator("#detail")).toContainText(rows[54].title)
    hosted.gate.status = 403
    await tab.getByRole("button", { name: "Refresh tickets" }).click()
    await expect(form).toBeVisible()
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
