import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const source = readFileSync(new URL("../web/markdown.js", import.meta.url), "utf8")
const sandbox: any = { window: {} }
runInNewContext(source, sandbox)
const render: (text: string) => string = sandbox.window.RoomsMarkdown.render

test("Markdown 渲染标题、段落、强调、行内代码与换行", () => {
  const html = render("# 结果 **通过**\n\n第一行\n第二行 `a < b` 与 *强调* ~~删除~~")
  assert.match(html, /<h1>结果 <strong>通过<\/strong><\/h1>/)
  assert.match(html, /第一行<br>第二行/)
  assert.match(html, /<code>a &lt; b<\/code>/)
  assert.match(html, /<em>强调<\/em>/)
  assert.match(html, /<del>删除<\/del>/)
})

test("Markdown 渲染列表、任务项、引用、代码块与表格", () => {
  const html = render(
    [
      "- 项目一",
      "  - 子项目",
      "- [x] 完成",
      "- [ ] 待办",
      "",
      "1. 第一步",
      "2. 第二步",
      "",
      "> 引用 **重点**",
      "",
      "```js",
      'const x = "<tag>"',
      "```",
      "",
      "| 项 | 结果 |",
      "| --- | ---: |",
      "| A | 通过 |",
    ].join("\n"),
  )
  assert.match(html, /<ul><li>项目一<ul><li>子项目<\/li><\/ul><\/li>/)
  assert.match(html, /md-task done/)
  assert.match(html, /<ol><li>第一步<\/li><li>第二步<\/li><\/ol>/)
  assert.match(html, /<blockquote><p>引用 <strong>重点<\/strong><\/p><\/blockquote>/)
  assert.match(html, /<pre class="md-pre"><code>const x = &quot;&lt;tag&gt;&quot;<\/code><\/pre>/)
  assert.match(html, /<table>.*<th style="text-align:right">结果<\/th>.*<td style="text-align:right">通过<\/td>/s)
})

test("Markdown 渲染转义原始 HTML 并过滤危险链接", () => {
  const html = render(
    'x <img src=x onerror=alert(1)> [坏](javascript:alert(1)) [好](https://example.com/?a=1&b=2) <mailto:a@b.com> https://example.com/x.',
  )
  assert.ok(!html.includes("<img"))
  assert.ok(!html.includes('href="javascript'))
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /<span class="md-ref">坏<\/span>/)
  assert.match(html, /href="https:\/\/example\.com\/\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"/)
  assert.match(html, /href="mailto:a@b.com"/)
  assert.match(html, /href="https:\/\/example\.com\/x"/)
  assert.ok(!html.includes("javascript:"))
})
