import { decisionsBase, project } from "./site.mjs"
import { renderMarkdown } from "./markdown.mjs"

export const COLORS = ["pine", "teal", "amber", "indigo", "coral", "plum", "sage", "slate"]
export const DEFAULT_STATUSES = [
  { id: "default-triage", name: "Triage", category: "triage", color: "slate", position: 0 },
  { id: "default-backlog", name: "Backlog", category: "backlog", color: "slate", position: 1 },
  { id: "default-dev-shaped-task", name: "Dev Shaped Task", category: "todo", color: "indigo", position: 2 },
  { id: "default-todo", name: "Todo", category: "todo", color: "slate", position: 3 },
  { id: "default-dispatched", name: "Dispatched", category: "in_progress", color: "amber", position: 4 },
  { id: "default-fixed", name: "Fixed", category: "in_progress", color: "plum", position: 5 },
  { id: "default-ready-for-qa", name: "Ready for QA", category: "in_progress", color: "plum", position: 6 },
  { id: "default-awaiting-deployment", name: "Awaiting Deployment", category: "in_progress", color: "teal", position: 7 },
  { id: "default-deployed", name: "Deployed", category: "done", color: "pine", position: 8 },
  { id: "default-done", name: "Done", category: "done", color: "pine", position: 9 },
  { id: "default-canceled", name: "Cancelled", category: "canceled", color: "slate", position: 10 },
  { id: "default-duplicate", name: "Duplicate", category: "canceled", color: "slate", position: 11 },
]
export const STATUSES = DEFAULT_STATUSES.map(s => s.name)
export const STATUS_CATEGORY_LABELS = {
  triage: "Triage",
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  done: "Done",
  canceled: "Cancelled",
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

const SVG_NS = "http://www.w3.org/2000/svg"
let donketClipSeq = 0

function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v))
  }
  if (children.length) node.append(...children)
  return node
}

function icon(path, className = "") {
  const svg = svgEl("svg", { viewBox: "0 0 20 20", "aria-hidden": "true", class: className || null })
  svg.append(svgEl("path", { d: path }))
  return svg
}

export function donketMascotSvg({ animated = false } = {}) {
  const headChildren = [
    svgEl("g", { class: "donket-ear-l" },
      svgEl("path", {
        d: "M47 46 C40 34 36 20 38 14 C40 10 46 16 52 29 C54 35 55 41 54 46 Z",
        fill: "#324258", stroke: "#23334C", "stroke-width": "2.5", "stroke-linejoin": "round",
      }),
      svgEl("path", { d: "M47 41 C43 32 41 23 42 19 C44 21 47 28 50 38 Z", fill: "#ECEAE8" }),
    ),
    svgEl("g", { class: "donket-ear-r" },
      svgEl("path", {
        d: "M58 44 C61 30 68 15 74 11 C78 9 79 18 75 31 C72 39 67 45 64 49 Z",
        fill: "#324258", stroke: "#23334C", "stroke-width": "2.5", "stroke-linejoin": "round",
      }),
      svgEl("path", { d: "M62 42 C64 32 69 22 73 18 C74 22 72 31 67 40 Z", fill: "#ECEAE8" }),
    ),
    svgEl("path", {
      d: "M44 96 C45 86 46 78 44 74 C36 70 32 63 34 55 C36 47 43 42 52 41 C61 40 69 47 71 58 C73 68 71 84 72 95 C64 98 52 98 44 96 Z",
      fill: "#324258", stroke: "#23334C", "stroke-width": "2.4", "stroke-linejoin": "round",
    }),
    svgEl("path", {
      d: "M46 43 L40 39 L44 45 L38 45 L44 49",
      fill: "#23334C", stroke: "#23334C", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round",
    }),
    svgEl("g", { class: "donket-eye" },
      svgEl("ellipse", { cx: "53.5", cy: "61.5", rx: "5.2", ry: "6.4", fill: "#FFFFFF" }),
      svgEl("ellipse", { cx: "54.8", cy: "61.8", rx: "3.1", ry: "4.2", fill: "#23334C" }),
      svgEl("circle", { cx: "53.5", cy: "59.8", r: "1.2", fill: "#FFFFFF" }),
    ),
    svgEl("path", {
      d: "M27 72 C24 65 29 58 37 59 C44 60 49 67 48 75 C47 83 39 87 32 84 C27 82 28 76 27 72 Z",
      fill: "#ECEAE8",
    }),
    svgEl("ellipse", { cx: "32", cy: "70.5", rx: "1.4", ry: "2.2", transform: "rotate(14 32 70.5)", fill: "#23334C" }),
    svgEl("ellipse", { cx: "37.2", cy: "71.2", rx: "1.4", ry: "2.2", transform: "rotate(14 37.2 71.2)", fill: "#23334C" }),
    svgEl("path", {
      class: "donket-smile",
      d: "M35 80 C39.5 80.5 43.5 78.2 45.2 74.5",
      stroke: "#23334C", "stroke-width": "2.3", "stroke-linecap": "round",
    }),
  ]

  const children = []
  if (animated) {
    const clipId = `donket-mouth-${++donketClipSeq}`
    children.push(svgEl("defs", {},
      svgEl("clipPath", { id: clipId },
        svgEl("rect", { x: "-86", y: "-24", width: "86", height: "52" }),
      ),
    ))
    headChildren.push(
      svgEl("g", { class: "donket-mouth" },
        svgEl("path", {
          d: "M30.5 79.4 C35 78.8 40 77.6 43.5 75.5 C43.1 81.4 38.8 84.4 33.8 83.6 C31.4 83.1 30.1 81.4 30.5 79.4 Z",
          fill: "#1C293D", stroke: "#23334C", "stroke-width": "1.6", "stroke-linejoin": "round",
        }),
        svgEl("ellipse", { cx: "36.6", cy: "82.1", rx: "3.6", ry: "1.6", fill: "#D97A7A", opacity: "0.85" }),
      ),
      svgEl("g", { transform: "translate(31.5, 80.5) rotate(-17)", "clip-path": `url(#${clipId})` },
        svgEl("g", { class: "donket-spit-ticket" },
          svgEl("path", {
            d: "M-36 -9.8 C-36 -11.4 -34.7 -12.6 -33.2 -12.6 L-3.2 -12.6 C-1.7 -12.6 -0.4 -11.4 -0.4 -9.8 L-0.4 -3.4 A3.2 3.2 0 0 0 -0.4 3.4 L-0.4 9.8 C-0.4 11.4 -1.7 12.6 -3.2 12.6 L-33.2 12.6 C-34.7 12.6 -36 11.4 -36 9.8 L-36 3.4 A3.2 3.2 0 0 0 -36 -3.4 Z",
            fill: "#FFFFFF", stroke: "#23334C", "stroke-width": "2.2", "stroke-linejoin": "round",
          }),
          svgEl("path", {
            class: "donket-spit-check",
            d: "M-24.2 0.2 L-19.6 4.8 L-11.8 -4.4",
            stroke: "#2361C6", "stroke-width": "2.8", "stroke-linecap": "round", "stroke-linejoin": "round",
          }),
        ),
      ),
      svgEl("path", {
        class: "donket-mouth",
        d: "M30.5 79.4 C35 78.8 40 77.6 43.5 75.5",
        stroke: "#23334C", "stroke-width": "2.2", "stroke-linecap": "round",
      }),
    )
  }

  const head = svgEl("g", { class: "donket-head" }, ...headChildren)

  const ticketOutline = "M78 26 L104 26 A8 8 0 0 1 112 34 L112 51.5 A4.5 4.5 0 0 0 112 60.5 L112 91 A8 8 0 0 1 104 99 L78 99 A8 8 0 0 1 70 91 L70 60.5 A4.5 4.5 0 0 0 70 51.5 L70 34 A8 8 0 0 1 78 26 Z"
  const aquillaTicket = svgEl("g", { class: "donket-aq-ticket" },
    svgEl("path", { class: "donket-ticket-halo", d: ticketOutline, "stroke-width": "6.5", "stroke-linejoin": "round" }),
    svgEl("path", {
      d: "M78 26 L104 26 A8 8 0 0 1 112 34 L112 51.5 A4.5 4.5 0 0 0 107.5 56 L74.5 56 A4.5 4.5 0 0 0 70 51.5 L70 34 A8 8 0 0 1 78 26 Z",
      fill: "#FFFFFF",
    }),
    svgEl("path", {
      d: "M74.5 56 L107.5 56 A4.5 4.5 0 0 0 112 60.5 L112 91 A8 8 0 0 1 104 99 L78 99 A8 8 0 0 1 70 91 L70 60.5 A4.5 4.5 0 0 0 74.5 56 Z",
      fill: "#2361C6",
    }),
    svgEl("path", { d: ticketOutline, stroke: "#23334C", "stroke-width": "2.6", "stroke-linejoin": "round" }),
    svgEl("line", {
      x1: "77", y1: "56", x2: "105", y2: "56",
      stroke: "#FFFFFF", "stroke-width": "1.6", "stroke-dasharray": "2.4 2.8", "stroke-linecap": "round", opacity: "0.85",
    }),
    svgEl("circle", { cx: "79.5", cy: "37.5", r: "3", fill: "#2361C6" }),
    svgEl("rect", { x: "85.5", y: "35.8", width: "18.5", height: "3.2", rx: "1.6", fill: "#23334C", opacity: "0.72" }),
    svgEl("rect", { x: "76.5", y: "44.8", width: "23", height: "3", rx: "1.5", fill: "#CBD5E1" }),
    svgEl("g", { transform: "translate(74.2, 60.8) scale(0.34)" },
      svgEl("path", { d: "M47 14 L56 14 L86 84 L77 84 L51.5 25 L41 51 L34 46.5 Z", fill: "#FFFFFF" }),
      svgEl("path", { d: "M26 66 L33.5 70 L27 84 L18 84 Z", fill: "#FFFFFF" }),
      svgEl("path", { d: "M11 30 C16 41 30 46 39 55 C45.5 62 47 71 46.5 84 C43.5 74 36.5 69 27.5 64 C16 57 9 46 11 30 Z", fill: "#FFFFFF" }),
      svgEl("path", { d: "M19 45 Q32 56 44 72", stroke: "#2361C6", "stroke-width": "2.8", "stroke-linecap": "round" }),
      svgEl("line", { x1: "50.5", y1: "67", x2: "50.5", y2: "75", stroke: "#FFFFFF", "stroke-width": "3.2", "stroke-linecap": "round" }),
      svgEl("line", { x1: "55.2", y1: "61.5", x2: "55.2", y2: "80", stroke: "#FFFFFF", "stroke-width": "3.2", "stroke-linecap": "round" }),
      svgEl("line", { x1: "59.9", y1: "55.5", x2: "59.9", y2: "84", stroke: "#FFFFFF", "stroke-width": "3.2", "stroke-linecap": "round" }),
      svgEl("line", { x1: "64.6", y1: "61.5", x2: "64.6", y2: "80", stroke: "#FFFFFF", "stroke-width": "3.2", "stroke-linecap": "round" }),
      svgEl("line", { x1: "69.3", y1: "67", x2: "69.3", y2: "75", stroke: "#FFFFFF", "stroke-width": "3.2", "stroke-linecap": "round" }),
    ),
  )

  children.push(head, aquillaTicket)

  return svgEl("svg", {
    class: animated ? "donket-mascot is-animated" : "donket-mascot",
    viewBox: animated ? "-40 8 164 106" : "22 8 98 96",
    fill: "none",
    "aria-hidden": "true",
  }, ...children)
}

export function donketQueueSvg() {
  const card = (x, cls, fillCls, content) => {
    const d = `M${x} 32 C${x} 29.8 ${x + 1.8} 28 ${x + 4} 28 L${x + 36} 28 C${x + 38.2} 28 ${x + 40} 29.8 ${x + 40} 32 L${x + 40} 41 A4.2 4.2 0 0 0 ${x + 40} 49.4 L${x + 40} 58 C${x + 40} 60.2 ${x + 38.2} 62 ${x + 36} 62 L${x + 4} 62 C${x + 1.8} 62 ${x} 60.2 ${x} 58 L${x} 49.4 A4.2 4.2 0 0 0 ${x} 41 Z`
    return svgEl("g", { class: cls },
      svgEl("path", { class: "donket-q-ticket", d }),
      svgEl("path", { class: fillCls, d, fill: "#2361C6" }),
      ...content,
    )
  }

  return svgEl("svg", {
    class: "donket-queue-svg",
    viewBox: "0 16 192 68",
    fill: "none",
    "aria-hidden": "true",
  },
  svgEl("ellipse", { class: "donket-trot-sh-1", cx: "36", cy: "76", rx: "16", ry: "3.2", fill: "#2361C6" }),
  svgEl("ellipse", { class: "donket-trot-sh-2", cx: "96", cy: "76", rx: "16", ry: "3.2", fill: "#2361C6" }),
  svgEl("ellipse", { class: "donket-trot-sh-3", cx: "156", cy: "76", rx: "16", ry: "3.2", fill: "#2361C6" }),
  card(16, "donket-trot-1", "donket-trot-fill-1", [
    svgEl("path", { class: "donket-q-symbol", d: "M31.5 42.5 L41 42.5 M30.5 47.8 L40 47.8 M34 39 L32.2 51.2 M38.8 39 L37 51.2" }),
    svgEl("path", { class: "donket-trot-fill-1", d: "M31.5 42.5 L41 42.5 M30.5 47.8 L40 47.8 M34 39 L32.2 51.2 M38.8 39 L37 51.2", stroke: "#FFFFFF", "stroke-width": "2.2", "stroke-linecap": "round" }),
  ]),
  card(76, "donket-trot-2", "donket-trot-fill-2", [
    svgEl("rect", { class: "donket-q-line", x: "86", y: "40.5", width: "20", height: "3", rx: "1.5" }),
    svgEl("rect", { class: "donket-q-line", x: "86", y: "47", width: "14", height: "3", rx: "1.5" }),
    svgEl("rect", { class: "donket-trot-fill-2", x: "86", y: "40.5", width: "20", height: "3", rx: "1.5", fill: "#FFFFFF" }),
    svgEl("rect", { class: "donket-trot-fill-2", x: "86", y: "47", width: "14", height: "3", rx: "1.5", fill: "#FFFFFF", opacity: "0.85" }),
  ]),
  card(136, "donket-trot-3", "donket-trot-fill-3", [
    svgEl("path", { class: "donket-q-check", d: "M149.5 45.2 L154 49.8 L163 40.5" }),
    svgEl("path", { class: "donket-trot-fill-3", d: "M149.5 45.2 L154 49.8 L163 40.5", stroke: "#FFFFFF", "stroke-width": "2.8", "stroke-linecap": "round", "stroke-linejoin": "round" }),
  ]),
  )
}

export function donketSpinnerSvg(className = "") {
  const cls = className ? `donket-spinner ${className}` : "donket-spinner"
  return svgEl("svg", {
    class: cls,
    viewBox: "20 8 56 76",
    fill: "none",
    "aria-hidden": "true",
  },
  svgEl("g", { class: "donket-mini-ear-l" },
    svgEl("path", {
      d: "M36 37 C31 27 29 17 32 13 C35 10 40 16 43 27 L44 35 Z",
      fill: "#324258", stroke: "#23334C", "stroke-width": "2.4", "stroke-linejoin": "round",
    }),
    svgEl("path", { d: "M37 32 C34 25 33 19 34.5 17 C36 18.5 38 24 40 30 Z", fill: "#ECEAE8" }),
  ),
  svgEl("g", { class: "donket-mini-ear-r" },
    svgEl("path", {
      d: "M60 37 C65 27 67 17 64 13 C61 10 56 16 53 27 L52 35 Z",
      fill: "#324258", stroke: "#23334C", "stroke-width": "2.4", "stroke-linejoin": "round",
    }),
    svgEl("path", { d: "M59 32 C62 25 63 19 61.5 17 C60 18.5 58 24 56 30 Z", fill: "#ECEAE8" }),
  ),
  svgEl("circle", { class: "donket-ring-track", cx: "48", cy: "58", r: "22", "stroke-width": "6" }),
  svgEl("g", { class: "donket-spinner-rot" },
    svgEl("circle", {
      class: "donket-spinner-arc", cx: "48", cy: "58", r: "22",
      stroke: "#2361C6", "stroke-width": "6", "stroke-linecap": "round",
    }),
  ),
  )
}

export function inlineLoading(label) {
  const wrap = el("span", "donket-inline-loading")
  wrap.append(donketSpinnerSvg("donket-spinner-sm"), el("span", "", label))
  return wrap
}

export function renderDetailLoading(label = "Loading ticket…", { showWordmark = false } = {}) {
  const detail = document.getElementById("detail")
  if (!detail) return
  const box = el("div", "donket-loader donket-loader-detail")
  box.setAttribute("role", "status")
  box.append(donketMascotSvg({ animated: true }))
  if (showWordmark) {
    const word = el("div", "donket-loader-brand")
    word.append(el("span", "brand-don", "DON"), el("span", "brand-ket", "KET"))
    box.append(word)
  }
  box.append(el("p", "donket-loader-caption", label))
  detail.replaceChildren(box)
}

export function renderListLoading(label = "Hauling tickets…") {
  const list = document.getElementById("list")
  if (!list) return
  const existing = list.querySelector(".donket-loader-list")
  if (existing && list.childElementCount === 1) {
    const caption = existing.querySelector(".donket-loader-caption")
    if (caption) caption.textContent = label
    return
  }
  const box = el("div", "donket-loader donket-loader-list")
  box.setAttribute("role", "status")
  box.append(donketQueueSvg(), el("p", "donket-loader-caption", label))
  list.replaceChildren(box)
}

function folderIcon(color) {
  return icon("M3 5.5A1.5 1.5 0 0 1 4.5 4h4l1.5 2h5.5A1.5 1.5 0 0 1 17 7.5v7A1.5 1.5 0 0 1 15.5 16h-11A1.5 1.5 0 0 1 3 14.5z",
    "folder-icon " + colorClass(color))
}

function paperclipIcon(className = "attach-icon") {
  return icon("M14.5 6.5 8.2 12.8a2.5 2.5 0 1 1-3.5-3.5l7.1-7.1a4 4 0 1 1 5.7 5.7l-7.4 7.4a5.5 5.5 0 1 1-7.8-7.8l6.7-6.7",
    className)
}

function editIcon(className = "") {
  return icon("M13.6 3.7a1.8 1.8 0 0 1 2.6 2.6L7.3 15.2 3.5 16.5l1.3-3.8ZM11.8 5.5l2.7 2.7", className)
}

function archiveIcon(unarchive = false, className = "") {
  return icon(
    unarchive
      ? "M2.5 4h15v3.5h-15zM4 7.5v8.5h12V7.5M10 14V9.5m0 0-2 2m2-2 2 2"
      : "M2.5 4h15v3.5h-15zM4 7.5v8.5h12V7.5M8 11h4",
    className,
  )
}

function trashIcon(className = "") {
  return icon(
    "M4 5.5h12M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M6 5.5l.7 10.2a1.3 1.3 0 0 0 1.3 1.3h4a1.3 1.3 0 0 0 1.3-1.3L14 5.5M8.5 9v4.5M11.5 9v4.5",
    className,
  )
}

function iconActionButton({ iconNode, label, title = label, className = "" }) {
  const btn = el("button", "mini-btn icon-btn" + (className ? " " + className : ""))
  btn.type = "button"
  btn.title = title
  btn.setAttribute("aria-label", label)
  btn.append(iconNode)
  return btn
}

export function formatFileSize(bytes) {
  const n = Number(bytes ?? 0)
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n))} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function fileExtBadge(filename) {
  const idx = String(filename ?? "").lastIndexOf(".")
  if (idx <= 0 || idx === filename.length - 1) return "FILE"
  const ext = filename.slice(idx + 1).replace(/[^a-z0-9]/giu, "").toUpperCase()
  return ext ? ext.slice(0, 5) : "FILE"
}

export function renderPendingAttachments(containerId, items = []) {
  const box = document.getElementById(containerId)
  if (!box) return
  if (!items.length) {
    box.hidden = true
    box.replaceChildren()
    return
  }
  box.hidden = false
  box.replaceChildren(...items.map(item => {
    const chip = el("div", "pending-attach-item")
    if (item.previewUrl) {
      const thumb = document.createElement("img")
      thumb.className = "pending-attach-thumb"
      thumb.src = item.previewUrl
      thumb.alt = ""
      chip.append(thumb)
    } else {
      chip.append(el("span", "attachment-ext", fileExtBadge(item.file.name)))
    }
    const info = el("div", "pending-attach-info")
    const fname = el("span", "pending-attach-name", item.file.name)
    fname.title = item.file.name
    info.append(fname, el("span", "meta", formatFileSize(item.file.size)))
    const remove = el("button", "icon-close pending-attach-remove", "×")
    remove.type = "button"
    remove.dataset.removePendingAttachment = item.id
    remove.setAttribute("aria-label", `Remove ${item.file.name}`)
    chip.append(info, remove)
    return chip
  }))
}

function clusterIcon(color) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 20 20")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("class", "cluster-icon " + colorClass(color))
  const lines = document.createElementNS(ns, "path")
  lines.setAttribute("d", "M7.2 7.4 12.8 6.1M6.9 9.5 11.4 13.4M13.5 8.1 12.8 12.6")
  svg.append(lines)
  for (const [cx, cy] of [[6, 8], [14, 5.8], [12.5, 14.2]]) {
    const dot = document.createElementNS(ns, "circle")
    dot.setAttribute("cx", String(cx))
    dot.setAttribute("cy", String(cy))
    dot.setAttribute("r", "2.1")
    dot.setAttribute("class", "cluster-node")
    svg.append(dot)
  }
  return svg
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
  const lookup = k => (statuses ?? []).find(s => s.name.toLowerCase() === k)
    ?? DEFAULT_STATUSES.find(s => s.name.toLowerCase() === k)
    ?? null
  return lookup(key)
    ?? (key === "canceled" ? lookup("cancelled") : key === "cancelled" ? lookup("canceled") : null)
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

function clusterSearchTerms(query) {
  return String(query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean)
}

function matchesClusterQuery(cluster, query) {
  const terms = clusterSearchTerms(query)
  if (!terms.length) return true
  const haystack = [
    cluster.name,
    cluster.summary,
    cluster.topFolder,
    ...(cluster.keywords ?? []),
    ...(cluster.topTags ?? []),
  ].filter(Boolean).join(" ").toLowerCase()
  return terms.every(term => haystack.includes(term))
}

function matchesUnclusteredQuery(query) {
  const terms = clusterSearchTerms(query)
  return !terms.length || terms.every(term => "unclustered".includes(term))
}

export function renderClusters(clusters, activeClusterId, unclusteredCount = 0, query = "") {
  const list = document.getElementById("clusters-list") ?? document.getElementById("clusters-nav")
  if (!list) return
  const searchWrap = document.getElementById("clusters-search-wrap")
  const hasAny = clusters.length > 0 || unclusteredCount > 0
  if (searchWrap) searchWrap.hidden = !hasAny
  if (!hasAny) {
    list.replaceChildren(el("p", "org-empty", "No clusters yet"))
    return
  }
  const visible = clusters.filter(cluster => matchesClusterQuery(cluster, query))
  const items = visible.map(cluster => {
    const button = el("button", "lane")
    button.dataset.cluster = cluster.id
    button.setAttribute("aria-pressed", String(cluster.id === activeClusterId))
    const pct = Math.round((cluster.cohesion ?? 0) * 100)
    const tipParts = [`${cluster.name} · ${pct}% cohesion`]
    if (cluster.keywords?.length) tipParts.push(`Keywords: ${cluster.keywords.slice(0, 4).join(", ")}`)
    button.title = tipParts.join(" · ")
    button.append(
      clusterIcon(cluster.color),
      el("span", "lane-name", cluster.name),
      el("span", "total", cluster.count ?? cluster.size ?? 0),
    )
    return button
  })
  if (unclusteredCount > 0 && matchesUnclusteredQuery(query)) {
    const button = el("button", "lane")
    button.dataset.cluster = "none"
    button.setAttribute("aria-pressed", String(activeClusterId === "none"))
    button.title = "Tickets not matched to a cluster"
    button.append(
      clusterIcon("slate"),
      el("span", "lane-name", "Unclustered"),
      el("span", "total", unclusteredCount),
    )
    items.push(button)
  }
  if (!items.length) {
    list.replaceChildren(el("p", "org-empty", "No matching clusters"))
    return
  }
  list.replaceChildren(...items)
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

export function renderContextBar({
  cycle, folder, cluster = null, clusterId = "", tag, person, editable, cycleCount,
}) {
  const bar = document.getElementById("context-bar")
  const showUnclustered = clusterId === "none" && !cluster
  if (!cycle && !folder && !cluster && !showUnclustered && !tag && !person) {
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
      const editBtn = iconActionButton({ iconNode: editIcon(), label: "Edit", title: "Edit person" })
      if (person.id) editBtn.dataset.editPersonId = person.id
      else editBtn.dataset.editPersonName = person.username
      actions.append(editBtn)
      if (person.id) {
        const delBtn = iconActionButton({
          iconNode: trashIcon(), label: "Delete", title: "Delete person", className: "danger",
        })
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
      const editBtn = iconActionButton({ iconNode: editIcon(), label: "Edit", title: "Edit cycle" })
      editBtn.dataset.editCycle = cycle.id
      actions.append(editBtn)
      if (cycleCount > 1) {
        const rollBtn = el("button", "mini-btn", "Roll over")
        rollBtn.type = "button"
        rollBtn.dataset.rolloverCycle = cycle.id
        actions.append(rollBtn)
      }
      const delBtn = iconActionButton({
        iconNode: trashIcon(), label: "Delete", title: "Delete cycle", className: "danger",
      })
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
      const editBtn = iconActionButton({ iconNode: editIcon(), label: "Edit", title: "Edit folder" })
      editBtn.dataset.editFolder = folder.id
      const delBtn = iconActionButton({
        iconNode: trashIcon(), label: "Delete", title: "Delete folder", className: "danger",
      })
      delBtn.dataset.deleteFolder = folder.id
      actions.append(editBtn, delBtn)
      top.append(actions)
    }
    parts.push(top)
    if (folder.description) parts.push(el("p", "context-desc", folder.description))
  }
  if (cluster) {
    const top = el("div", "context-top")
    const pct = Math.round((cluster.cohesion ?? 0) * 100)
    top.append(
      clusterIcon(cluster.color),
      el("strong", "", cluster.name),
      el("span", "source-badge", `${pct}% cohesion`),
      el("span", "context-dates",
        `${ticketCountLabel(cluster.count ?? cluster.size)}${cluster.openCount != null ? ` · ${cluster.openCount} open` : ""}`),
    )
    if (cluster.topFolder) top.append(el("span", "source-badge", cluster.topFolder))
    if (editable) {
      const actions = el("div", "context-actions")
      const refreshBtn = el("button", "mini-btn", "Recompute")
      refreshBtn.type = "button"
      refreshBtn.dataset.recomputeClusters = "true"
      actions.append(refreshBtn)
      top.append(actions)
    }
    parts.push(top)
    if (cluster.keywords?.length || cluster.topTags?.length) {
      const kwRow = el("div", "cluster-keywords")
      for (const kw of cluster.keywords ?? []) {
        kwRow.append(el("span", "cluster-kw", kw))
      }
      for (const t of cluster.topTags ?? []) {
        kwRow.append(el("span", "cluster-kw is-tag", `#${t}`))
      }
      parts.push(kwRow)
    }
  } else if (showUnclustered) {
    const top = el("div", "context-top")
    top.append(clusterIcon("slate"), el("strong", "", "Unclustered tickets"))
    if (editable) {
      const actions = el("div", "context-actions")
      const refreshBtn = el("button", "mini-btn", "Recompute")
      refreshBtn.type = "button"
      refreshBtn.dataset.recomputeClusters = "true"
      actions.append(refreshBtn)
      top.append(actions)
    }
    parts.push(top)
    parts.push(el("p", "context-desc",
      "Tickets without a strong similarity match to another ticket yet. Clusters update automatically as tickets change."))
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
      const editBtn = iconActionButton({ iconNode: editIcon(), label: "Edit", title: "Edit tag" })
      editBtn.dataset.editTag = tag.name
      actions.append(editBtn)
      if (tag.source === "custom" || tag.source === "both" || tag.defined) {
        const delBtn = tag.source === "custom"
          ? iconActionButton({ iconNode: trashIcon(), label: "Delete", title: "Delete tag", className: "danger" })
          : el("button", "mini-btn danger", tag.source === "both" ? "Remove custom" : "Reset color")
        delBtn.type = "button"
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
  tab, statuses = [], people = [], cycles = [], folders = [], tags = [],
  clusters = [], clusterMeta = null, filter = "", confirmKey = "", movedStatusId = "",
}) {
  const tabLabels = [
    ["tab-statuses", "statuses", `Statuses (${statuses.length})`],
    ["tab-people", "people", `People (${people.length})`],
    ["tab-cycles", "cycles", `Cycles (${cycles.length})`],
    ["tab-folders", "folders", `Folders (${folders.length})`],
    ["tab-tags", "tags", `Tags (${tags.length})`],
    ["tab-clusters", "clusters", `Clusters (${clusters.length})`],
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

  filterInput.hidden = tab !== "tags" && tab !== "people" && tab !== "clusters"
  if (tab === "people") {
    filterInput.placeholder = "Filter people…"
    filterInput.setAttribute("aria-label", "Filter people")
  } else if (tab === "clusters") {
    filterInput.placeholder = "Filter clusters or keywords…"
    filterInput.setAttribute("aria-label", "Filter clusters")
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
      const row = el("div", "manage-item" + (status.id === movedStatusId ? " is-moved" : ""))
      row.dataset.statusId = status.id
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

  if (tab === "clusters") {
    newBtn.textContent = "Recompute now"
    newBtn.dataset.manageNew = "recompute-clusters"
    const incArch = Boolean(clusterMeta?.includeArchived)
    const statsParts = []
    if (clusterMeta && clusterMeta.ticketCount != null) {
      statsParts.push(`${clusterMeta.clusteredCount}/${clusterMeta.ticketCount} tickets clustered`)
      statsParts.push(`${clusterMeta.unclusteredCount} unclustered`)
    }
    statsParts.push("Updates automatically on ticket edits, comments, tags, and syncs.")
    hint.textContent = statsParts.join(" · ")
    hint.hidden = false

    const summaryBar = el("div", "cluster-summary-bar")
    const archBtn = el("button", "mini-btn cluster-toggle-btn")
    archBtn.type = "button"
    archBtn.dataset.toggleClusterArchived = String(!incArch)
    archBtn.setAttribute("aria-pressed", String(incArch))
    archBtn.textContent = incArch ? "Scope: Active + Archived" : "Scope: Active tickets only"
    summaryBar.append(archBtn)
    if (clusterMeta?.updatedAt) {
      const updated = el("span", "manage-item-meta")
      updated.append("Updated ", date(clusterMeta.updatedAt))
      summaryBar.append(updated)
    }

    const visible = clusters.filter(c => matchesClusterQuery(c, filter))

    if (!visible.length) {
      list.replaceChildren(
        summaryBar,
        el("p", "manage-empty",
          clusters.length ? "No clusters match your filter." : "No clusters detected yet. Add related tickets or recompute."),
      )
      return
    }

    const items = visible.map(cluster => {
      const row = el("div", "manage-item")
      const main = el("div", "manage-item-main")
      const titleRow = el("div", "manage-item-title")
      const pct = Math.round((cluster.cohesion ?? 0) * 100)
      titleRow.append(
        clusterIcon(cluster.color),
        el("strong", "", cluster.name),
        el("span", "source-badge", `${pct}% cohesion`),
        el("span", "manage-item-count",
          `${ticketCountLabel(cluster.count ?? cluster.size)}${cluster.openCount != null ? ` · ${cluster.openCount} open` : ""}`),
      )
      main.append(titleRow)
      const metaBits = []
      if (cluster.topFolder) metaBits.push(`Folder: ${cluster.topFolder}`)
      if (cluster.topTags?.length) metaBits.push(cluster.topTags.map(t => `#${t}`).join(", "))
      if (cluster.keywords?.length) metaBits.push(`Terms: ${cluster.keywords.slice(0, 5).join(", ")}`)
      if (metaBits.length) main.append(el("div", "manage-item-meta", metaBits.join(" · ")))

      const actions = el("div", "manage-item-actions")
      const viewBtn = el("button", "mini-btn", "View")
      viewBtn.type = "button"
      viewBtn.dataset.manageFilterCluster = cluster.id
      actions.append(viewBtn)
      row.append(main, actions)
      return row
    })
    list.replaceChildren(summaryBar, ...items)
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
  lane = "All tickets", hideDone = false, cycle, folder, cluster = null, cycleId, folderId, clusterId = "",
  assignee = "", person = null, priority = "", selectedTags, tagMode,
}) {
  const bar = document.getElementById("filter-bar")
  const hasLane = Boolean(lane && lane !== "All tickets")
  const hasFilters = !!(hasLane || hideDone || cycleId || folderId || clusterId || assignee || priority !== "" || selectedTags.length)
  bar.hidden = !hasFilters
  if (!hasFilters) {
    bar.replaceChildren()
    return
  }
  const nodes = []
  if (hideDone) {
    const chip = el("button", "filter-chip", "Hide done ×")
    chip.dataset.clearHideDone = "true"
    chip.title = "Hiding Done, Deployed, Cancelled, Duplicate, and Archived tickets"
    nodes.push(chip)
  }
  if (hasLane) {
    const chip = el("button", "filter-chip", `Status: ${lane} ×`)
    chip.dataset.clearStatus = "true"
    nodes.push(chip)
  }
  if (priority !== "") {
    const label = PRIORITIES[Number(priority)] ?? priority
    const chip = el("button", "filter-chip", `Priority: ${label} ×`)
    chip.dataset.clearPriority = "true"
    nodes.push(chip)
  }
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
  if (clusterId) {
    const chip = el("button", "filter-chip", `Cluster: ${cluster ? cluster.name : "Unclustered"} ×`)
    chip.dataset.clearCluster = "true"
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

export function renderInboxFilterMenu({
  heading = "Tickets",
  statuses = [], lanes = [], lane = "All tickets", hideDone = false,
  people = [], cycles = [], folders = [], clusters = [], tags = [], unclusteredCount = 0,
  assignee = "", priority = "", folderId = "", cycleId = "", clusterId = "",
  selectedTags = [], tagMode = "all", tagQuery = "", clusterQuery = "",
}) {
  const hasLane = Boolean(lane && lane !== "All tickets")
  const activeCount =
    (hasLane ? 1 : 0) +
    (hideDone ? 1 : 0) +
    (priority !== "" ? 1 : 0) +
    (assignee ? 1 : 0) +
    (folderId ? 1 : 0) +
    (cycleId ? 1 : 0) +
    (clusterId ? 1 : 0) +
    selectedTags.length

  const trigger = document.getElementById("inbox-filter-btn")
  const badge = document.getElementById("inbox-filter-count")
  if (trigger) trigger.classList.toggle("has-filters", activeCount > 0)
  if (badge) {
    badge.hidden = activeCount === 0
    badge.textContent = activeCount ? String(activeCount) : ""
  }

  const hideDoneBtn = document.getElementById("toggle-hide-done")
  if (hideDoneBtn) hideDoneBtn.setAttribute("aria-pressed", String(Boolean(hideDone)))
  const hideDoneCheck = document.getElementById("filter-hide-done")
  if (hideDoneCheck) hideDoneCheck.checked = Boolean(hideDone)

  const title = document.getElementById("inbox-filter-title")
  if (title) title.textContent = `Filter in ${heading || "Tickets"}`
  const reset = document.getElementById("inbox-filter-reset")
  if (reset) reset.hidden = activeCount === 0

  const statusSel = document.getElementById("filter-status")
  if (statusSel) {
    const countByName = new Map(lanes.map(item => [item.name, item.count]))
    const orderedStatuses = statuses.length ? statuses : DEFAULT_STATUSES
    const known = new Set(orderedStatuses.map(s => s.name))
    const extra = lanes.filter(
      item => item.name !== "All tickets" && item.name !== "Archived" && !known.has(item.name),
    )
    const statusItems = [
      { value: "All tickets", label: "Any status" },
      ...orderedStatuses.map(s => {
        const count = countByName.get(s.name) ?? s.count ?? 0
        return { value: s.name, label: `${s.name} (${count})` }
      }),
      ...extra.map(item => ({ value: item.name, label: `${item.name} (${item.count ?? 0})` })),
      { value: "Archived", label: `Archived (${countByName.get("Archived") ?? 0})` },
    ]
    statusSel.replaceChildren(...statusItems.map(opt => {
      const node = document.createElement("option")
      node.value = opt.value
      node.textContent = opt.label
      return node
    }))
    statusSel.value = statusItems.some(opt => opt.value === lane) ? lane : "All tickets"
  }

  const prioSel = document.getElementById("filter-priority")
  if (prioSel) prioSel.value = priority

  const fillSelect = (id, defaultLabel, emptyValue, emptyLabel, options, current) => {
    const sel = document.getElementById(id)
    if (!sel) return
    const items = [
      { value: "", label: defaultLabel },
      { value: emptyValue, label: emptyLabel },
      ...options,
    ]
    sel.replaceChildren(...items.map(opt => {
      const node = document.createElement("option")
      node.value = opt.value
      node.textContent = opt.label
      return node
    }))
    sel.value = current
  }

  fillSelect(
    "filter-assignee", "Any assignee", "none", "Unassigned",
    people.map(p => ({ value: p.username, label: `${p.username} (${p.count ?? 0})` })),
    assignee,
  )
  fillSelect(
    "filter-folder", "Any folder", "none", "No folder",
    folders.map(f => ({ value: f.id, label: `${f.name} (${f.count ?? 0})` })),
    folderId,
  )
  fillSelect(
    "filter-cycle", "Any cycle", "none", "No cycle",
    cycles.map(c => ({ value: c.id, label: `#${c.number} ${c.name} (${c.status})` })),
    cycleId,
  )

  const clusterClearBtn = document.getElementById("inbox-filter-cluster-clear")
  if (clusterClearBtn) clusterClearBtn.hidden = !clusterId

  const clustersBox = document.getElementById("inbox-filter-clusters-list")
  if (clustersBox) {
    const visibleClusters = clusters.filter(c => matchesClusterQuery(c, clusterQuery))
    const showUnclustered = unclusteredCount > 0 && matchesUnclusteredQuery(clusterQuery)
    const buttons = visibleClusters.map(cluster => {
      const button = el("button", "tag-pill " + colorClass(cluster.color))
      button.type = "button"
      button.dataset.filterCluster = cluster.id
      button.setAttribute("aria-pressed", String(cluster.id === clusterId))
      const pct = Math.round((cluster.cohesion ?? 0) * 100)
      const tipParts = [`${cluster.name} · ${pct}% cohesion`]
      if (cluster.keywords?.length) tipParts.push(`Keywords: ${cluster.keywords.slice(0, 4).join(", ")}`)
      button.title = tipParts.join(" · ")
      button.append(
        clusterIcon(cluster.color),
        el("span", "tag-label", cluster.name),
        el("span", "total", cluster.count ?? cluster.size ?? 0),
      )
      return button
    })
    if (showUnclustered) {
      const button = el("button", "tag-pill " + colorClass("slate"))
      button.type = "button"
      button.dataset.filterCluster = "none"
      button.setAttribute("aria-pressed", String(clusterId === "none"))
      button.title = "Tickets not matched to a cluster"
      button.append(
        clusterIcon("slate"),
        el("span", "tag-label", "Unclustered"),
        el("span", "total", unclusteredCount),
      )
      buttons.push(button)
    }
    if (!buttons.length) {
      const hasAny = clusters.length > 0 || unclusteredCount > 0
      clustersBox.replaceChildren(el("p", "org-empty", hasAny ? "No matching clusters" : "No clusters yet"))
    } else {
      clustersBox.replaceChildren(...buttons)
    }
  }

  const modeBtn = document.getElementById("inbox-filter-tag-mode")
  if (modeBtn) {
    modeBtn.hidden = selectedTags.length < 2
    modeBtn.textContent = tagMode === "any" ? "Match: Any tag" : "Match: All tags"
  }

  const tagsBox = document.getElementById("inbox-filter-tags-list")
  if (tagsBox) {
    const needle = tagQuery.trim().toLowerCase()
    const visible = needle
      ? tags.filter(t => t.name.toLowerCase().includes(needle))
      : tags
    if (!visible.length) {
      tagsBox.replaceChildren(el("p", "org-empty", tags.length ? "No matching tags" : "No tags yet"))
    } else {
      const activeSet = new Set(selectedTags.map(t => t.toLowerCase()))
      tagsBox.replaceChildren(...visible.map(tag => {
        const button = el("button", "tag-pill " + colorClass(tag.color))
        button.type = "button"
        button.dataset.filterTag = tag.name
        button.setAttribute("aria-pressed", String(activeSet.has(tag.name.toLowerCase())))
        button.append(el("span", "tag-dot"), el("span", "tag-label", tag.name), el("span", "total", tag.count))
        return button
      }))
    }
  }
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

export function renderList(rows, selected, { statuses = [], people = [], sort = "newest" } = {}) {
  const list = document.getElementById("list")
  if (!rows.length) {
    list.replaceChildren(el("p", "empty", "No tickets match this view."))
    return
  }
  const showCreated = sort === "oldest_date" || sort === "newest_date"
  list.replaceChildren(...rows.map(row => {
    const button = el("button", "ticket")
    button.dataset.id = row.id
    if (row.id === selected) button.setAttribute("aria-current", "true")
    const header = el("span", "row")
    header.append(marker(row.status, statuses), el("span", "number", row.id))
    if (row.archivedAt) header.append(el("span", "archived", "Archived"))
    const stamp = date(showCreated ? (row.createdAt ?? row.updatedAt) : row.updatedAt, true)
    if (showCreated && row.createdAt && stamp.title) stamp.title = `Created ${stamp.title}`
    header.append(stamp)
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
    if (row.clusterName) {
      const chip = el("span", "badge-chip cluster-chip " + colorClass(row.clusterColor))
      chip.append(clusterIcon(row.clusterColor), row.clusterName)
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
    if (row.attachmentCount > 0) {
      const chip = el("span", "badge-chip attach-chip")
      chip.title = row.attachmentCount === 1 ? "1 file attachment" : `${row.attachmentCount} file attachments`
      chip.append(paperclipIcon("attach-chip-icon"), String(row.attachmentCount))
      badges.push(chip)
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

function renderAttachmentsSection(ticket, context, snapshotState) {
  const all = Array.isArray(ticket.attachments) ? ticket.attachments : []
  const fileItems = all.filter(item => item && item.kind === "file")
  const linkItems = all.filter(item => item && item.kind !== "file")
  if (!context.editable && !fileItems.length && !linkItems.length) return null

  const fold = el("details")
  fold.dataset.section = "attachments"
  fold.open = context.forceOpenAttachments
    ? true
    : snapshotState?.openSections.has("attachments")
      ? snapshotState.openSections.get("attachments")
      : fileItems.length > 0

  const summary = el("summary", "", "Attachments")
  summary.append(el("span", "total", all.length))
  fold.append(summary)

  if (context.editable) {
    const dropzone = el("div", "attach-dropzone")
    dropzone.dataset.attachDropzone = ticket.id
    const fileInput = document.createElement("input")
    fileInput.type = "file"
    fileInput.multiple = true
    fileInput.hidden = true
    fileInput.dataset.attachFileInput = ticket.id
    fileInput.setAttribute("aria-label", "Upload attachment")
    const browseBtn = el("button", "attach-browse-btn", "choose files")
    browseBtn.type = "button"
    browseBtn.dataset.attachTrigger = ticket.id
    const text = el("span", "attach-drop-text")
    text.append(paperclipIcon("attach-drop-icon"), "Drop screenshots or files here, paste with ⌘V, or ", browseBtn)
    dropzone.append(fileInput, text)
    fold.append(dropzone)
  }

  const imageFiles = fileItems.filter(item => item.isImage)
  const otherFiles = fileItems.filter(item => !item.isImage)

  if (imageFiles.length) {
    const gallery = el("div", "attachment-gallery")
    for (const item of imageFiles) {
      const card = el("div", "attachment-card is-image")
      const previewBtn = el("button", "attachment-preview-btn")
      previewBtn.type = "button"
      previewBtn.dataset.previewAttachment = item.id
      previewBtn.setAttribute("aria-label", `Preview ${item.filename || item.title}`)
      const img = document.createElement("img")
      img.className = "attachment-thumb"
      img.dataset.attachmentId = item.id
      img.alt = item.filename || item.title || "Attachment"
      img.loading = "lazy"
      const cachedUrl = context.hosted ? item.url : context.attachmentUrls?.get(item.id)
      if (cachedUrl) img.src = cachedUrl
      previewBtn.append(img)

      const foot = el("div", "attachment-card-foot")
      const info = el("div", "attachment-card-info")
      const fname = el("span", "attachment-name", item.filename || item.title)
      fname.title = item.filename || item.title
      const meta = el("span", "attachment-meta")
      meta.append(formatFileSize(item.size))
      if (item.createdAt) meta.append(" · ", date(item.createdAt, true))
      info.append(fname, meta)

      const actions = el("div", "attachment-actions")
      const dlBtn = el("button", "mini-btn", "Download")
      dlBtn.type = "button"
      dlBtn.dataset.downloadAttachment = item.id
      dlBtn.dataset.filename = item.filename || item.title || "attachment"
      actions.append(dlBtn)
      if (context.editable) {
        const confirming = context.confirmDeleteAttachment === item.id
        const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
          confirming ? "Confirm delete" : "Delete")
        delBtn.type = "button"
        delBtn.dataset.deleteAttachment = item.id
        delBtn.dataset.ticketId = ticket.id
        actions.append(delBtn)
      }
      foot.append(info, actions)
      card.append(previewBtn, foot)
      gallery.append(card)
    }
    fold.append(gallery)
  }

  if (otherFiles.length) {
    const fileList = el("div", "attachment-files")
    for (const item of otherFiles) {
      const row = el("div", "attachment-file-row")
      const badge = el("span", "attachment-ext", fileExtBadge(item.filename || item.title))
      const info = el("div", "attachment-file-info")
      const fname = el("span", "attachment-name", item.filename || item.title)
      fname.title = item.filename || item.title
      const meta = el("span", "attachment-meta")
      meta.append(formatFileSize(item.size))
      if (item.contentType && item.contentType !== "application/octet-stream") {
        meta.append(" · ", item.contentType)
      }
      if (item.createdAt) meta.append(" · ", date(item.createdAt, true))
      info.append(fname, meta)

      const actions = el("div", "attachment-actions")
      const dlBtn = el("button", "mini-btn", "Download")
      dlBtn.type = "button"
      dlBtn.dataset.downloadAttachment = item.id
      dlBtn.dataset.filename = item.filename || item.title || "attachment"
      actions.append(dlBtn)
      if (context.editable) {
        const confirming = context.confirmDeleteAttachment === item.id
        const delBtn = el("button", "mini-btn danger" + (confirming ? " confirming" : ""),
          confirming ? "Confirm delete" : "Delete")
        delBtn.type = "button"
        delBtn.dataset.deleteAttachment = item.id
        delBtn.dataset.ticketId = ticket.id
        actions.append(delBtn)
      }
      row.append(badge, info, actions)
      fileList.append(row)
    }
    fold.append(fileList)
  }

  if (linkItems.length) {
    const linksWrap = el("div", "attachment-links")
    linksWrap.append(...linkItems.map(attachment))
    fold.append(linksWrap)
  }

  return fold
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

  if (ticket.cluster) {
    const pill = el("button", "cluster-prop-pill " + colorClass(ticket.cluster.color))
    pill.type = "button"
    pill.dataset.cluster = ticket.cluster.id
    pill.title = ticket.cluster.summary || ticket.cluster.name
    pill.append(clusterIcon(ticket.cluster.color), el("span", "", ticket.cluster.name))
    const parts = [pill]
    if (ticket.cluster.score != null) {
      parts.push(el("span", "similarity-score", `${Math.round(ticket.cluster.score * 100)}% fit`))
    }
    add("Cluster", ...parts)
  }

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
      donketMascotSvg({ animated: false }),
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
  const sticky = el("div", "detail-sticky")
  const header = el("div", "row byline")
  header.append(el("span", "number", ticket.id))
  if (ticket.archivedAt) header.append(el("span", "archived", "Archived"))
  if (context.editable) {
    const actions = el("div", "byline-actions")
    const attachBtn = iconActionButton({
      iconNode: paperclipIcon(""), label: "Attach", title: "Attach files",
    })
    attachBtn.dataset.attachTrigger = ticket.id
    const editBtn = iconActionButton({
      iconNode: editIcon(), label: "Edit", title: "Edit ticket",
    })
    editBtn.dataset.editTicket = ticket.id
    const archived = !!ticket.archivedAt
    const archiveBtn = iconActionButton({
      iconNode: archiveIcon(archived),
      label: archived ? "Unarchive" : "Archive",
      title: archived ? "Unarchive ticket" : "Archive ticket",
    })
    archiveBtn.dataset.toggleArchiveTicket = ticket.id
    archiveBtn.dataset.archived = String(archived)
    actions.append(attachBtn, editBtn, archiveBtn)
    if (isLocal) {
      const confirming = context.confirmDeleteTicket === ticket.id
      const delBtn = confirming
        ? el("button", "mini-btn danger confirming", "Confirm delete")
        : iconActionButton({
          iconNode: trashIcon(), label: "Delete", title: "Delete ticket", className: "danger",
        })
      delBtn.type = "button"
      delBtn.dataset.deleteTicket = ticket.id
      actions.append(delBtn)
    }
    header.append(actions)
  }
  const nav = el("span", "browse-nav byline-nav")
  nav.setAttribute("role", "group")
  nav.setAttribute("aria-label", "Browse tickets")
  const prevBtn = el("button", "browse-btn")
  prevBtn.type = "button"
  prevBtn.dataset.stepTicket = "-1"
  prevBtn.title = "Previous ticket (↑)"
  prevBtn.setAttribute("aria-label", "Previous ticket")
  prevBtn.disabled = !context.canPrev
  prevBtn.append(icon("M10 15V5m0 0-4 4m4-4 4 4"))
  const nextBtn = el("button", "browse-btn")
  nextBtn.type = "button"
  nextBtn.dataset.stepTicket = "1"
  nextBtn.title = "Next ticket (↓)"
  nextBtn.setAttribute("aria-label", "Next ticket")
  nextBtn.disabled = !context.canNext
  nextBtn.append(icon("M10 5v10m0 0-4-4m4 4 4-4"))
  nav.append(prevBtn, nextBtn)
  header.append(nav)
  sticky.append(header)
  paper.append(el("h2", "", ticket.title), properties(ticket, context),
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
  section("cluster-similar", "Similar in cluster", ticket.cluster?.similarTickets, item => {
    const link = ticketLink(item.id, item.title)
    if (item.similarity != null) {
      link.append(el("span", "similarity-score", `${Math.round(item.similarity * 100)}%`))
    }
    return link
  }, false)
  section("decisions", "Decisions", ticket.decisions, decision, true)
  const attachmentsNode = renderAttachmentsSection(ticket, context, snapshotState)
  if (attachmentsNode) paper.append(attachmentsNode)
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
  detail.replaceChildren(sticky, paper)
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
