window.roomsEnglish = []
const uiLanguage = (() => {
  const root = document.documentElement
  let preference = root.dataset.language || "system"
  const choose = () => preference === "system" ? (/^zh(?:-|$)/i.test(root.dataset.system || navigator.language) ? "zh-CN" : "en") : preference
  let locale = choose()
  root.lang = locale
  const exact = new Map()
  const patterns = []
  const saved = new WeakMap()
  const attrs = ["title", "placeholder", "aria-label", "label"]
  const skip = "textarea,pre,code,script,style,[translate=no],.file-chip b,article:not(.system) .text,.st-result .text,.org-ghost,[data-do=jumpMsg] p"
  function compile() {
    for (const group of roomsEnglish) {
      for (const [zh, en] of group) {
        if (!zh.includes("{0}")) {
          exact.set(zh, en)
          continue
        }
        const parts = zh.split(/(\{\d+\})/g)
        const re = parts.map((v, i) => i % 2 ? "([\\s\\S]*?)" : v.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("")
        patterns.push([new RegExp("^" + re + "$"), en, zh.replace(/\{\d+\}/g, "").length])
      }
    }
    patterns.sort((a, b) => b[2] - a[2])
  }
  function translate(value) {
    if (locale !== "en" || !/[\u3400-\u9fff]/.test(value)) return value
    const text = value.trim()
    let out = exact.get(text)
    if (!out && text.includes(" → ")) out = text.split(" → ").map(translate).join(" → ")
    if (!out && text.includes("\n")) out = text.split("\n").map(translate).join("\n")
    if (!out && text.length <= 512) {
      for (const [regex, english] of patterns) {
        const match = regex.exec(text)
        if (match && !match.slice(1).some((part) => part.includes(" · "))) {
          out = english.replace(/\{(\d+)\}/g, (_, n) => {
            const part = match[+n + 1] ?? ""
            return translate(part).replaceAll("、", ", ").replace(/；/g, "; ")
          })
          break
        }
      }
    }
    if (!out && text.includes("；")) {
      const parts = text.split("；").map(translate)
      if (parts.some((part, i) => part !== text.split("；")[i])) out = parts.join("; ")
    }
    if (!out && text.includes(" · ")) out = text.split(" · ").map(translate).join(" · ")
    return out ? value.replace(text, () => out) : value
  }
  function apply(node, attr) {
    const v = attr ? node.getAttribute(attr) : node.data
    if (!v) return
    const record = saved.get(node)
    const old = record?.get(attr)
    if (locale === "en" && v === old?.shown) return
    const original = v === old?.shown ? old.original : v
    const shown = translate(original)
    if (shown === v) return
    if (shown === original) record?.delete(attr)
    else {
      if (!record) saved.set(node, new Map())
      saved.get(node).set(attr, { original, shown })
    }
    if (attr) node.setAttribute(attr, shown)
    else node.data = shown
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.parentElement?.closest(skip)) apply(node)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches("script,style,svg,[translate=no]")) return
    for (const attr of attrs) if (node.hasAttribute(attr)) apply(node, attr)
    if (!node.matches("textarea,pre,code")) for (const child of node.childNodes) visit(child)
  }
  function update() {
    locale = choose()
    root.lang = locale
    visit(root)
    const select = document.getElementById("ui-language")
    if (select) select.value = preference
    window.dispatchEvent(new Event("rooms-language"))
  }
  function init() {
    compile()
    update()
    new MutationObserver((mutations) => {
      if (locale !== "en") return
      for (const m of mutations) {
        if (m.type === "attributes") apply(m.target, m.attributeName)
        else if (m.type === "characterData") visit(m.target)
        else for (const node of m.addedNodes) if (node.isConnected) visit(node)
      }
    }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: attrs })
    window.addEventListener("languagechange", () => { if (preference === "system") update() })
    document.addEventListener("change", async (event) => {
      const select = event.target
      if (select.id !== "ui-language") return
      select.disabled = true
      try {
        const result = await api("setLanguage", { language: select.value })
        preference = result.language
        update()
      } catch (err) {
        select.value = preference
        toast(err.message)
      } finally {
        select.disabled = false
      }
    })
  }
  return { init, translate, get locale() { return locale }, get preference() { return preference } }
})()
