import { describe, expect, it } from "vitest"
import { parseInline, parseMarkdown, renderMarkdown, safeUrl } from "../leisure/web/markdown.mjs"
import { dashboard } from "../leisure/dash.mjs"
import { fixture, site } from "./leisure-dash-fixture.mjs"
import { sample } from "./leisure-sample.mjs"

// Minimal DOM stub to test pure-DOM renderMarkdown() output in Node without extra dependencies.
function createMockDoc() {
  class Node {
    constructor(nodeType, tagName = null, text = "") {
      this.nodeType = nodeType
      this.tagName = tagName
      this.children = []
      this.attrs = {}
      this._text = text
      this.className = ""
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n.nodeType === 11) this.children.push(...n.children)
        else this.children.push(n)
      }
    }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    set textContent(v) { this._text = String(v); this.children = [] }
    get textContent() {
      if (this.nodeType === 3) return this._text
      if (!this.children.length) return this._text
      return this.children.map(c => c.textContent).join("")
    }
  }
  return {
    createElement: tag => new Node(1, tag.toLowerCase()),
    createTextNode: text => new Node(3, null, String(text)),
    createDocumentFragment: () => new Node(11),
  }
}

function walk(node, visit) {
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function collectTags(root) {
  const tags = []
  walk(root, n => { if (n.tagName) tags.push(n.tagName) })
  return tags
}

function findAll(root, predicate) {
  const found = []
  walk(root, n => { if (predicate(n)) found.push(n) })
  return found
}

describe("Markdown parser and pure-DOM renderer", () => {
  it("parses headings, paragraphs, horizontal rules, and line breaks", () => {
    const src = [
      "# Title ##",
      "## Subtitle",
      "###### Deep",
      "",
      "Line one",
      "Line two",
      "",
      "---",
      "",
      "- - -",
    ].join("\n")
    const blocks = parseMarkdown(src)
    expect(blocks).toEqual([
      { type: "heading", level: 1, text: "Title" },
      { type: "heading", level: 2, text: "Subtitle" },
      { type: "heading", level: 6, text: "Deep" },
      { type: "paragraph", text: "Line one\nLine two" },
      { type: "hr" },
      { type: "hr" },
    ])

    const doc = createMockDoc()
    const frag = renderMarkdown(src, doc)
    const headings = findAll(frag, n => /^h[1-6]$/.test(n.tagName ?? ""))
    expect(headings.map(h => [h.tagName, h.className, h.textContent])).toEqual([
      ["h3", "md-h1", "Title"],
      ["h4", "md-h2", "Subtitle"],
      ["h6", "md-h6", "Deep"],
    ])
    expect(findAll(frag, n => n.tagName === "br")).toHaveLength(1)
    expect(findAll(frag, n => n.tagName === "hr")).toHaveLength(2)
  })

  it("handles inline emphasis, strikethrough, escapes, and intraword underscores", () => {
    const doc = createMockDoc()
    const frag = renderMarkdown(
      "**bold** _italic_ ***both*** ~~gone~~ foo_bar_baz 2 * 3 * 4 \\*literal\\* " +
      "**bold *and italic*** *italic **and bold***",
      doc,
    )
    expect(findAll(frag, n => n.tagName === "strong").map(n => n.textContent)).toEqual([
      "bold", "both", "bold and italic", "and bold",
    ])
    expect(findAll(frag, n => n.tagName === "em").map(n => n.textContent)).toEqual([
      "italic", "both", "and italic", "italic and bold",
    ])
    expect(findAll(frag, n => n.tagName === "del").map(n => n.textContent)).toEqual(["gone"])
    expect(frag.textContent).toContain("foo_bar_baz")
    expect(frag.textContent).toContain("2 * 3 * 4")
    expect(frag.textContent).toContain("*literal*")
  })

  it("renders inline code and fenced code blocks verbatim", () => {
    const src = [
      "Use `` `**not bold**` `` inline.",
      "",
      "```ts",
      "const x = '<script>alert(1)</script>'",
      "```",
      "",
      "~~~",
      "```nested```",
      "~~~",
    ].join("\n")
    const doc = createMockDoc()
    const frag = renderMarkdown(src, doc)
    const codes = findAll(frag, n => n.tagName === "code")
    expect(codes.map(c => c.textContent)).toEqual([
      "`**not bold**`",
      "const x = '<script>alert(1)</script>'",
      "```nested```",
    ])
    const langBadges = findAll(frag, n => n.className === "md-code-lang")
    expect(langBadges.map(b => b.textContent)).toEqual(["ts"])
    expect(findAll(frag, n => n.tagName === "strong")).toHaveLength(0)
  })

  it("renders nested lists, ordered lists with custom start, and GFM task lists", () => {
    const src = [
      "- [x] Completed task",
      "- [ ] Open task",
      "  - Nested bullet",
      "",
      "3. Third item",
      "4. Fourth item",
    ].join("\n")
    const doc = createMockDoc()
    const frag = renderMarkdown(src, doc)
    const checkboxes = findAll(frag, n => n.tagName === "input")
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0].checked).toBe(true)
    expect(checkboxes[0].disabled).toBe(true)
    expect(checkboxes[1].checked).toBe(false)
    expect(findAll(frag, n => n.tagName === "ul")).toHaveLength(2)
    const ol = findAll(frag, n => n.tagName === "ol")
    expect(ol).toHaveLength(1)
    expect(ol[0].start).toBe(3)
  })

  it("renders GFM tables with alignment classes, escaped pipes, and code pipes", () => {
    const src = [
      "| Name | Align | Expr |",
      "| :--- | :---: | ---: |",
      "| A \\| B | center | `x | y` |",
    ].join("\n")
    const doc = createMockDoc()
    const frag = renderMarkdown(src, doc)
    const headers = findAll(frag, n => n.tagName === "th")
    expect(headers.map(h => [h.textContent, h.className])).toEqual([
      ["Name", "md-align-left"],
      ["Align", "md-align-center"],
      ["Expr", "md-align-right"],
    ])
    const cells = findAll(frag, n => n.tagName === "td")
    expect(cells.map(c => c.textContent)).toEqual(["A | B", "center", "x | y"])
    expect(findAll(frag, n => n.tagName === "code").map(c => c.textContent)).toEqual(["x | y"])
  })

  it("renders blockquotes recursively", () => {
    const src = "> Outer quote\n> > Inner **quote**\n> - Item"
    const doc = createMockDoc()
    const frag = renderMarkdown(src, doc)
    expect(findAll(frag, n => n.tagName === "blockquote")).toHaveLength(2)
    expect(findAll(frag, n => n.tagName === "strong").map(n => n.textContent)).toEqual(["quote"])
    expect(findAll(frag, n => n.tagName === "li").map(n => n.textContent)).toEqual(["Item"])
  })

  it("sanitizes URLs, keeps raw HTML literal, and renders images as safe links", () => {
    expect(safeUrl("https://example.com/a(b)")).toBe("https://example.com/a(b)")
    expect(safeUrl("mailto:team@example.com")).toBe("mailto:team@example.com")
    expect(safeUrl("javascript:alert(1)")).toBeNull()
    expect(safeUrl("data:text/html,<script>alert(1)</script>")).toBeNull()
    expect(safeUrl("https://example.com/\nfoo")).toBeNull()

    const src = [
      "Raw <img src=x onerror=alert(1)> and <script>alert(1)</script>.",
      "[Docs](https://en.wikipedia.org/wiki/Foo_(bar) \"Wiki\")",
      "[Bad](javascript:alert(1))",
      "![Screenshot](https://example.com/shot.png)",
      "![Evil](javascript:alert(1))",
      "Visit https://example.com/path_(1). And <https://example.org>.",
    ].join("\n")
    const doc = createMockDoc()
    const frag = renderMarkdown(src, doc)
    expect(collectTags(frag)).not.toContain("img")
    expect(collectTags(frag)).not.toContain("script")
    expect(frag.textContent).toContain("<img src=x onerror=alert(1)>")

    const links = findAll(frag, n => n.tagName === "a")
    expect(links.map(a => [a.textContent, a.href, a.target, a.rel])).toEqual([
      ["Docs", "https://en.wikipedia.org/wiki/Foo_(bar)", "_blank", "noopener noreferrer"],
      ["Screenshot", "https://example.com/shot.png", "_blank", "noopener noreferrer"],
      ["https://example.com/path_(1)", "https://example.com/path_(1)", "_blank", "noopener noreferrer"],
      ["https://example.org", "https://example.org/", "_blank", "noopener noreferrer"],
    ])
    expect(links[0].title).toBe("Wiki")
    expect(links[1].className).toBe("md-image-link")
  })

  it("stays linear on pathological unclosed delimiters", () => {
    const start = Date.now()
    const tokens = parseInline("*a _b ~~c `d [e ".repeat(4000))
    expect(tokens.length).toBeGreaterThan(0)
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it("serves /markdown.mjs from the hosted dashboard with strict headers", async () => {
    const { env, close } = fixture([sample(1)])
    try {
      const res = await dashboard(new Request(site + "/markdown.mjs"), env)
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toContain("javascript")
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'")
      expect(await res.text()).toContain("export function renderMarkdown")
    } finally {
      close()
    }
  })
})
