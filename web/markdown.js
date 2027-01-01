(function (root) {
  "use strict"
  const entity = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => entity[c])
  const safeUrl = (url) => {
    const raw = String(url || "").replace(/&amp;/g, "&").trim()
    return /^(?:https?:\/\/|mailto:)/i.test(raw) ? url.trim() : ""
  }
  const link = (href, label, cls = "") => {
    const url = safeUrl(href)
    const text = label || url
    if (!url) return `<span class="md-ref">${text}</span>`
    return `<a${cls ? ` class="${cls}"` : ""} href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`
  }
  function emphasis(text) {
    return text
      .replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>")
      .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
      .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
      .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>")
      .replace(/(^|[^A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g, "$1<em>$2</em>")
  }
  function inline(source) {
    const stash = []
    const keep = (html) => `\uE000${stash.push(html) - 1}\uE001`
    const restore = (text) => {
      let out = text
      for (let i = 0; i < 6 && /\uE000\d+\uE001/.test(out); i++)
        out = out.replace(/\uE000(\d+)\uE001/g, (_, n) => stash[Number(n)] ?? "")
      return out
    }
    let s = esc(String(source ?? "").replace(/[\uE000\uE001]/g, "\uFFFD"))
    s = s.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`))
    s = s.replace(/!?\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, label, url) =>
      keep(link(url, emphasis(label))),
    )
    s = s.replace(/&lt;((?:https?:\/\/|mailto:)[^\s<>]+)&gt;/g, (_, url) => keep(link(url)))
    s = s.replace(/(^|[\s(（])(https?:\/\/[^\s<>"'）)]+)/g, (_, before, url) => {
      const tail = url.match(/[.,;:!?，。；：！？\]]+$/)?.[0] || ""
      const clean = tail ? url.slice(0, -tail.length) : url
      return before + keep(link(clean)) + tail
    })
    s = emphasis(s)
    return restore(s)
  }
  const isEmptyLine = (line) => !line.trim()
  const isHr = (line) => /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)
  const isFence = (line) => /^\s{0,3}(`{3,}|~{3,})/.test(line)
  const isHeading = (line) => /^\s{0,3}#{1,6}\s+/.test(line)
  const isQuote = (line) => /^\s{0,3}>\s?/.test(line)
  const isListItem = (line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line)
  const splitRow = (line) => {
    let s = line.trim()
    if (s.startsWith("|")) s = s.slice(1)
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1)
    return s.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim())
  }
  const isTableDivider = (line) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
  const isTableStart = (lines, i) => i + 1 < lines.length && lines[i].includes("|") && isTableDivider(lines[i + 1]) && splitRow(lines[i]).length >= 2
  const blockStart = (lines, i) =>
    isFence(lines[i]) ||
    isHr(lines[i]) ||
    isHeading(lines[i]) ||
    isQuote(lines[i]) ||
    isListItem(lines[i]) ||
    isTableStart(lines, i)
  function table(lines, start) {
    const header = splitRow(lines[start])
    const marks = splitRow(lines[start + 1])
    const align = (i) => {
      const m = marks[i] || ""
      return m.startsWith(":") && m.endsWith(":") ? "center" : m.endsWith(":") ? "right" : m.startsWith(":") ? "left" : ""
    }
    const cell = (tag, value, i) => {
      const a = align(i)
      return `<${tag}${a ? ` style="text-align:${a}"` : ""}>${inline(value || "")}</${tag}>`
    }
    let i = start + 2
    const rows = []
    while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !isFence(lines[i]) && !isQuote(lines[i])) {
      rows.push(splitRow(lines[i]))
      i++
    }
    const head = `<tr>${header.map((v, j) => cell("th", v, j)).join("")}</tr>`
    const body = rows
      .map((row) => `<tr>${header.map((_, j) => cell("td", row[j] || "", j)).join("")}</tr>`)
      .join("")
    return {
      html: `<div class="md-table-wrap"><table><thead>${head}</thead>${body ? `<tbody>${body}</tbody>` : ""}</table></div>`,
      next: i,
    }
  }
  function list(lines, start) {
    let i = start
    let html = ""
    const stack = []
    const closeTop = () => {
      const top = stack.pop()
      html += (top.open ? "</li>" : "") + `</${top.tag}>`
    }
    while (i < lines.length) {
      const line = lines[i]
      const match = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
      if (match) {
        const indent = match[1].replace(/\t/g, "    ").length
        const tag = /\d/.test(match[2]) ? "ol" : "ul"
        while (stack.length && indent < stack.at(-1).indent) closeTop()
        if (!stack.length || indent > stack.at(-1).indent) {
          html += `<${tag}>`
          stack.push({ indent, tag, open: false })
        } else if (stack.at(-1).tag !== tag) {
          closeTop()
          html += `<${tag}>`
          stack.push({ indent, tag, open: false })
        }
        const top = stack.at(-1)
        if (top.open) html += "</li>"
        let content = match[3]
        let check = ""
        const task = content.match(/^\[([ xX])\]\s+(.*)$/)
        if (task) {
          const done = task[1].toLowerCase() === "x"
          check = `<span class="md-task${done ? " done" : ""}" aria-hidden="true">${done ? "☑" : "☐"}</span> `
          content = task[2]
        }
        html += `<li${task ? ' class="md-task-item"' : ""}>${check}${inline(content)}`
        top.open = true
        i++
        continue
      }
      if (isEmptyLine(line)) {
        let j = i + 1
        while (j < lines.length && isEmptyLine(lines[j])) j++
        if (stack.length && j < lines.length && isListItem(lines[j])) {
          i = j
          continue
        }
        break
      }
      if (stack.length && /^\s+/.test(line) && !isFence(line) && !isQuote(line)) {
        html += `<br>${inline(line.trim())}`
        i++
        continue
      }
      break
    }
    while (stack.length) closeTop()
    return { html, next: i }
  }
  function render(source) {
    const lines = String(source ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/[\uE000\uE001]/g, "")
      .split("\n")
    const out = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      if (isEmptyLine(line)) {
        i++
        continue
      }
      const fence = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)\s*$/)
      if (fence) {
        const marker = fence[1]
        const close = new RegExp("^\\s{0,3}" + (marker[0] === "`" ? "`" : "~") + "{" + marker.length + ",}\\s*$")
        const lang = fence[2] || ""
        const code = []
        i++
        while (i < lines.length && !close.test(lines[i])) {
          code.push(lines[i])
          i++
        }
        if (i < lines.length) i++
        out.push(`<div class="md-code">${lang ? `<div class="md-code-lang">${esc(lang)}</div>` : ""}<pre class="md-pre"><code>${esc(code.join("\n"))}</code></pre></div>`)
        continue
      }
      if (isHr(line)) {
        out.push("<hr>")
        i++
        continue
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/)
      if (heading) {
        const n = heading[1].length
        out.push(`<h${n}>${inline(heading[2])}</h${n}>`)
        i++
        continue
      }
      if (isQuote(line)) {
        const body = []
        while (i < lines.length && isQuote(lines[i])) {
          body.push(lines[i].replace(/^\s{0,3}>\s?/, ""))
          i++
        }
        out.push(`<blockquote>${render(body.join("\n"))}</blockquote>`)
        continue
      }
      if (isTableStart(lines, i)) {
        const result = table(lines, i)
        out.push(result.html)
        i = result.next
        continue
      }
      if (isListItem(line)) {
        const result = list(lines, i)
        out.push(result.html)
        i = result.next
        continue
      }
      const paragraph = [line]
      i++
      while (i < lines.length && !isEmptyLine(lines[i]) && !blockStart(lines, i)) {
        paragraph.push(lines[i])
        i++
      }
      out.push(`<p>${paragraph.map((part) => inline(part)).join("<br>")}</p>`)
    }
    return out.join("\n")
  }
  const api = { render }
  if (root) root.RoomsMarkdown = api
  if (typeof module !== "undefined" && module.exports) module.exports = api
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this)
