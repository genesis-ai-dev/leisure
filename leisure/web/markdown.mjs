// Pure-DOM CommonMark + GFM renderer for Leisure ticket prose.
// Never parses raw HTML or sets innerHTML; every node is created via DOM APIs.

const MAX_BLOCK_DEPTH = 16
const MAX_INLINE_DEPTH = 12
const WORD_CHAR = /[\p{L}\p{N}]/u
const ESCAPABLE = new Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~")

export function safeUrl(raw, { allowMailto = true } = {}) {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href
    if (allowMailto && parsed.protocol === "mailto:") return parsed.href
    return null
  } catch {
    return null
  }
}

function isBlank(line) {
  return /^[ \t]*$/.test(line)
}

function isHr(line) {
  return /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line)
}

function matchFence(line) {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/.exec(line)
  if (!match) return null
  const marker = match[1]
  const info = match[2].trim()
  if (marker[0] === "`" && info.includes("`")) return null
  const lang = info.split(/[ \t]+/, 1)[0] || ""
  return { char: marker[0], len: marker.length, lang }
}

function matchHeading(line) {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line)
  if (!match) return null
  const raw = (match[2] ?? "").trim().replace(/[ \t]+#+[ \t]*$/, "")
  return { level: match[1].length, text: raw }
}

function matchListStart(line) {
  if (isHr(line)) return null
  const ul = /^( *)([-*+])(?:[ \t]+(.*)|[ \t]*)$/.exec(line)
  if (ul) {
    const indent = ul[1].length
    if (indent >= 4) return null
    const rest = ul[3] ?? ""
    const markerWidth = ul[2].length + Math.max(1, line.length - indent - ul[2].length - rest.length)
    return { ordered: false, marker: ul[2], start: 1, indent, contentIndent: indent + markerWidth, rest }
  }
  const ol = /^( *)(\d{1,9})([.)])(?:[ \t]+(.*)|[ \t]*)$/.exec(line)
  if (ol) {
    const indent = ol[1].length
    if (indent >= 4) return null
    const rest = ol[4] ?? ""
    const prefixLen = ol[2].length + ol[3].length
    const markerWidth = prefixLen + Math.max(1, line.length - indent - prefixLen - rest.length)
    return {
      ordered: true,
      marker: ol[3],
      start: Number(ol[2]),
      indent,
      contentIndent: indent + markerWidth,
      rest,
    }
  }
  return null
}

function splitTableCells(line) {
  let trimmed = line.trim()
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1)
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1)
  const cells = []
  let current = ""
  let inCode = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === "\\" && !inCode && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|"
      i++
      continue
    }
    if (ch === "`") {
      let run = 1
      while (i + run < trimmed.length && trimmed[i + run] === "`") run++
      if (!inCode) inCode = run
      else if (inCode === run) inCode = 0
      current += trimmed.slice(i, i + run)
      i += run - 1
      continue
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim())
      current = ""
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function parseTableDelimiter(line, expectedCols) {
  if (!line || !line.includes("|")) return null
  const cells = splitTableCells(line)
  if (cells.length !== expectedCols || !cells.length) return null
  const alignments = []
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null
    const left = cell.startsWith(":")
    const right = cell.endsWith(":")
    alignments.push(left && right ? "center" : right ? "right" : left ? "left" : "")
  }
  return alignments
}

function matchTableHeader(lines, index) {
  if (index + 1 >= lines.length) return null
  const headerLine = lines[index]
  const delimLine = lines[index + 1]
  if (!headerLine.includes("|") || !delimLine.includes("|")) return null
  const headers = splitTableCells(headerLine)
  if (!headers.length) return null
  const alignments = parseTableDelimiter(delimLine, headers.length)
  if (!alignments) return null
  return { headers, alignments }
}

function leadingSpaces(line) {
  let n = 0
  while (n < line.length && line[n] === " ") n++
  return n
}

function stripIndent(line, count) {
  let removed = 0
  let i = 0
  while (i < line.length && removed < count) {
    if (line[i] === " ") {
      removed++
      i++
    } else if (line[i] === "\t") {
      removed += 2
      i++
    } else {
      break
    }
  }
  return line.slice(i)
}

function isBlockInterrupt(lines, index) {
  const line = lines[index]
  if (isBlank(line)) return true
  if (matchFence(line) || matchHeading(line) || isHr(line) || /^ {0,3}>/.test(line)) return true
  if (matchTableHeader(lines, index)) return true
  const list = matchListStart(line)
  if (list && (!list.ordered || list.start === 1) && list.rest !== "") return true
  return false
}

export function parseBlocks(lines, depth = 0) {
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (isBlank(line)) {
      i++
      continue
    }

    // Fenced code block
    const fence = matchFence(line)
    if (fence) {
      const codeLines = []
      const closeRe = new RegExp(`^ {0,3}${fence.char === "`" ? "`" : "~"}{${fence.len},}[ \\t]*$`)
      i++
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push({ type: "code", lang: fence.lang, content: codeLines.join("\n") })
      continue
    }

    // ATX heading
    const heading = matchHeading(line)
    if (heading) {
      blocks.push({ type: "heading", level: heading.level, text: heading.text })
      i++
      continue
    }

    // Horizontal rule
    if (isHr(line)) {
      blocks.push({ type: "hr" })
      i++
      continue
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoted = []
      while (i < lines.length) {
        if (/^ {0,3}>/.test(lines[i])) {
          quoted.push(lines[i].replace(/^ {0,3}> ?/, ""))
          i++
        } else if (!isBlank(lines[i]) && quoted.length && !isBlank(quoted.at(-1)) &&
            !isBlockInterrupt(lines, i)) {
          quoted.push(lines[i])
          i++
        } else {
          break
        }
      }
      blocks.push({
        type: "blockquote",
        blocks: depth < MAX_BLOCK_DEPTH
          ? parseBlocks(quoted, depth + 1)
          : [{ type: "paragraph", text: quoted.join("\n") }],
      })
      continue
    }

    // GFM table
    const table = matchTableHeader(lines, i)
    if (table) {
      i += 2
      const rows = []
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes("|")) {
        if (matchFence(lines[i]) || matchHeading(lines[i]) || isHr(lines[i]) || /^ {0,3}>/.test(lines[i])) {
          break
        }
        const cells = splitTableCells(lines[i])
        const normalized = table.headers.map((_, col) => cells[col] ?? "")
        rows.push(normalized)
        i++
      }
      blocks.push({ type: "table", headers: table.headers, alignments: table.alignments, rows })
      continue
    }

    // Ordered or unordered list
    const listStart = matchListStart(line)
    if (listStart) {
      const items = []
      let loose = false
      const { ordered, marker, start } = listStart

      while (i < lines.length) {
        const itemMatch = matchListStart(lines[i])
        if (!itemMatch || itemMatch.ordered !== ordered || itemMatch.marker !== marker ||
            itemMatch.indent > listStart.indent + 1) {
          break
        }
        const itemLines = [itemMatch.rest]
        const minSubIndent = Math.max(itemMatch.indent + 2, Math.min(itemMatch.contentIndent, itemMatch.indent + 4))
        i++

        let hadBlank = false
        while (i < lines.length) {
          const next = lines[i]
          if (isBlank(next)) {
            let look = i + 1
            while (look < lines.length && isBlank(lines[look])) look++
            if (look >= lines.length) {
              i = look
              break
            }
            const nextNonBlank = lines[look]
            if (leadingSpaces(nextNonBlank) >= minSubIndent) {
              itemLines.push("")
              hadBlank = true
              i++
              continue
            }
            const sibling = matchListStart(nextNonBlank)
            if (sibling && sibling.ordered === ordered && sibling.marker === marker &&
                sibling.indent <= listStart.indent + 1) {
              loose = true
              i = look
              break
            }
            i = look
            break
          }

          if (leadingSpaces(next) >= minSubIndent) {
            itemLines.push(stripIndent(next, itemMatch.contentIndent))
            i++
            continue
          }

          // Another item of the same or different list, or another block starts
          if (isBlockInterrupt(lines, i) || matchListStart(next)) break

          // Lazy continuation line inside current item
          itemLines.push(next.trim())
          i++
        }

        if (hadBlank) loose = true

        let checked = null
        const task = /^\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/.exec(itemLines[0])
        if (task) {
          checked = task[1] !== " "
          itemLines[0] = task[2] ?? ""
        }

        const itemBlocks = depth < MAX_BLOCK_DEPTH
          ? parseBlocks(itemLines, depth + 1)
          : [{ type: "paragraph", text: itemLines.join("\n") }]
        items.push({ checked, blocks: itemBlocks })
      }

      blocks.push({ type: "list", ordered, start, loose, items })
      continue
    }

    // Paragraph
    const paraLines = [line]
    i++
    while (i < lines.length && !isBlockInterrupt(lines, i)) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") })
  }

  return blocks
}

function findBalancedBrackets(text, openIndex) {
  let depth = 0
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i]
    if (ch === "\\" && i + 1 < text.length) {
      i++
      continue
    }
    if (ch === "`") {
      let run = 1
      while (i + run < text.length && text[i + run] === "`") run++
      const close = findClosingBackticks(text, i + run, run)
      if (close !== -1) {
        i = close + run - 1
        continue
      }
      i += run - 1
      continue
    }
    if (ch === "[") depth++
    else if (ch === "]") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findClosingBackticks(text, from, count) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "`") {
      let run = 1
      while (i + run < text.length && text[i + run] === "`") run++
      if (run === count) return i
      i += run - 1
    }
  }
  return -1
}

function parseLinkDestination(text, openParenIndex) {
  let i = openParenIndex + 1
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++
  if (i >= text.length) return null

  let url
  if (text[i] === "<") {
    const end = text.indexOf(">", i + 1)
    if (end === -1 || text.slice(i + 1, end).includes("\n")) return null
    url = text.slice(i + 1, end)
    i = end + 1
  } else {
    let parenDepth = 0
    const start = i
    while (i < text.length) {
      const ch = text[i]
      if (ch === "\\" && i + 1 < text.length) {
        i += 2
        continue
      }
      if (ch === " " || ch === "\t" || ch === "\n") break
      if (ch === "(") parenDepth++
      else if (ch === ")") {
        if (parenDepth === 0) break
        parenDepth--
      }
      i++
    }
    url = text.slice(start, i).replace(/\\([()\\])/g, "$1")
  }

  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++

  let title = ""
  if (i < text.length && (text[i] === "\"" || text[i] === "'")) {
    const quote = text[i]
    i++
    const titleStart = i
    while (i < text.length && text[i] !== quote) {
      if (text[i] === "\\" && i + 1 < text.length) i++
      i++
    }
    if (i >= text.length) return null
    title = text.slice(titleStart, i).replace(/\\(["'\\])/g, "$1")
    i++
    while (i < text.length && (text[i] === " " || text[i] === "\t")) i++
  }

  if (text[i] !== ")") return null
  return { url, title, endIndex: i }
}

function findClosingDelimiter(text, from, delim, { intrawordCheck = false } = {}) {
  const len = delim.length
  const ch = delim[0]
  for (let i = from; i <= text.length - len; i++) {
    const cur = text[i]
    if (cur === "\\" && i + 1 < text.length) {
      i++
      continue
    }
    if (cur === "`") {
      let run = 1
      while (i + run < text.length && text[i + run] === "`") run++
      const close = findClosingBackticks(text, i + run, run)
      if (close !== -1) {
        i = close + run - 1
        continue
      }
      i += run - 1
      continue
    }
    if (text.startsWith(delim, i)) {
      let run = 1
      while (i + run < text.length && text[i + run] === ch) run++
      let matchPos = i
      if (run > len) {
        if (len === 1 && run % 2 === 0) {
          i += run - 1
          continue
        }
        if (len === 2 && run === 3) {
          matchPos = i + 1
        } else if (len === 1 && run % 2 === 1) {
          matchPos = i + run - 1
        } else if (len >= 2 && run > len) {
          i += run - 1
          continue
        }
      }
      const before = text[i - 1]
      const after = text[matchPos + len]
      if (before === " " || before === "\t" || before === "\n") {
        i += run - 1
        continue
      }
      if (intrawordCheck && after && WORD_CHAR.test(after)) {
        i += run - 1
        continue
      }
      return matchPos
    }
  }
  return -1
}

function trimTrailingUrlPunctuation(raw) {
  let url = raw
  while (url.length) {
    const last = url.at(-1)
    if (".,;:!?\"'".includes(last)) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ")" || last === "]" || last === "}") {
      const open = last === ")" ? "(" : last === "]" ? "[" : "{"
      let opens = 0, closes = 0
      for (const c of url) {
        if (c === open) opens++
        else if (c === last) closes++
      }
      if (closes > opens) {
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }
  return url
}

export function parseInline(text, depth = 0, { inLink = false } = {}) {
  if (!text) return []
  if (depth >= MAX_INLINE_DEPTH) return [{ type: "text", text }]

  const tokens = []
  const noCloser = new Set()
  const noBacktick = new Set()
  let noBracket = false
  let buf = ""

  function flush() {
    if (buf) {
      tokens.push({ type: "text", text: buf })
      buf = ""
    }
  }

  let i = 0
  while (i < text.length) {
    const ch = text[i]

    // Line break
    if (ch === "\n") {
      buf = buf.replace(/[ \t]+$/, "")
      flush()
      tokens.push({ type: "br" })
      i++
      continue
    }

    // Backslash escape or hard break
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1]
      if (next === "\n") {
        flush()
        tokens.push({ type: "br" })
        i += 2
        continue
      }
      if (ESCAPABLE.has(next)) {
        buf += next
        i += 2
        continue
      }
    }

    // Inline code span
    if (ch === "`") {
      let run = 1
      while (i + run < text.length && text[i + run] === "`") run++
      if (!noBacktick.has(run)) {
        const close = findClosingBackticks(text, i + run, run)
        if (close !== -1) {
          flush()
          let code = text.slice(i + run, close).replace(/\n/g, " ")
          if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) {
            code = code.slice(1, -1)
          }
          tokens.push({ type: "code", text: code })
          i = close + run
          continue
        }
        noBacktick.add(run)
      }
      buf += text.slice(i, i + run)
      i += run
      continue
    }

    // Image ![alt](url) -> rendered as a safe link (CSP forbids img-src)
    if (ch === "!" && text[i + 1] === "[" && !noBracket) {
      const closeBracket = findBalancedBrackets(text, i + 1)
      if (closeBracket === -1) {
        noBracket = true
      } else if (text[closeBracket + 1] === "(") {
        const dest = parseLinkDestination(text, closeBracket + 1)
        const href = dest ? safeUrl(dest.url, { allowMailto: false }) : null
        if (dest && href) {
          flush()
          const alt = text.slice(i + 2, closeBracket).trim()
          tokens.push({ type: "image", alt, url: href, title: dest.title })
          i = dest.endIndex + 1
          continue
        }
      }
    }

    // Link [label](url)
    if (ch === "[" && !inLink && !noBracket) {
      const closeBracket = findBalancedBrackets(text, i)
      if (closeBracket === -1) {
        noBracket = true
      } else if (text[closeBracket + 1] === "(") {
        const dest = parseLinkDestination(text, closeBracket + 1)
        const href = dest ? safeUrl(dest.url) : null
        if (dest && href) {
          flush()
          const label = text.slice(i + 1, closeBracket)
          tokens.push({
            type: "link",
            url: href,
            title: dest.title,
            children: parseInline(label, depth + 1, { inLink: true }),
          })
          i = dest.endIndex + 1
          continue
        }
      }
    }

    // Angle-bracket autolink <https://...> or <mailto:...>
    if (ch === "<" && !inLink) {
      const auto = /^<(https?:\/\/[^\s<>]+|mailto:[^\s<>]+)>/i.exec(text.slice(i))
      if (auto) {
        const href = safeUrl(auto[1])
        if (href) {
          flush()
          const label = auto[1].startsWith("mailto:") ? auto[1].slice(7) : auto[1]
          tokens.push({ type: "link", url: href, title: "", children: [{ type: "text", text: label }] })
          i += auto[0].length
          continue
        }
      }
    }

    // Bare URL autolink
    if ((ch === "h" || ch === "H") && !inLink) {
      const prev = text[i - 1]
      if (!prev || /[\s([{]/.test(prev)) {
        const bare = /^https?:\/\/[^\s<>]+/i.exec(text.slice(i))
        if (bare) {
          const cleaned = trimTrailingUrlPunctuation(bare[0])
          const href = safeUrl(cleaned, { allowMailto: false })
          if (href) {
            flush()
            tokens.push({ type: "link", url: href, title: "", children: [{ type: "text", text: cleaned }] })
            i += cleaned.length
            continue
          }
        }
      }
    }

    // Strikethrough ~~text~~
    if (ch === "~" && text[i + 1] === "~" && !noCloser.has("~~")) {
      const after = text[i + 2]
      if (after && after !== " " && after !== "\t" && after !== "\n" && after !== "~") {
        const close = findClosingDelimiter(text, i + 2, "~~")
        if (close !== -1) {
          flush()
          tokens.push({
            type: "del",
            children: parseInline(text.slice(i + 2, close), depth + 1, { inLink }),
          })
          i = close + 2
          continue
        }
        noCloser.add("~~")
      }
    }

    // Emphasis / Strong: ***, ___, **, __, *, _
    if (ch === "*" || ch === "_") {
      const intraword = ch === "_"
      const prev = text[i - 1]
      const canOpen = !intraword || !prev || !WORD_CHAR.test(prev)
      if (canOpen) {
        let matched = false
        for (const count of [3, 2, 1]) {
          const delim = ch.repeat(count)
          if (!text.startsWith(delim, i)) continue
          // Don't match shorter delimiter at start of a longer run
          if (text[i + count] === ch) continue
          const after = text[i + count]
          if (!after || after === " " || after === "\t" || after === "\n") continue
          if (noCloser.has(delim)) continue
          const close = findClosingDelimiter(text, i + count, delim, { intrawordCheck: intraword })
          if (close !== -1) {
            flush()
            const inner = parseInline(text.slice(i + count, close), depth + 1, { inLink })
            if (count === 3) {
              tokens.push({ type: "strong", children: [{ type: "em", children: inner }] })
            } else if (count === 2) {
              tokens.push({ type: "strong", children: inner })
            } else {
              tokens.push({ type: "em", children: inner })
            }
            i = close + count
            matched = true
            break
          }
          noCloser.add(delim)
        }
        if (matched) continue
      }
    }

    buf += ch
    i++
  }

  flush()
  return tokens
}

export function parseMarkdown(source) {
  const normalized = String(source ?? "").replace(/\r\n?/g, "\n")
  if (!normalized.trim()) return []
  return parseBlocks(normalized.split("\n"), 0)
}

function renderInlineNodes(tokens, doc) {
  const frag = doc.createDocumentFragment()
  for (const token of tokens) {
    switch (token.type) {
      case "text":
        frag.append(doc.createTextNode(token.text))
        break
      case "br":
        frag.append(doc.createElement("br"))
        break
      case "code": {
        const code = doc.createElement("code")
        code.textContent = token.text
        frag.append(code)
        break
      }
      case "strong": {
        const strong = doc.createElement("strong")
        strong.append(renderInlineNodes(token.children, doc))
        frag.append(strong)
        break
      }
      case "em": {
        const em = doc.createElement("em")
        em.append(renderInlineNodes(token.children, doc))
        frag.append(em)
        break
      }
      case "del": {
        const del = doc.createElement("del")
        del.append(renderInlineNodes(token.children, doc))
        frag.append(del)
        break
      }
      case "link": {
        const a = doc.createElement("a")
        a.href = token.url
        if (!token.url.startsWith("mailto:")) {
          a.target = "_blank"
          a.rel = "noopener noreferrer"
        }
        if (token.title) a.title = token.title
        a.append(renderInlineNodes(token.children, doc))
        frag.append(a)
        break
      }
      case "image": {
        const a = doc.createElement("a")
        a.className = "md-image-link"
        a.href = token.url
        a.target = "_blank"
        a.rel = "noopener noreferrer"
        if (token.title) a.title = token.title
        a.textContent = token.alt || "View image"
        frag.append(a)
        break
      }
    }
  }
  return frag
}

function renderBlockNodes(blocks, doc) {
  const frag = doc.createDocumentFragment()
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        // Ticket title is h2, so shift markdown headings to h3-h6 for semantic outline
        // while preserving visual levels via md-h1..md-h6 classes.
        const tag = "h" + Math.min(6, block.level + 2)
        const h = doc.createElement(tag)
        h.className = "md-h" + block.level
        h.append(renderInlineNodes(parseInline(block.text), doc))
        frag.append(h)
        break
      }
      case "paragraph": {
        const p = doc.createElement("p")
        p.append(renderInlineNodes(parseInline(block.text), doc))
        frag.append(p)
        break
      }
      case "hr": {
        frag.append(doc.createElement("hr"))
        break
      }
      case "code": {
        const pre = doc.createElement("pre")
        pre.className = "md-code-block"
        if (block.lang) {
          const badge = doc.createElement("span")
          badge.className = "md-code-lang"
          badge.textContent = block.lang
          pre.append(badge)
        }
        const code = doc.createElement("code")
        code.textContent = block.content
        pre.append(code)
        frag.append(pre)
        break
      }
      case "blockquote": {
        const quote = doc.createElement("blockquote")
        quote.append(renderBlockNodes(block.blocks, doc))
        frag.append(quote)
        break
      }
      case "list": {
        const list = doc.createElement(block.ordered ? "ol" : "ul")
        if (block.ordered && block.start !== 1) list.start = block.start
        const hasTasks = block.items.some(item => item.checked !== null)
        if (hasTasks) list.className = "md-task-list"
        for (const item of block.items) {
          const li = doc.createElement("li")
          if (item.checked !== null) {
            li.className = "md-task-item" + (item.checked ? " md-task-done" : "")
            const box = doc.createElement("input")
            box.type = "checkbox"
            box.disabled = true
            box.checked = item.checked
            box.setAttribute("aria-label", item.checked ? "Completed task" : "Incomplete task")
            const body = doc.createElement("span")
            body.className = "md-task-body"
            appendListItemContent(body, item.blocks, block.loose, doc)
            li.append(box, body)
          } else {
            appendListItemContent(li, item.blocks, block.loose, doc)
          }
          list.append(li)
        }
        frag.append(list)
        break
      }
      case "table": {
        const wrap = doc.createElement("div")
        wrap.className = "md-table-wrap"
        const table = doc.createElement("table")
        const thead = doc.createElement("thead")
        const headRow = doc.createElement("tr")
        block.headers.forEach((cell, idx) => {
          const th = doc.createElement("th")
          if (block.alignments[idx]) th.className = "md-align-" + block.alignments[idx]
          th.append(renderInlineNodes(parseInline(cell), doc))
          headRow.append(th)
        })
        thead.append(headRow)
        table.append(thead)
        if (block.rows.length) {
          const tbody = doc.createElement("tbody")
          for (const row of block.rows) {
            const tr = doc.createElement("tr")
            row.forEach((cell, idx) => {
              const td = doc.createElement("td")
              if (block.alignments[idx]) td.className = "md-align-" + block.alignments[idx]
              td.append(renderInlineNodes(parseInline(cell), doc))
              tr.append(td)
            })
            tbody.append(tr)
          }
          table.append(tbody)
        }
        wrap.append(table)
        frag.append(wrap)
        break
      }
    }
  }
  return frag
}

function appendListItemContent(container, blocks, loose, doc) {
  if (!blocks.length) return
  if (!loose && blocks[0].type === "paragraph") {
    container.append(renderInlineNodes(parseInline(blocks[0].text), doc))
    if (blocks.length > 1) container.append(renderBlockNodes(blocks.slice(1), doc))
    return
  }
  container.append(renderBlockNodes(blocks, doc))
}

export function renderMarkdown(source, doc = document) {
  return renderBlockNodes(parseMarkdown(source), doc)
}
