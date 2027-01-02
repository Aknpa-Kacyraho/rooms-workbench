const $ = (s) => document.querySelector(s)
const icons = {
  clip: "M20 12 11 21a6 6 0 0 1-8.5-8.5L13 2a4 4 0 0 1 5.7 5.7L8.5 18a2 2 0 0 1-2.9-2.8L15 6",
  search: "M17 17l5 5M11 3a8 8 0 1 0 .01 0",
  plus: "M12 5v14M5 12h14",
  inbox: "M3 14 6 5h12l3 9v5H3zM3 14h5l2 3h4l2-3h5",
  box: "M3 5h18v4H3zM5 9v11h14V9M10 13h4",
  sliders: "M3 7h8m4 0h6M3 17h3m4 0h11M11 5v4h4V5zM6 15v4h4v-4z",
  hash: "M10 4 6 20M18 4l-4 16M4 9h17M3 15h17",
  down: "M6 9l6 6 6-6",
  up: "M12 19V5M5 12l7-7 7 7",
  pen: "M5 14 16 3l5 5-11 11-6 1zM13 6l5 5",
  panel: "M3 5h18v14H3zM14 5v14",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "M6 6l12 12M6 18 18 6",
  more: "M5 12h.2M12 12h.2M19 12h.2",
  play: "M7 4v16l13-8z",
  pause: "M8 5v14M16 5v14",
  stop: "M6 6h12v12H6z",
  users: "M3 20v-2a6 5 0 0 1 12 0v2M9 4a3.5 3.5 0 1 0 .01 0M16 5q6 3 0 6m1 3q4 1 4 6",
  folder: "M3 6h7l2 2h9v11H3z",
  check: "M4 12l5 5L20 6",
  file: "M6 3h8l5 5v13H6zM14 3v6h5M9 13h6M9 17h5",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  copy: "M9 9h11v12H9zM5 16H4V3h11v2",
  cut: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.5 8.5 20 20M8.5 15.5 20 4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  spark: "M12 2q0 10 10 10-10 0-10 10 0-10-10-10 10 0 10-10z",
  crown: "m3 6 5 5 4-7 4 7 5-5-3 11H6zm4 14h10",
}
const icon = (k, n = 18) =>
  `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${k === "more" ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[k]}"/></svg>`
document.querySelectorAll("[data-i]").forEach((e) => (e.innerHTML = icon(e.dataset.i)))
const esc = (v) =>
  String(v ?? "").replace(
    /[<>&"']/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c],
  )
const renderMarkdown = (v) =>
  window.RoomsMarkdown ? window.RoomsMarkdown.render(v) : esc(v).replace(/\n/g, "<br>")
const expandedMessages = new Set()
const LONG_MESSAGE = 800
const FOLD_PREVIEW = 1400
const moreMessagesLabel = (chars) =>
  uiLanguage.translate("展开全文（共 {0} 字）").replace("{0}", Number(chars).toLocaleString(uiLanguage.locale))
const btn = (op, label, id = "", cls = "", title = "") =>
  `<button type="button" class="${cls}" data-do="${op}" data-id="${esc(id)}" title="${esc(title)}">${label}</button>`
const runtimeMarks = {
  opencode:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.4 2.8h11.2a3.6 3.6 0 0 1 3.6 3.6v11.2a3.6 3.6 0 0 1-3.6 3.6H6.4a3.6 3.6 0 0 1-3.6-3.6V6.4a3.6 3.6 0 0 1 3.6-3.6Z"/><rect x="7.2" y="7.2" width="9.6" height="9.6" rx="2" fill="var(--av-bg)"/><rect x="10.7" y="10.7" width="5.4" height="5.4" rx="1.4" fill="currentColor"/></svg>',
  codex:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 3.4h10a4.6 4.6 0 0 1 4.6 4.6v5.8a4.6 4.6 0 0 1-4.6 4.6h-4.8l-4.1 3.1a1.1 1.1 0 0 1-1.7-.9v-2.4A4.6 4.6 0 0 1 2.4 13.8V8A4.6 4.6 0 0 1 7 3.4Z"/><path d="m7.5 9 3 2.6-3 2.6" fill="none" stroke="var(--av-bg)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><rect x="12" y="13.2" width="5.2" height="2.2" rx="1.1" fill="var(--av-bg)"/></svg>',
  "deepseek-harness":
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 9q6-6 13 1 1-6 7-6-3 3-1 5l-3 2q-1 10-10 7-5-2-6-9z"/><path d="M6 10q4 6 9 4" fill="none" stroke="var(--av-bg)" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="10" r="1.15" fill="var(--av-bg)"/></svg>',
  "claude-code":
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.8" y="2.8" width="18.4" height="18.4" rx="4.8" fill="currentColor"/><g fill="none" stroke="var(--av-bg)" stroke-width="2.1" stroke-linecap="round"><path d="M12 6.4v11.2M6.4 12h11.2M8.1 8.1l7.8 7.8M15.9 8.1l-7.8 7.8"/></g></svg>',
  "gemini-cli":
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.4c.7 5.4 4 8.7 9.4 9.4v.4c-5.5.7-8.7 4-9.4 9.4h-.4c-.7-5.4-4-8.7-9.4-9.4v-.4c5.4-.7 8.7-4 9.4-9.4z"/><path fill="currentColor" d="M18.6 15.8c.2 1.8 1.3 2.9 3.1 3.1v.2c-1.8.2-2.9 1.3-3.1 3.1h-.2c-.2-1.8-1.3-2.9-3.1-3.1v-.2c1.8-.2 2.9-1.3 3.1-3.1z"/></svg>',
  "qwen-code":
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5.2" fill="currentColor"/><circle cx="11.6" cy="11.4" r="4.5" fill="none" stroke="var(--av-bg)" stroke-width="2.2"/><path d="M14.5 14.3l3.2 3.2" fill="none" stroke="var(--av-bg)" stroke-width="2.2" stroke-linecap="round"/></svg>',
  "copilot-cli":
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4.2 10.4c0-4.6 3.6-7.6 7.8-7.6s7.8 3 7.8 7.6c0 6.2-2 9.2-4.4 9.2-1.4 0-2-1.2-2.3-2.6-.2-1-.6-1.6-1.1-1.6s-.9.6-1.1 1.6c-.3 1.4-.9 2.6-2.3 2.6-2.4 0-4.4-3-4.4-9.2Z"/><circle cx="8.8" cy="10.2" r="2.2" fill="var(--av-bg)"/><circle cx="15.2" cy="10.2" r="2.2" fill="var(--av-bg)"/></svg>',
  "cursor-cli":
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.3l8.2 4.6v9.8L12 21.7l-8.2-5V6.9z"/><path d="M4.2 7.1 12 11.7l7.8-4.6M12 11.7v9.6" fill="none" stroke="var(--av-bg)" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  goose:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17.4 3.4a3.4 3.4 0 0 1 3.2 2.9l.5.2a.8.8 0 0 1 0 1.5l-1.7.5a3.4 3.4 0 0 1-3.3 2.5h-.8v2.6c1.9.9 3.1 2.8 3.1 5 0 2.1-1.6 3.6-3.7 3.6H6.4C4.5 22.2 3 20.7 3 18.7c0-2.7 1.9-4.8 4.6-5.2v-1.8a1 1 0 0 1 1-1h2.2V8.5c0-2.8 2.2-5.1 5-5.1h1.6Z"/><circle cx="17.5" cy="6" r="1.05" fill="var(--av-bg)"/></svg>',
  _custom:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.6 2.8v4M15.4 2.8v4" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/><path d="M6.2 6.8h11.6v3.6a5.8 5.8 0 0 1-11.6 0z" fill="currentColor"/><path d="M12 16v5.2" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg>',
  _api:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5" fill="currentColor"/><path d="M8 16.4a2.7 2.7 0 0 1-.3-5.38 3.68 3.68 0 0 1 7.16.74 2.42 2.42 0 0 1 .54 4.64z" fill="var(--av-bg)"/></svg>',
}
const isApiRuntime = (r) => typeof r === "string" && r.startsWith("api-")
const av = (r) => {
  const mark =
    (Object.hasOwn(runtimeMarks, r) ? runtimeMarks[r] : undefined) ||
    (isApiRuntime(r)
      ? runtimeMarks._api
      : typeof data !== "undefined" && data?.tools?.some((t) => t.runtime === r)
        ? runtimeMarks._custom
        : "我")
  return `<b class="avatar ${esc(r)}${isApiRuntime(r) ? " api" : ""}">${mark}</b>`
}
const key = location.hash.slice(1) || sessionStorage.roomsKey
if (location.hash) {
  sessionStorage.roomsKey = key
  history.replaceState(null, "", "/")
}
let data,
  d,
  room = localStorage.lastRoom || "",
  tab = "成员",
  timer,
  loading = false,
  busy = false,
  busyAt = 0,
  opSeq = 0,
  activeOp = 0,
  pointerHeld = false,
  pointerHoldId = null,
  pointerActiveAt = 0,
  pointerButtons = 0,
  refreshPending = false,
  pointerReleaseTimer = 0,
  feedIntentSeq = 0,
  stick = true,
  feedDetached = false,
  unread = false,
  hostReadySent = false,
  dialogRevision = 0,
  lastStateText = "",
  lastActionError = ""
const member = (id) => d.members.find((m) => m.id === id)
const active = () => d.members.filter((m) => !m.leftAt)
const name = (id) => esc(member(id)?.name || "已离开成员")
const tool = (r) =>
  data.tools.find((t) => t.runtime === r) || {
    runtime: r,
    name: r,
    path: "",
    restricted: false,
    mcp: [],
    models: [],
    efforts: [],
    catalog: [],
    hint: "",
    freeModel: true,
  }
const state = {
  assigned: "已指派",
  paused: "已暂停",
  running: "进行中",
  review: "待审核",
  done: "已完成",
  blocked: "阻塞",
  waiting_decision: "等待决定",
  cancelled: "已取消",
  failed: "失败",
  planning: "规划中",
  executing: "执行中",
  verifying: "验证中",
  reviewing: "审核中",
  awaiting_acceptance: "待验收",
  accepted: "已验收",
  approved: "已处理",
  rejected: "已拒绝",
  delivered: "已回复",
  admitted: "等待回复",
  queued: "排队中",
  unknown: "未知",
  pending: "待决定",
}
const drafts = new Map()
const attachments = new Map()
const uploading = new Map()
const uploadProgress = new Map()
let attached = []
const fileNodes = new Map()
let filesSignature = ""
const dragResetHandlers = new Set()
const resetAllDragStates = () => {
  for (const entry of [...dragResetHandlers]) {
    if (!entry.element.isConnected) {
      dragResetHandlers.delete(entry)
      continue
    }
    entry.reset()
  }
}
for (const eventName of ["drop", "dragend", "blur"]) window.addEventListener(eventName, resetAllDragStates)
const DRAFTS_KEY = "rooms.drafts.v1"
let draftSaveTimer = 0,
  draftNoticeShown = false
function readSavedDrafts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DRAFTS_KEY) || "{}")
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue
      const text = typeof value.text === "string" ? value.text : ""
      const target = typeof value.target === "string" ? value.target : ""
      drafts.set(id, [text, target])
      const files = Array.isArray(value.files)
        ? value.files
            .filter((f) => f && typeof f.path === "string" && typeof f.name === "string")
            .map((f) => ({ name: f.name, path: f.path, size: Number(f.size) || 0 }))
        : []
      if (files.length) attachments.set(id, files)
    }
  } catch {}
}
function persistDrafts() {
  try {
    if (d && room) drafts.set(room, [$("#input")?.value || "", $("#target")?.value || ""])
    const ids = new Set([...drafts.keys(), ...attachments.keys()])
    const out = {}
    for (const id of ids) {
      const [text = "", target = ""] = drafts.get(id) || []
      const files = (attachments.get(id) || []).map((f) => ({ name: f.name, path: f.path, size: f.size || 0 }))
      if (text || files.length) out[id] = { text, target, files, at: Date.now() }
    }
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(out))
  } catch {}
}
function saveDraftLater() {
  if (draftSaveTimer) return
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = 0
    persistDrafts()
  }, 250)
}
window.addEventListener("beforeunload", (e) => {
  persistDrafts()
  const unsent =
    $("#input").value.trim() ||
    uploading.size ||
    [...attachments.values()].some((files) => files.length) ||
    [...drafts].some(([id, [text]]) => id !== room && text.trim()) ||
    (!$("#modal[open] #studio") &&
      [...document.querySelectorAll("#modal[open] textarea")].some(
        (box) => box.value.trim() && box.value !== box.defaultValue,
      ))
  if (!busy && !data?.activeJobs && !unsent && !$("#modal[open] #studio[data-dirty=true]")) return
  e.preventDefault()
  e.returnValue = true
})
let dayFormat = new Intl.DateTimeFormat(uiLanguage.locale)
let timeFormat = new Intl.DateTimeFormat(uiLanguage.locale, { hour: "2-digit", minute: "2-digit" })
const time = (t) => timeFormat.format(new Date(t))
function toast(t) {
  const msg = $("#toast")
  ;($("#modal").open ? $("#modal") : document.body).append(msg)
  clearTimeout(timer)
  $("#toast").hidden = false
  $("#toast").textContent = t
  timer = setTimeout(() => ($("#toast").hidden = true), 3800)
}
function put(id, v) {
  const e = $(id)
  if (e._html !== v) {
    const top = e.scrollTop
    e.innerHTML = v
    e._html = v
    if (top) e.scrollTop = top
    return true
  }
}
async function api(op, fields = {}) {
  const timeoutMs =
    op === "state"
      ? 15000
      : op === "apiFetchModels"
        ? 65000
        : op === "generateWorkflow"
          ? 300000
          : op === "updateApply"
            ? 1800000
            : op === "backupData" || op === "cleanupCache"
              ? 600000
              : op === "checkProject"
                ? 30 * 60 * 1000
                : op === "startFlow" || op === "confirmFlow"
                  ? 600000
                  : 120000
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Rooms": key },
      body: JSON.stringify({ op, room, ...fields }),
      signal: ctrl.signal,
    })
    if (!res.ok) {
      const fail = await res.json().catch(() => ({}))
      throw Error(fail.error || "操作失败（HTTP " + res.status + "），请重试")
    }
    let result
    try {
      result = await res.json()
    } catch (e) {
      if (e?.name === "AbortError" || ctrl.signal.aborted) throw e
      throw Error("工作台返回了无法解析的响应，请稍后重试")
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) throw Error("工作台返回了无效响应，请稍后重试")
    if (op === "state" && !isSnapshot(result)) throw Error("工作台状态响应无效，请稍后重试")
    if (op === "apiFetchModels" && !Array.isArray(result.models)) throw Error("获取模型响应无效，请稍后重试")
    if (op === "generateWorkflow" && (!Array.isArray(result.steps) || !result.steps.length))
      throw Error("生成工作流程响应无效，请重试")
    if (("rooms" in result || "tools" in result || "detail" in result) && !isSnapshot(result))
      throw Error("工作台返回了无效的状态响应，请稍后重试")
    return result
  } catch (e) {
    if (e?.name === "AbortError")
      throw Error("等待响应超时，操作可能仍在执行；请先等待片刻并刷新确认状态，再决定是否重试")
    if (e instanceof TypeError) throw Error("无法连接本地工作台，请重新启动 Rooms")
    throw e
  } finally {
    clearTimeout(timer)
  }
}
function isSnapshot(x) {
  return !!(
    x &&
    typeof x === "object" &&
    !Array.isArray(x) &&
    Array.isArray(x.rooms) &&
    Array.isArray(x.tools) &&
    x.detail &&
    typeof x.detail === "object" &&
    x.detail.room &&
    typeof x.detail.room.id === "string" &&
    Array.isArray(x.detail.members)
  )
}
function notifyHostReady() {
  if (hostReadySent) return
  hostReadySent = true
  try {
    window.chrome?.webview?.postMessage("rooms-ready")
  } catch {}
}
function beginOp() {
  if (activeOp) {
    toast("上一个操作仍在处理，请稍候…")
    return 0
  }
  const token = ++opSeq
  activeOp = token
  busy = true
  busyAt = Date.now()
  return token
}
function endOp(token) {
  if (activeOp !== token) return
  activeOp = 0
  busy = false
  busyAt = 0
}
function guardUi() {
  const veil = $("#veil")
  if (!veil) return
  const sideNarrow = window.matchMedia("(max-width: 1060px)").matches
  const navNarrow = window.matchMedia("(max-width: 780px)").matches
  if (!sideNarrow) document.body.classList.remove("sideOpen")
  if (!navNarrow) document.body.classList.remove("navOpen")
  const drawer =
    (sideNarrow && document.body.classList.contains("sideOpen")) ||
    (navNarrow && document.body.classList.contains("navOpen"))
  if (!drawer) veil.hidden = true
  else if (veil.hidden) veil.hidden = false
}

async function refresh() {
  if (busy || loading) return
  if (pointerHeld && Date.now() - pointerActiveAt > 120000) releasePointerHold()
  if (pointerHeld) {
    refreshPending = true
    return
  }
  loading = true
  const before = data
  try {
    guardUi()
    const next = await api("state")
    if (pointerHeld) {
      refreshPending = true
      return
    }
    if (!busy && data === before) {
      const text = JSON.stringify(next)
      if (text === lastStateText) {
        data = next
        d = next.detail
        if (inspectorMemberId) {
          inspectorLastSync = Date.now()
          renderInspector()
        }
      } else render(next)
    }
    notifyHostReady()
    document.body.classList.remove("offline")
  } catch (e) {
    if (!data) put("#feed", `<div class="empty">${esc(e.message)}<br>请重新启动 Rooms。</div>`)
    document.body.classList.add("offline")
  } finally {
    loading = false
  }
}
document.addEventListener(
  "pointerdown",
  (e) => {
    if (e.isPrimary && e.button === 0) {
      pointerHeld = true
      pointerHoldId = e.pointerId
      pointerActiveAt = Date.now()
      pointerButtons = e.buttons || 1
    }
  },
  true,
)
function reattachFeedIfBottom() {
  if (!feedDetached) return
  const feed = $("#feed")
  if (feed && feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 2) {
    feedDetached = false
    stick = true
  }
}
function releasePointerHold(event) {
  if (!pointerHeld) return
  if (event) {
    if (event.type !== "blur" && event.pointerId !== pointerHoldId) return
    if (event.type === "pointerup" && event.pointerType === "mouse" && (event.buttons & 1) !== 0) return
  }
  pointerHeld = false
  pointerHoldId = null
  pointerActiveAt = 0
  pointerButtons = 0
  reattachFeedIfBottom()
  if (!refreshPending) return
  clearTimeout(pointerReleaseTimer)
  pointerReleaseTimer = setTimeout(() => {
    if (pointerHeld) return
    refreshPending = false
    void refresh()
  }, 0)
}
document.addEventListener("pointerup", releasePointerHold, true)
document.addEventListener("pointercancel", releasePointerHold, true)
window.addEventListener(
  "pointermove",
  (e) => {
    if (!pointerHeld || e.pointerId !== pointerHoldId) return
    pointerActiveAt = Date.now()
    pointerButtons = e.buttons
    if (e.pointerType === "mouse" && e.buttons === 0) releasePointerHold()
  },
  { capture: true, passive: true },
)
window.addEventListener("blur", releasePointerHold)
async function act(op, p = {}) {
  const token = beginOp()
  if (!token) return false
  const originDialog = dialogRevision
  lastActionError = ""
  try {
    const next = await api(op, p)
    if (activeOp !== token) return false
    if (dialogRevision === originDialog) $("#modal").close()
    render(next)
    return true
  } catch (e) {
    if (activeOp === token) {
      lastActionError = e.message || "操作失败，请重试"
      toast(e.message)
    }
    return false
  } finally {
    endOp(token)
  }
}
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
const tabs = ["成员", "任务", "决策", "产物"]
function enter(element, x, y, delay = 0) {
  if (reducedMotion.matches) return
  element.getAnimations().find((a) => a.id === "enter")?.cancel()
  element.animate(
    [{ opacity: 0.35, translate: x + "px " + y + "px" }, { opacity: 1, translate: "0 0" }],
    { id: "enter", duration: 225, delay, fill: "backwards", easing: "cubic-bezier(.2,.8,.2,1)" },
  )
}
function render(next) {
  lastStateText = JSON.stringify(next)
  const previous = d
  const firstLoad = !previous
  const oldTab = $("#tabs .current")?.dataset.id
  const changed = room !== next.detail.room.id
  const known = new Set(next.rooms.map((r) => r.id))
  for (const id of drafts.keys()) if (!known.has(id)) drafts.delete(id)
  for (const id of attachments.keys()) if (!known.has(id)) attachments.delete(id)
  if (changed) {
    if (d && known.has(room)) drafts.set(room, [$("#input").value, $("#target").value])
    expandedMessages.clear()
    tab = "成员"
    unread = false
    stick = true
    feedDetached = false
    feedIntentSeq++
  }
  if (changed || firstLoad) {
    attached = attachments.get(next.detail.room.id) ?? []
    attachments.set(next.detail.room.id, attached)
  }
  data = next
  d = data.detail
  room = d.room.id
  if (changed || firstLoad) renderFiles()
  localStorage.lastRoom = room
  const r = d.room,
    arch = r.archivedAt,
    managed = r.mode === "managed",
    paused = d.run?.state === "paused",
    limit = d.run && d.run.usedWakes >= d.run.maxAutoWakes
  const wakeSetting = Number(d?.controls?.settings?.wakeBudget ?? 0)
  const wakeAdd = Number.isInteger(wakeSetting) && wakeSetting >= 30 ? Math.min(1000, wakeSetting) : 100
  document.body.classList.toggle(
    "st-first",
    !arch && !d.flow && r.name === "协作大厅" && !d.messages.length && !active().length,
  )
  const list = data.rooms.filter((r) => !r.archivedAt)
  put(
    "#rooms",
    list
      .map((r) =>
        btn(
          "switch",
          icon("hash") +
            `<span${r.name === "协作大厅" ? "" : ' translate="no"'}>${esc(r.name)}</span>` +
            (r.pending ? `<em>${r.pending}</em>` : r.active ? '<i class="dot"></i>' : ""),
          r.id,
          "room-item" + (r.id === room ? " selected" : ""),
          r.name,
        ),
      )
      .join(""),
  )
  put("#count", String(list.length))
  put("#pending", String(data.rooms.reduce((n, r) => n + r.pending, 0) || ""))
  put("#connected", data.tools.filter((t) => t.path).length + "/" + data.tools.length)
  if (!key) {
    const foot = $("nav .foot")
    foot.dataset.idle ??= foot.innerHTML.replace("Local workspace", "本地工作台")
    put(
      "nav .foot",
      data.activeJobs ? '<span class="dot live"></span>' + data.activeJobs + " 项任务运行中" : foot.dataset.idle,
    )
  }
  put(
    "#head",
    `<div><strong${r.name === "协作大厅" ? "" : ' translate="no"'}>${esc(r.name)}</strong><span class="badge">${arch ? "已归档" : d.flow ? "自定义流程" : d.lean ? "精简协作" : managed ? "管理模式" : "自由模式"}</span>${d.run?.persistent ? '<span class="badge">持续模式</span>' : ""}</div><button data-do="project" title="${esc(d.directory)}">${icon("folder", 14)}<span>${esc(d.directory)}</span></button>`,
  )
  const auto = paused || limit || !d.run ? "resume" : "pause"
  put(
    "#controls",
    arch
      ? btn("restore", "恢复房间", "", "primary")
      : d.flow
        ? flowControls()
        : `${d.jobs.length ? btn("stop", icon("stop", 15) + "停止", "", "danger") : ""}${managed && !d.stage ? btn("stage", icon("plus", 16) + "启动阶段", "", "primary") : ""}${d.run ? btn(auto, icon(auto === "resume" ? "play" : "pause", 15) + (limit ? "追加 " + (d.run.persistent ? 1000 : wakeAdd) + " 次" : paused ? "恢复" : "暂停") + `<span>${d.run.usedWakes}/${d.run.maxAutoWakes}</span>`, "", "muted", "自动唤醒次数，手动消息单独计算") : ""}${d.closed ? btn("resume", "开始新一轮", "", "muted") : ""}${btn("roomMenu", icon("more"), "", "small", "房间选项")}`,
  )
  const pending = d.decisions.filter((x) => x.state === "pending")
  if (d.flow?.waiting) pending.push({ id: "gate" })
  put(
    "#tabs",
    tabs
      .map((t) =>
        btn(
          "tab",
          t + (t === "决策" && pending.length ? `<em>${pending.length}</em>` : ""),
          t,
          t === tab ? "current" : "",
        ),
      )
      .join(""),
  )
  put("#side", sideHTML())
  $("#tabs").style.setProperty("--tab", tabs.indexOf(tab))
  $("#bottom").hidden = !!arch
  renderFeed(changed || !previous)
  if (changed || oldTab !== tab) $("#side").scrollTop = 0
  if (changed && previous) {
    const direction = Math.sign(next.rooms.findIndex((r) => r.id === room) -
      next.rooms.findIndex((r) => r.id === previous.room.id)) || 1
    enter($("#head"), 0, 5 * direction)
  }
  const prev = changed || firstLoad ? drafts.get(room)?.[1] : $("#target").value
  const options = `${d.lean || d.flow ? "" : '<option value="all">所有成员</option>'}${active()
    .map((m) => `<option value="${m.id}">${esc(m.name)}</option>`)
    .join("")}<option value="note">仅记录</option>`
  if (put("#target", options) || changed || firstLoad) {
    const wanted = prev || (d.lean || d.flow ? "note" : "all")
    const values = [...$("#target").options].map((o) => o.value)
    $("#target").value = values.includes(wanted) ? wanted : prev ? "note" : values.includes("all") ? "all" : "note"
  }
  if (d.flow && d.run) $("#target").value = "note"
  if (changed || firstLoad) {
    const savedText = drafts.get(room)?.[0] || ""
    $("#input").value = savedText
    inputFitLength = -1
    queueInputFit()
    if (firstLoad && (savedText.trim() || attached.length) && !draftNoticeShown) {
      draftNoticeShown = true
      setTimeout(() => toast("已恢复上次未发送的草稿"), 200)
    }
  }
  saveDraftLater()
  const jobs = d.jobs.filter((j) => j.started)
  const chatTotal = d.messages.length,
    chatShown = chatVisible(chatTotal),
    chatHidden = chatTotal - chatShown
  put(
    "#activity",
    (unread ? btn("latest", "↓ 回到最新消息", "", "tag") : "") +
      (d.messages.length > 8 ? btn("jumpList", icon("menu", 14) + " 消息目录", "", "tag") : "") +
      (chatHidden > 0 && chatBannerHidden.has(room)
        ? btn("chatOlder", "展开更早的 " + Math.min(CHAT_PAGE, chatHidden) + " 条", "", "tag")
        : "") +
      (chatTotal > CHAT_PAGE && chatShown !== CHAT_PAGE
        ? btn("foldChat", "压缩聊天记录", "", "tag")
        : "") +
      (d.flow?.proposals.length
        ? btn("proposals", icon("spark", 15) + " 岗位建议 " + d.flow.proposals.length, "", "tag")
        : "") +
      (d.flow?.waiting
        ? btn("gate", "查看交付 · 待确认", "", "tag")
        : pending.length === 1
          ? btn(
              "decision",
              icon("inbox", 15) +
                (d.lean && pending[0].category === "stage_acceptance" ? "查看交付简报" : "查看待决策"),
              pending[0].id,
              "tag",
            )
          : pending.length
            ? btn("inbox", icon("inbox", 15) + pending.length + " 项待决定", "", "tag")
            : "") +
      (jobs.length
        ? btn("jobs", '<i class="dot"></i>' + jobs.map((j) => name(j.member)).join("、") + " 正在工作", "", "tag")
        : ""),
  )
  renderClarify()
  renderQueue()
  renderRunbar()
  updateNotifications(next)
  hint()
  inspectorLastSync = Date.now()
  if (inspectorMemberId && changed) closeMemberInspector()
  if (inspectorMemberId) renderInspector()
  pinFeedBottom()
}
function pinFeedBottom() {
  if (!stick) return
  const feed = $("#feed")
  if (feed) feed.scrollTop = feed.scrollHeight
}
function hint() {
  const t = $("#target").value,
    passive = t === "note"
  $("#note").hidden = !!(d.lean || d.flow) && passive
  $("#note").classList.toggle("on", passive)
  const simpleActive = simpleModes.has(room) && simpleAvailable()
  const simpleButton = $("#simple-mode")
  if (simpleButton) {
    simpleButton.disabled = !simpleAvailable()
    simpleButton.classList.toggle("on", simpleActive)
    simpleButton.setAttribute("aria-pressed", simpleActive ? "true" : "false")
    simpleButton.title = simpleAvailable()
      ? simpleActive
        ? "简单模式已开启：只让所选成员直接修复、简单自检并汇报；点击关闭"
        : "简单模式：只让一位成员直接修复、简单自检并汇报，不启动完整流程"
      : "当前有流程或需求确认进行中，结束后可使用简单模式"
  }
  const clarifyLock = !!d?.clarification && t !== "note"
  const simpleId = simpleActive && !passive ? (active().some((member) => member.id === t) ? t : simpleDefaultMemberId()) : ""
  const uploadTasks = uploadProgress.get(room) || []
  const uploadPercent = uploadTasks.length
    ? Math.round(uploadTasks.reduce((sum, task) => sum + (Number(task.percent) || 0), 0) / uploadTasks.length)
    : 0
  $("#hint").textContent = uploading.has(room)
    ? uploadTasks.length
      ? uiLanguage.translate("正在上传附件 {0}%，完成后即可发送").replace("{0}", String(uploadPercent))
      : uiLanguage.translate("正在上传附件，完成后即可发送")
    : clarifyLock
      ? "请先完成上方的需求确认，或选择仅记录"
      : passive
        ? "仅保存在本地房间，不调用任何模型"
        : simpleId
          ? "简单模式：由 " + name(simpleId) + " 直接修复、简单自检并汇报，不启动完整流程"
          : t === "all"
            ? "将同时唤醒 " + active().length + " 位成员，回复在房间内可见"
            : "仅唤醒所选成员，回复在房间内可见"
  const value = $("#input").value
  const hasText = value.length > 0 && /\S/.test(value)
  $("#send").disabled = uploading.has(room) || clarifyLock || !(hasText || attached.length) || (!passive && !active().length)
  pinFeedBottom()
}
let inputFitFrame = 0,
  inputFitLength = -1
function fitInput() {
  inputFitFrame = 0
  const box = $("#input")
  if (!box) return
  const length = box.value.length
  if (box.offsetHeight >= 179 && length >= inputFitLength) {
    inputFitLength = length
    return
  }
  inputFitLength = length
  const top = box.scrollTop
  const atBottom = box.scrollHeight - top - box.clientHeight <= 8
  box.style.height = "0px"
  box.style.height = Math.max(54, Math.min(180, box.scrollHeight)) + "px"
  box.scrollTop = atBottom ? box.scrollHeight : top
  pinFeedBottom()
}
function queueInputFit() {
  if (!inputFitFrame) inputFitFrame = requestAnimationFrame(fitInput)
}
function welcome() {
  if (!d.room.archivedAt && (d.flow || (d.room.name === "协作大厅" && !d.run))) return flowWelcome()
  if (d.lean && !d.room.archivedAt) return leanWelcome()
  const team = active()
  return `<div class="welcome"><div class="illustration"><svg viewBox="0 0 300 128" fill="none"><g stroke="#bed6cd" stroke-dasharray="4 4"><path d="M70 76q60 65 160 0M70 68Q150-6 230 68"/></g><g fill="#79b09b"><path d="M49 33q0 9 8 9-8 0-8 9 0-9-8-9 8 0 8-9M212 22q0 6 6 6-6 0-6 6 0-6-6-6 6 0 6-6"/></g><circle cx="151" cy="103" r="3" fill="#69ab93"/></svg>${["opencode", "codex", "deepseek-harness"].map(av).join("")}</div>
  <h1>${team.length ? "从这里开始协作" : "邀请第一位成员"}</h1>
  <p>${team.length ? "让成员同时回答，或用 @ 选择一位成员。<br>选择「仅记录」可以把想法留在房间里。" : "选择本机工具，并为它指定项目目录。"}</p>
  <div class="suggest">${team.length ? (!d.room.archivedAt ? btn("create", icon("users", 16) + "按岗位组队", "", "primary") + btn("sessions", icon("sliders", 16) + "会话与模型") : "") + btn("prompt", icon("spark", 16) + "一起评审方案", "请从各自的专业视角评审下面的方案，指出主要风险和改进建议。\\n") + btn("prompt", icon("file", 16) + "梳理当前项目", "请只读查看当前项目，简要介绍代码结构、启动方式和待解决的问题。") : btn("add", icon("plus") + "添加成员", "", "primary")}</div></div>`
}
let feedRows = new Map()
let feedSignature = ""
const markdownCache = new Map()
const CHAT_PAGE = 30
const CHAT_BANNER_KEY = "rooms.chatBannerHidden"
const chatBannerHidden = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(CHAT_BANNER_KEY) || "[]")
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [])
  } catch {
    return new Set()
  }
})()
function saveChatBannerHidden() {
  try {
    localStorage.setItem(CHAT_BANNER_KEY, JSON.stringify([...chatBannerHidden]))
  } catch {}
}
const SIMPLE_KEY = "rooms.simpleMode"
const simpleModes = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(SIMPLE_KEY) || "[]")
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [])
  } catch {
    return new Set()
  }
})()
function saveSimpleModes() {
  try {
    localStorage.setItem(SIMPLE_KEY, JSON.stringify([...simpleModes]))
  } catch {}
}
function simpleAvailable() {
  return !!d && !d.room?.archivedAt && !d.run && !d.clarification && active().length > 0
}
function simpleDefaultMemberId() {
  const team = active()
  if (!team.length) return ""
  const rootRoles = new Set((d.flow?.spec?.roles || []).filter((role) => !role.parent).map((role) => role.id))
  const rootSession = (d.flow?.spec?.sessions || []).find((item) => rootRoles.has(item.role))
  const rootMember = d.flow?.seats?.find((item) => item.sid === rootSession?.id)?.member
  const candidates = [d.room?.rootManagerMemberId, rootMember, team.find((member) => member.role === "manager")?.id, team[0]?.id]
  return candidates.find((id) => id && team.some((member) => member.id === id)) || ""
}

const chatLimits = new Map()
const chatAutoGrow = new Set()
let feedAutoUntil = 0
let feedLastId = ""
let feedStartId = ""
let feedRevealId = ""
function foldPreview(raw) {
  let text = raw.slice(0, FOLD_PREVIEW)
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1)
  if ((text.match(/```/g) || []).length % 2) text += "\n```"
  return text.replace(/\s+$/, "") + "\n\n…"
}
function isNearBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 48
}
function chatVisible(total) {
  const limit = chatLimits.has(room) ? chatLimits.get(room) : CHAT_PAGE
  return Math.max(0, Math.min(total, limit))
}
function renderFeed(reset, keepPosition = false) {
  const feed = $("#feed")
  if (reset) feedRevealId = ""
  const total = d.messages.length
  if (!reset && !keepPosition && !stick && feedStartId) {
    const index = d.messages.findIndex((m) => m.id === feedStartId)
    if (index >= 0) {
      const needed = total - index
      const current = chatLimits.has(room) ? chatLimits.get(room) : CHAT_PAGE
      if (current !== Infinity && needed > current && needed <= CHAT_PAGE * 4) {
        chatLimits.set(room, needed)
        chatAutoGrow.add(room)
      }
    }
  }
  const visible = chatVisible(total)
  const hidden = total - visible
  const signature = [
    room,
    uiLanguage.locale || "",
    d.room.archivedAt || "",
    chatBannerHidden.has(room) ? "h" : "v",
    d.flow ? "1" : "0",
    d.run ? (d.run.id || "") + ":" + (d.run.objective || "").length : "",
    total + ":" + visible,
    d.messages
      .map(
        (m) =>
          m.id +
          ":" +
          m.senderKind +
          ":" +
          (m.text || "").length +
          ":" +
          (m.targets || []).join(",") +
          (expandedMessages.has(m.id) ? ":x" : ""),
      )
      .join(","),
    d.deliveries.map((x) => x.id + ":" + x.state).join(","),
    d.members.map((m) => m.id + ":" + m.name + ":" + (m.leftAt || "")).join(","),
  ].join("|")
  if (!reset && signature === feedSignature && feedRows.size) return
  feedSignature = signature
  if (!total) {
    feedRows.clear()
    markdownCache.clear()
    feedLastId = ""
    feedStartId = ""
    put("#feed", welcome())
    return
  }
  const previousLast = reset ? -1 : d.messages.findIndex((m) => m.id === feedLastId)
  const follow = reset || (!keepPosition && !feedRevealId && (stick || (!feedDetached && isNearBottom(feed))))
  const feedTop = feed.getBoundingClientRect().top
  let anchor = null
  if (!reset && feedRows.size && !follow) {
    for (const el of feed.children) {
      const key = el.dataset.feedKey || ""
      if (!key || key === "compress" || key.startsWith("day-")) continue
      const rect = el.getBoundingClientRect()
      if (rect.bottom > feedTop + 1) {
        anchor = { key, top: rect.top - feedTop }
        break
      }
    }
  }
  const beforeScroll = feed.scrollTop
  if (reset || !feedRows.size) {
    feed.replaceChildren()
    feed._html = null
    feedRows.clear()
    if (reset) markdownCache.clear()
  }
  const next = new Map()
  const template = document.createElement("template")
  const arrivals = []
  let cursor = feed.firstElementChild
  let modified = false
  function row(key, html, message) {
    const saved = feedRows.get(key)
    let node = saved?.node
    if (saved?.html !== html) {
      template.innerHTML = html
      node = template.content.firstElementChild
      if (!saved && message && !reset) arrivals.push(node)
    }
    if (!node) return
    if (node.dataset.feedKey !== key) node.dataset.feedKey = key
    if (node !== cursor) {
      feed.insertBefore(node, cursor)
      modified = true
    }
    if (saved && node !== saved.node) {
      if (cursor === saved.node) cursor = cursor.nextElementSibling
      saved.node.remove()
    }
    if (node === cursor) cursor = cursor.nextElementSibling
    next.set(key, { node, html })
  }
  if (hidden > 0 && !chatBannerHidden.has(room)) {
    const older = Math.min(CHAT_PAGE, hidden)
    row(
      "compress",
      `<div class="chat-compressed" id="chat-compressed"><span>已折叠较早的 ${hidden} 条消息</span><button type="button" class="small plain" data-do="chatOlder">展开更早的 ${older} 条</button><button type="button" class="small plain" data-do="chatOlderAll">全部展开</button>${btn("hideChatBanner", "隐藏", "", "small plain", "隐藏折叠提示")}</div>`,
      false,
    )
  }
  messages(row, total - visible, previousLast)
  for (const [key, saved] of feedRows) {
    if (!next.has(key)) {
      saved.node.remove()
      modified = true
    }
  }
  feedRows = next
  feedLastId = d.messages[total - 1]?.id || ""
  feedStartId = d.messages[total - visible]?.id || ""
  if (reset || follow) {
    feed.scrollTop = feed.scrollHeight
    stick = true
    feedDetached = false
  } else if (modified) {
    const mounted = anchor && [...feed.children].find((el) => el.dataset.feedKey === anchor.key)
    if (mounted) feed.scrollTop += mounted.getBoundingClientRect().top - feedTop - anchor.top
    else feed.scrollTop = beforeScroll
  }
  if (feedRevealId) {
    const target = document.getElementById("msg-" + feedRevealId)
    feedRevealId = ""
    if (target && feed.contains(target)) {
      const bar = feed.querySelector(".chat-compressed")
      const barHeight = bar ? bar.getBoundingClientRect().height + 6 : 0
      feed.scrollTop += target.getBoundingClientRect().top - feed.getBoundingClientRect().top - barHeight
    } else feed.scrollTop = 0
  }
  if (!arrivals.length) return
  if (!follow) unread = true
  else arrivals.slice(-4).forEach((node, i) => enter(node, 0, 9, i * 28))
}
function messages(row, start = 0, previousLast = -1) {
  const receiptsByMessage = new Map()
  const replyCounts = new Map()
  for (const receipt of d.deliveries) {
    const id = receipt.messageId
    if (!receiptsByMessage.has(id)) receiptsByMessage.set(id, [])
    receiptsByMessage.get(id).push(receipt)
  }
  for (const message of d.messages) {
    const id = message.parentMessageId
    if (id && message.senderKind === "member") replyCounts.set(id, (replyCounts.get(id) || 0) + 1)
  }
  let last = ""
  for (let index = Math.max(0, start); index < d.messages.length; index++) {
    const m = d.messages[index]
    const day = dayFormat.format(new Date(m.createdAt)),
      date = day === last ? "" : `<div class="day">${day}</div>`
    last = day
    const human = m.senderKind === "human",
      sys = m.senderKind === "system"
    const who = member(m.senderMemberId)
    const receipts = receiptsByMessage.get(m.id) || []
    const raw =
      human && d.flow && d.run && m.text === "启动流程 · " + d.run.objective
        ? uiLanguage.translate("启动流程") + " ·\n\n" + d.run.objective
        : m.text
    const long = raw.length > LONG_MESSAGE
    const expanded = expandedMessages.has(m.id)
    let cached = markdownCache.get(m.id)
    const locale = uiLanguage.locale || ""
    if (!cached || cached.raw !== raw || cached.expanded !== expanded || cached.long !== long || cached.locale !== locale) {
      const folded = long && !expanded
      const rendered = folded && raw.length > FOLD_PREVIEW ? renderMarkdown(foldPreview(raw)) : renderMarkdown(raw)
      cached = {
        raw,
        expanded,
        long,
        locale,
        html:
          `<div class="md-body${folded ? " folded" : ""}">${rendered}</div>` +
          (long
            ? `<button type="button" class="md-more" data-do="toggleMsg" data-id="${esc(m.id)}" data-chars="${raw.length}" aria-expanded="${expanded}">${expanded ? uiLanguage.translate("收起") : moreMessagesLabel(raw.length)}</button>`
            : ""),
      }
      markdownCache.set(m.id, cached)
    }
    const body = cached.html
    if (date) row("day-" + m.id, date, false)
    row(
      m.id,
      `<article id="msg-${esc(m.id)}" class="${sys ? "system" : ""}">${sys ? '<b class="avatar sys">' + icon("spark") + "</b>" : av(human ? "me" : who?.agent.runtime || "old")}<div><div class="by"><strong>${human ? "我" : sys ? "Rooms" : name(m.senderMemberId)}</strong><time>${time(m.createdAt)}</time>${btn("copy", icon("copy", 15), m.id, "small", "复制内容")}${!d.room.archivedAt && !sys ? btn("quote", "引用", m.id, "small") : ""}${human && !d.room.archivedAt && replyCounts.get(m.id) >= 2 ? btn("combine", "汇总回复", m.id, "small") : ""}${who && !who.leftAt && !d.room.archivedAt && !(d.flow && d.run) ? btn("reply", "@ 回复", who.id, "small") : ""}</div>
 ${m.targets.length ? `<div class="mentions">${m.targets.map((id) => "@" + name(id)).join("　")}</div>` : ""}
 <div class="text md">${body}</div>${receipts.length ? `<div class="receipts">${receipts.map((x) => `<span class="${x.state}">${name(x.memberId)} · ${state[x.state]}</span>`).join("")}</div>` : ""}</div></article>`,
      index > previousLast,
    )
  }
}
function sideHTML() {
  if (d.flow && tab !== "产物") return flowSide()
  const team = active(),
    arch = d.room.archivedAt
  if (tab === "成员")
    return (
      `<div class="row"><h3>会话 <small>${team.length}</small></h3>${arch ? "" : btn("sessions", icon("sliders", 16) + " 会话与模型", "", "plain") + btn("add", icon("plus", 16), "", "small", "新建会话")}</div>` +
      (d.lean ? orderedTeam(team) : team)
        .map((m) => {
          const jobs = d.jobs.filter((j) => j.member === m.id),
            toolInfo = tool(m.agent.runtime)
          return btn(
            "member",
            av(m.agent.runtime) +
              `<div><strong>${esc(m.name)} ${m.role === "manager" ? icon("crown", 15) : ""}</strong><small>${esc(m.job || (m.role === "manager" ? "管理者" : "执行者"))} · ${esc(m.model || toolInfo.name)}${m.effort ? " / " + esc(m.effort) : ""}</small></div><span class="status ${jobs.length ? "working" : ""}"><i class="dot"></i>${jobs.length ? "工作中" : toolInfo.path ? "空闲" : "未安装"}</span>`,
            m.id,
            "member" + (d.lean && m.supervisor && m.supervisor !== rChief() ? " sub-seat" : "") + (inspectorMemberId === m.id ? " active" : ""),
            [m.job, m.model, m.effort].filter(Boolean).join(" · "),
          )
        })
        .join("") +
      usageStrip() +
      `<hr><div class="row"><h3>协作方式</h3>${arch ? "" : btn("mode", "设置", "", "plain")}</div><div class="mode">${icon(d.room.mode === "flat" ? "users" : "crown", 20)}<div><strong>${d.lean ? "精简协作" : d.room.mode === "flat" ? "自由讨论" : "分工管理"}</strong><p>${d.lean ? "按需派工，分组汇总。主策只在启动及手动点名时参与。" + (d.shareDiff ? "组长可获得差异片段。" : "差异节选默认只在本机查看。") : d.room.mode === "flat" ? "每位成员都可以参与讨论。指定管理者后，可拆分任务、审核结果并提交验收。" : name(d.room.rootManagerMemberId) + " 负责拆分任务和审核结果。最终验收由你决定。"}</p></div></div>${d.stage ? stageCard(d.stage) : ""}`
    )
  if (tab === "任务")
    return (
      `<div class="row"><h3>阶段与任务</h3>${!arch && !d.stage ? btn(d.room.mode === "flat" ? "mode" : "stage", d.room.mode === "flat" ? "指定管理者" : "启动阶段", "", "plain") : ""}</div>` +
      (d.stage ? stageCard(d.stage) : d.stages.slice(0, 1).map(stageCard).join("")) +
      ([...d.tasks]
        .reverse()
        .map(
          (t) =>
            `<div class="card"><small>${name(t.assignedToMemberId)} · ${state[t.state]}</small><strong>${esc(t.objective)}</strong><p>${esc(t.acceptanceCriteria.join(" · "))}</p>${d.reports
              .filter((r) => r.taskId === t.id)
              .map(reportHTML)
              .join(
                "",
              )}${!arch && !["done", "cancelled", "failed", "review"].includes(t.state) ? btn("report", "联系执行者", t.id, "plain") : ""}</div>`,
        )
        .join("") || empty("还没有任务", "管理者指派的任务会显示在这里。"))
    )
  if (tab === "决策")
    return (
      `<div class="row"><h3>决策与验收</h3></div>` +
      (d.decisions
        .map((x) =>
          btn(
            "decision",
            `<small>${state[x.state]} · ${d.lean && x.category === "stage_acceptance" ? "团队简报" : name(x.submittedByManagerId)}</small><strong>${esc(x.title)}</strong><p>${esc(x.summary)}</p>`,
            x.id,
            "card",
          ),
        )
        .join("") || empty("暂无待决定事项", "人工决策、实测请求和阶段验收会在这里汇总。"))
    )
  return (
    `<div class="row"><h3>共享产物</h3></div>` +
    (d.artifacts
      .map((a) =>
        btn(
          "artifact",
          `<small>v${a.version} · ${a.sizeBytes} B</small><strong>${esc(a.name)}</strong><p>${name(a.publisherMemberId)}</p>`,
          a.id,
          "card",
        ),
      )
      .join("") || empty("没有共享产物", "成员发布的文本快照会保存在这里。"))
  )
}
const empty = (t, p) => `<div class="empty">${icon("inbox", 30)}<strong>${t}</strong><p>${p}</p></div>`
const stageCard = (s) =>
  `<div class="card"><small>${state[s.state]} · 第 ${s.iteration} / ${s.maxIterations} 轮</small><strong>${esc(s.goal)}</strong>${s.criteria.map((c) => `<p>· ${esc(c.description)}</p>`).join("")}${s.autoPaused ? btn("resumeStage", "继续自动推进", "", "plain") : ""}</div>`
function modal(title, html) {
  if ($("#toast")) document.body.append($("#toast"))
  dialogRevision++
  const el = $("#modal")
  $("#dialog").innerHTML =
    `<div class="row"><h2>${title}</h2>${btn("dismiss", icon("close"), "", "small", "关闭")}</div>${html}`
  if (!el.open) el.showModal()
  else enter($("#dialog"), 0, 6)
  el.scrollTop = 0
  enhanceDirectoryFields($("#dialog"))
}
const apiPresets = [
  { key: "custom", label: "自定义", name: "", protocol: "openai", baseUrl: "" },
  { key: "openai", label: "OpenAI", name: "OpenAI", protocol: "openai", baseUrl: "https://api.openai.com/v1" },
  { key: "deepseek", label: "DeepSeek", name: "DeepSeek", protocol: "openai", baseUrl: "https://api.deepseek.com" },
  { key: "openrouter", label: "OpenRouter", name: "OpenRouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1" },
  { key: "siliconflow", label: "硅基流动 SiliconFlow", name: "SiliconFlow", protocol: "openai", baseUrl: "https://api.siliconflow.cn/v1" },
  { key: "moonshot", label: "Kimi / Moonshot", name: "Moonshot", protocol: "openai", baseUrl: "https://api.moonshot.cn/v1" },
  { key: "zhipu", label: "智谱 BigModel", name: "BigModel", protocol: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { key: "gemini", label: "Google Gemini（OpenAI 兼容）", name: "Gemini", protocol: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { key: "anthropic", label: "Anthropic Claude", name: "Anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1" },
  { key: "ollama", label: "Ollama（本地）", name: "Ollama", protocol: "openai", baseUrl: "http://127.0.0.1:11434/v1" },
]
function apiSettingsHTML() {
  const providers = data.api?.providers || []
  const list = providers.length
    ? providers
        .map(
          (p) =>
            `<div class="api-row">${av(p.runtime)}<div class="api-meta"><strong>${esc(p.name)} · API</strong><small>${esc(p.protocol === "anthropic" ? "Anthropic" : "OpenAI 兼容")} · ${esc(p.baseUrl)} · ${p.models.length ? p.models.length + " 个模型" : "未获取模型（可手动填写模型）"} · ${p.hasKey ? "密钥已保存（" + esc(p.keyHint) + "）" : "无密钥"}</small></div><span class="api-actions"><button type="button" data-api-edit="${esc(p.id)}">编辑</button><button type="button" data-api-del="${esc(p.id)}">删除</button></span></div>`,
        )
        .join("")
    : `<p class="api-empty">还没有 API 接入。填写服务地址和 API Key，点「保存并获取模型」即可创建第一个。</p>`
  return `<h3>API 接入（直接调用模型）</h3>
  <p class="api-intro">不想安装命令行工具时，可以在这里直连模型 API：填写服务地址和 API Key，获取模型列表后保存。保存后工具列表会出现「名称 · API」，在新建房间、快速开始或团队设计中就能像其他工具一样选择模型并指派成员；API 成员由 Rooms 内置代理直接调用模型，使用读写文件、编辑、列目录和执行命令等工具完成任务。</p>
  <div class="api-list" id="api-list">${list}</div>
  <form id="api-form" class="api-form" autocomplete="off">
    <input type="hidden" name="id" value="">
    <div class="api-form-grid">
      <label>预设<select name="preset" id="api-preset">${apiPresets.map((p) => `<option value="${p.key}">${esc(p.label)}</option>`).join("")}</select></label>
      <label>名称<input name="name" maxlength="40" placeholder="例如：DeepSeek" required></label>
      <label>协议<select name="protocol"><option value="openai">OpenAI 兼容（Chat Completions）</option><option value="anthropic">Anthropic（Messages）</option></select></label>
      <label>API 地址<input name="baseUrl" maxlength="300" placeholder="https://api.openai.com/v1" required></label>
      <label>API Key<input name="apiKey" type="password" maxlength="500" placeholder="sk-...（本地服务可留空）" autocomplete="new-password"></label>
    </div>
    <label class="choice" id="api-clear-row" hidden><input type="checkbox" name="clearKey"> <span>清除已保存的密钥（改用无密钥的本地服务时勾选）</span></label>
    <p class="api-hint">密钥只保存在本机 data/api-providers.json，不会回显到页面（仅较长密钥显示尾号）；访问网络时自动沿用系统代理（本地地址直连）。模型列表也可留空后手动填写模型 ID。</p>
    <div class="api-form-actions">
      <button type="submit" class="primary" data-api-action="fetch">保存并获取模型</button>
      <button type="button" data-api-action="save">仅保存</button>
      <button type="button" data-api-action="cancel" hidden>取消编辑</button>
      <span id="api-status" role="status"></span>
    </div>
    <div id="api-models" class="api-models" hidden></div>
  </form>`
}
function settingsToolsHTML() {
  return (
    data.tools
      .map(
        (t) =>
          `<div class="line">${av(t.runtime)}<div>${esc(t.name)}<small>${esc(t.path || "未找到，请配置启动路径")}</small></div></div>`,
      )
      .join("") +
    "<p>已登录 DeepSeek 桌面版时，可在成员详情中选择使用已保存的登录。CLI 工具的登录与密钥由原工具管理；API 接入的密钥只保存在本机，不显示在页面。</p>"
  )
}
let updateState, updateMessage = "", updatePending = false, updateApplying = false, updatePoll = 0, updatePollSeq = 0, updatePollBusy = false
let updateSpeedState = { total: 0, at: 0, received: 0, bytesPerSec: 0 }
function stopUpdatePoll() {
  updatePollSeq++
  if (updatePoll) {
    clearInterval(updatePoll)
    updatePoll = 0
  }
}
function startUpdatePoll() {
  if (updatePoll) return
  const seq = updatePollSeq
  updatePoll = setInterval(async () => {
    if (updatePollBusy) return
    updatePollBusy = true
    try {
      const status = await api("updateStatus")
      if (seq !== updatePollSeq || !status || typeof status !== "object" || !("applying" in status)) return
      updateState = status
      if (status.applying && status.progress?.stage === "restarting") {
        updateApplying = false
        updateMessage = "已校验安装包，正在重启…"
        stopUpdatePoll()
      } else if (status.applying) {
        updateApplying = true
      } else if (!updatePending) {
        updateApplying = false
        stopUpdatePoll()
      }
      renderUpdates()
    } catch {} finally {
      updatePollBusy = false
    }
  }, 500)
}
function updateBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "0 KB"
  if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB"
  if (n >= 1024) return Math.max(1, Math.round(n / 1024)) + " KB"
  return Math.round(n) + " B"
}
function updateSpeedText(p, t) {
  const now = Date.now()
  const total = Number(p.total) || 0
  const received = Number(p.received) || 0
  if (!total) return ""
  if (updateSpeedState.total !== total || now < updateSpeedState.at || received < updateSpeedState.received)
    updateSpeedState = { total, at: now, received, bytesPerSec: 0 }
  else if (now - updateSpeedState.at >= 350) {
    const seconds = (now - updateSpeedState.at) / 1000
    const delta = received - updateSpeedState.received
    if (delta > 0) {
      const instant = delta / seconds
      updateSpeedState.bytesPerSec = updateSpeedState.bytesPerSec
        ? updateSpeedState.bytesPerSec * 0.55 + instant * 0.45
        : instant
    }
    updateSpeedState.at = now
    updateSpeedState.received = received
  }
  if (!updateSpeedState.bytesPerSec) return ""
  const rate = updateBytes(updateSpeedState.bytesPerSec) + "/s"
  const remaining = Math.max(0, total - received)
  if (!remaining) return rate
  const seconds = Math.max(1, Math.round(remaining / updateSpeedState.bytesPerSec))
  const eta =
    seconds >= 60
      ? t("约 {0} 分钟").replace("{0}", String(Math.max(1, Math.round(seconds / 60))))
      : t("约 {0} 秒").replace("{0}", String(seconds))
  return rate + " · " + eta
}
function updateProgress(state) {
  const t = uiLanguage.translate
  const p = state?.applying ? state.progress : null
  if (updateApplying && !p) {
    const label = t("正在准备更新…")
    return {
      html: `<div class="update-progress"><div class="update-progress-row"><span>${esc(label)}</span></div><div class="update-bar busy" role="progressbar" aria-label="${esc(label)}"><i></i></div></div>`,
      width: null,
    }
  }
  if (!p || !["downloading", "verifying", "launching"].includes(p.stage)) return { html: "", width: null }
  if (p.stage === "downloading") {
    const total = Number.isFinite(Number(p.total)) ? Math.max(0, Number(p.total)) : 0
    const received = Number.isFinite(Number(p.received)) ? Math.max(0, Math.min(Number(p.received), total || Number.MAX_SAFE_INTEGER)) : 0
    const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((received / total) * 100))) : 0
    const label = t("正在下载更新 {0} / {1}").replace("{0}", updateBytes(received)).replace("{1}", updateBytes(total))
    const speed = updateSpeedText(p, t)
    const speedHtml = speed ? `<small class="update-speed">${esc(speed)}</small>` : ""
    return {
      html: `<div class="update-progress"><div class="update-progress-row"><span>${esc(label)}</span><b>${percent}%</b></div><div class="update-bar" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i></i></div>${speedHtml}</div>`,
      width: percent,
    }
  }
  const label = t(p.stage === "verifying" ? "正在校验安装包…" : "正在启动安装程序…")
  return {
    html: `<div class="update-progress"><div class="update-progress-row"><span>${esc(label)}</span></div><div class="update-bar busy" role="progressbar" aria-label="${esc(label)}"><i></i></div></div>`,
    width: null,
  }
}
function renderUpdates() {
  const box = $("#updates")
  const state = updateState
  $("#update-dot").hidden = !state?.app.next && !state?.skills.next
  if (!box) return
  const t = uiLanguage.translate
  const disabled = updatePending || state?.applying ? "disabled" : ""
  const progress = updateProgress(state)
  const row = (label, item, target) => {
    const status = item.failed ? "检查失败，请重试" : !state.checked ? "尚未检查" : "已是最新"
    const action = target === "skills" ? "更新技能" : "更新并重启"
    const button = target === "app" && !state.desktop
      ? '<a href="https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/latest" target="_blank" rel="noopener noreferrer">下载桌面版</a>'
      : `<button type="button" class="small" data-update="${target}" ${disabled}>${t(action)}</button>`
    return `<div class="update-row"><span><strong>${t(label)}</strong>　v${esc(item.current)}</span>
      ${item.next ? `<span>→ v${esc(item.next)}</span>${button}` : `<small>${t(status)}</small>`}</div>`
  }
  box.innerHTML = `<div class="update-row"><h3>检查更新</h3>
    <button class="small muted" type="button" data-update="check" ${disabled}>立即检查</button></div>
    ${state ? row("Rooms", state.app, "app") + row("内置技能", state.skills, "skills") : ""}
    <label class="update-pref"><input type="checkbox" ${state?.auto ? "checked" : ""} ${disabled} ${!state ? "disabled" : ""}>
    <span>启动时及每 12 小时自动检查 GitHub，仅提醒</span></label>
    ${state?.checked ? `<small>${t("上次检查")}　${new Date(state.checked).toLocaleString(uiLanguage.locale)}</small>` : ""}
    ${state?.app.next && state.desktop ? "<p>更新将关闭并重启 Rooms，请先保存编辑并结束运行中的任务。</p>" : ""}
    ${progress.html}
    <div role="status">${esc(t(updateMessage))}</div>`
  if (progress.width !== null) {
    const fill = box.querySelector(".update-bar i")
    if (fill) fill.style.width = progress.width + "%"
  }
  box.onclick = (ev) => {
    const target = ev.target.closest("[data-update]")?.dataset.update
    if (target === "check") void updateRequest("updateCheck", { manual: true })
    else if (target && state?.[target]?.next)
      void updateRequest("updateApply", { target, version: state[target].next })
  }
  box.onchange = (ev) => void updateRequest("updatePreference", { auto: ev.target.checked })
}
async function updateRequest(op, fields = {}) {
  if (updatePending) return
  const appUpdate = op === "updateApply" && fields.target === "app"
  updatePending = true
  updateMessage = op === "updateCheck" ? "正在检查更新…" : op === "updateApply" && !appUpdate ? "正在安装更新…" : ""
  if (appUpdate) {
    updateApplying = true
    startUpdatePoll()
  }
  renderUpdates()
  try {
    const result = await api(op, fields)
    if (result.restart) {
      stopUpdatePoll()
      updateApplying = false
      updateState = {
        ...(updateState || {}),
        applying: true,
        progress: { ...(updateState?.progress || { received: 0, total: 0 }), stage: "restarting" },
      }
      updateMessage = "已校验安装包，正在重启…"
    } else {
      updateState = result
      updateApplying = !!result?.applying && result.progress?.stage !== "restarting"
      updateMessage =
        result?.applying && result.progress?.stage === "restarting"
          ? "已校验安装包，正在重启…"
          : op === "updateApply" && !appUpdate
            ? "技能已更新，下次派工生效。"
            : ""
      if (updateApplying) startUpdatePoll()
      else if (result?.applying) stopUpdatePoll()
    }
  } catch (err) {
    stopUpdatePoll()
    updateApplying = false
    if (updateState) updateState = { ...updateState, applying: false, progress: null }
    updateMessage = err.message
  } finally {
    updatePending = false
    renderUpdates()
  }
}
let clarifyState = null, clarifySignature = "", clarifyBusy = "", clarifySaveTimer = 0, clarifySaveBusy = false, clarifyPending = null
function clarifyHasAnswer(answer) {
  return !!answer && (answer.choice === "ai" || answer.choice === "option" || (answer.choice === "custom" && !!String(answer.text || "").trim()))
}
function clarifySaveLater() {
  clearTimeout(clarifySaveTimer)
  clarifySaveTimer = setTimeout(() => void saveClarifyDraft(), 350)
}
async function saveClarifyDraft() {
  clearTimeout(clarifySaveTimer)
  const state = clarifyState
  const current = d?.clarification
  if (!state || !current || state.id !== current.id || current.status !== "ask") return
  clarifyPending = {
    room,
    id: state.id,
    current: state.index,
    answers: [...state.answers.values()].map((answer) => ({ ...answer })),
  }
  if (clarifySaveBusy) return
  clarifySaveBusy = true
  try {
    while (clarifyPending) {
      const next = clarifyPending
      clarifyPending = null
      await api("saveClarification", next).catch(() => {})
    }
  } finally {
    clarifySaveBusy = false
  }
}
function clarifyElapsed(since) {
  const seconds = Math.max(0, Math.floor((Date.now() - Number(since || Date.now())) / 1000))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const two = (n) => String(n).padStart(2, "0")
  return h ? h + ":" + two(m) + ":" + two(s) : m + ":" + two(s)
}
function clarifyOptionHTML(q, index, answer, value, label, detail = "", cls = "") {
  const selected =
    (value === "ai" && answer?.choice === "ai") ||
    (value.startsWith("option:") && answer?.choice === "option" && answer.option === Number(value.slice(7)))
  return `<label class="clarify-option ${cls}${selected ? " selected" : ""}"><input type="radio" name="clarify-choice" value="${value}" ${selected ? "checked" : ""}><span><b>${esc(label)}</b>${detail ? `<small>${esc(detail)}</small>` : ""}</span></label>`
}
function clarifyHTML(c) {
  const t = uiLanguage.translate
  const state = clarifyState
  const cancelLabel = c.source === "plan" && c.run ? "取消本轮" : "取消"
  const busy = clarifyBusy ? `<div class="clarify-busy"><span class="clarify-spinner"></span>${esc(t(clarifyBusy))}</div>` : ""
  const disabled = clarifyBusy ? "disabled" : ""
  const head = (title, extra = "") =>
    `<div class="clarify-head"><strong>${esc(t(title))}</strong><span class="badge">${esc(t("需求澄清"))}</span>${extra}</div>`
  if (c.status === "summary") {
    return `${head("主策正在整理需求复述")}<p class="clarify-why">${esc(t("正在把你的回答和原始请求整理成一份可审核的成果复述，请稍候…"))}</p>
      <div class="clarify-busy"><span class="clarify-spinner"></span><span>${esc(t("已用时"))} <span data-since="${c.updatedAt || Date.now()}">${esc(clarifyElapsed(c.updatedAt))}</span></span></div>
      <div class="clarify-bar busy" aria-hidden="true"><i></i></div>
      <div class="clarify-foot"><button type="button" class="small muted" data-clarify="cancel" ${disabled}>${esc(t(cancelLabel))}</button></div>`
  }
  if (c.status === "summary_failed") {
    return `${head("需求复述没有生成成功")}<p class="clarify-error">${esc(c.error || t("请重试或修改答案后再次提交。"))}</p>${busy}
      <div class="clarify-foot"><button type="button" class="small muted" data-clarify="cancel" ${disabled}>${esc(t(cancelLabel))}</button>
      <button type="button" class="plain" data-clarify="revise" ${disabled}>${esc(t("修改答案"))}</button><span class="spacer"></span>
      <button type="button" class="primary" data-clarify="retry" ${disabled}>${esc(t("重试生成复述"))}</button></div>`
  }
  if (c.status === "confirm" && c.summary) {
    const summary = c.summary
    const point = (p) => `<div class="clarify-point"><b>${esc(p.label)}</b><span>${esc(p.text)}</span></div>`
    const decisions = summary.aiDecisions?.length
      ? `<p class="clarify-note"><b>${esc(t("交给 AI 自行决定"))}：</b>${esc(summary.aiDecisions.join("；"))}</p>`
      : ""
    const remaining = summary.remaining?.length
      ? `<p class="clarify-note"><b>${esc(t("仍需注意"))}：</b>${esc(summary.remaining.join("；"))}</p>`
      : ""
    const continuingRun = c.source === "plan" && !!c.run
    const startingPersistent = !continuingRun && d?.controls?.settings?.persistent === true
    const confirmLabel = continuingRun ? "确认并继续执行" : startingPersistent ? "确认并启动持续模式" : "确认并开始执行"
    const persistentNote =
      startingPersistent && typeof persistentLaunchNotice === "function"
        ? `<p class="clarify-note"><b>${esc(t("持续模式"))}${uiLanguage.locale === "en" ? ": " : "："}</b>${esc(persistentLaunchNotice())}</p>`
        : ""
    return `${head("请审核主策对你需求的理解", `<span class="clarify-count">${esc(t("尚未开始执行"))}</span>`)}
      <p class="clarify-why">${esc(t("确认后才会按下面的目标规划与派工；如有不符，可以修改目标或返回改答案。"))}</p>
      <label class="clarify-goal-label" for="clarify-goal">${esc(t("我理解你要的成果"))}</label>
      <textarea id="clarify-goal" class="clarify-goal" rows="4" maxlength="5000" ${disabled}>${esc(state?.goalDraft ?? summary.goal)}</textarea>
      <div class="clarify-summary">${summary.points.map(point).join("")}</div>${decisions}${remaining}${persistentNote}${busy}
      <div class="clarify-foot"><button type="button" class="small muted" data-clarify="cancel" ${disabled}>${esc(t(cancelLabel))}</button>
      <button type="button" class="plain" data-clarify="revise" ${disabled}>${esc(t("返回修改答案"))}</button><span class="spacer"></span>
      <button type="button" class="primary" data-clarify="approve" ${disabled}>${esc(t(confirmLabel))}</button></div>`
  }
  const questions = c.questions || []
  const q = questions[state.index] || questions[0]
  if (!q) return ""
  const answer = state.answers.get(q.id)
  const custom = state.custom.get(q.id) || ""
  const options = q.options.map((option, i) => clarifyOptionHTML(q, i, answer, "option:" + i, option.label, option.detail || "")).join("")
  const actions = state.index > 0 ? `<button type="button" class="plain" data-clarify="prev" ${disabled}>${esc(t("上一题"))}</button>` : ""
  return `${head("主策想先确认你的需求", `<span class="clarify-count">${esc(t("第 {0} / {1} 题").replace("{0}", state.index + 1).replace("{1}", questions.length))}</span>`)}
    <h3 class="clarify-question">${esc(q.question)}</h3>
    ${q.why ? `<p class="clarify-why">${esc(q.why)}</p>` : ""}
    <div class="clarify-options">${options}${clarifyOptionHTML(q, 0, answer, "ai", "交给 AI 决定", "由主策按专业判断选择，不再问你", "ai")}</div>
    <label class="clarify-other${answer?.choice === "custom" && custom.trim() ? " selected" : ""}"><span>${esc(t("都不满意？直接写下你的想法（选项会保留）"))}</span>
      <textarea id="clarify-custom" rows="2" maxlength="1000" placeholder="${esc(t("输入你自己的答案…"))}" ${disabled}>${esc(custom)}</textarea></label>${busy}
    <div class="clarify-foot"><button type="button" class="small muted" data-clarify="cancel" ${disabled}>${esc(t(cancelLabel))}</button><span class="spacer"></span>${actions}
      <button type="button" class="primary" data-clarify="next" ${disabled}>${esc(t(state.index >= questions.length - 1 ? "提交回答" : "下一题"))}</button></div>`
}
function renderClarify(force = false) {
  const box = $("#clarify")
  if (!box) return
  const c = d?.clarification
  if (!c) {
    if (!box.hidden || box.innerHTML) {
      box.hidden = true
      box.innerHTML = ""
      pinFeedBottom()
    }
    clarifyState = null
    clarifySignature = ""
    return
  }
  const signature = [room, c.id, c.status, uiLanguage.locale || "", c.error || "", c.summary?.goal || ""].join("|")
  const fresh = !clarifyState || clarifyState.id !== c.id
  const statusChanged = !fresh && clarifyState.status !== c.status
  if (fresh || statusChanged) {
    if (fresh)
      clarifyState = {
        id: c.id,
        status: c.status,
        index: Math.min(Math.max(0, Number(c.current) || 0), Math.max(0, (c.questions || []).length - 1)),
        answers: new Map(),
        custom: new Map(),
      }
    else clarifyState.status = c.status
    clarifyState.goalDraft = undefined
    if (c.status === "ask") {
      clarifyState.index = Math.min(Math.max(0, Number(c.current) || 0), Math.max(0, (c.questions || []).length - 1))
      clarifyState.answers = new Map((c.answers || []).map((answer) => [answer.id, { ...answer }]))
      clarifyState.custom = new Map(
        (c.questions || []).map((q) => {
          const answer = (c.answers || []).find((item) => item.id === q.id)
          return [q.id, answer?.choice === "custom" ? answer.text : ""]
        }),
      )
    }
    clarifySignature = signature
  } else if (!force && signature === clarifySignature) return
  else clarifySignature = signature
  box.hidden = false
  box.innerHTML = clarifyHTML(c)
  const goal = box.querySelector("#clarify-goal")
  if (goal && c.status === "confirm") {
    goal.style.height = "0px"
    goal.style.height = Math.max(72, Math.min(150, goal.scrollHeight)) + "px"
  }
  pinFeedBottom()
}
async function runClarifyAction(op, fields) {
  if (clarifyBusy) return false
  clarifyBusy =
    op === "approveClarification"
      ? "正在确认并启动流程…"
      : op === "submitClarification" || op === "retryClarification"
        ? "正在提交回答…"
        : ""
  if (op === "submitClarification" || op === "retryClarification") await saveClarifyDraft()
  renderClarify(true)
  let ok = false
  try {
    ok = await act(op, fields)
  } finally {
    clarifyBusy = ""
    renderClarify(true)
  }
  return ok
}
{
  const clarify = $("#clarify")
  if (clarify) {
    clarify.addEventListener("change", (ev) => {
      const input = ev.target.closest?.('input[name="clarify-choice"]')
      const c = d?.clarification
      if (!input || !c || c.status !== "ask" || !clarifyState) return
      const q = c.questions[clarifyState.index]
      if (!q) return
      const value = input.value
      const answer =
        value === "ai"
          ? { id: q.id, choice: "ai", option: null, text: "交给 AI 决定" }
          : { id: q.id, choice: "option", option: Number(value.slice(7)), text: q.options[Number(value.slice(7))]?.label || "" }
      clarifyState.answers.set(q.id, answer)
      for (const label of clarify.querySelectorAll(".clarify-option")) label.classList.toggle("selected", !!label.querySelector("input:checked"))
      clarify.querySelector(".clarify-other")?.classList.remove("selected")
      clarifySaveLater()
    })
    clarify.addEventListener("input", (ev) => {
      if (ev.target?.id === "clarify-goal") {
        if (clarifyState) clarifyState.goalDraft = ev.target.value
        return
      }
      if (ev.target?.id !== "clarify-custom" || !clarifyState) return
      const c = d?.clarification
      if (!c || c.status !== "ask") return
      const q = c.questions[clarifyState.index]
      if (!q) return
      const value = ev.target.value
      clarifyState.custom.set(q.id, value)
      if (value.trim()) clarifyState.answers.set(q.id, { id: q.id, choice: "custom", option: null, text: value.slice(0, 2000) })
      else clarifyState.answers.delete(q.id)
      for (const radio of clarify.querySelectorAll('input[name="clarify-choice"]')) radio.checked = false
      for (const label of clarify.querySelectorAll(".clarify-option")) label.classList.remove("selected")
      clarify.querySelector(".clarify-other")?.classList.toggle("selected", !!value.trim())
      clarifySaveLater()
    })
    clarify.addEventListener("click", async (ev) => {
      const action = ev.target.closest?.("[data-clarify]")?.dataset.clarify
      const c = d?.clarification
      if (!action || !c || !clarifyState || clarifyBusy) return
      if (action === "cancel") {
        if (
          c.source === "plan" &&
          c.run &&
          !window.confirm(
            uiLanguage.translate("取消本轮流程？当前尚未派工，已填写答案不会保留。"),
          )
        )
          return
        await runClarifyAction("cancelClarification", { id: c.id })
        return
      }
      if (action === "approve") {
        const goal = $("#clarify-goal")?.value.trim() || ""
        if (!goal) {
          toast("请填写或保留确认目标")
          return
        }
        await runClarifyAction("approveClarification", { id: c.id, goal })
        return
      }
      if (action === "revise") {
        await runClarifyAction("reviseClarification", { id: c.id })
        return
      }
      if (action === "retry") {
        await runClarifyAction("retryClarification", { id: c.id })
        return
      }
      if (action === "prev") {
        clarifyState.index = Math.max(0, clarifyState.index - 1)
        clarifySaveLater()
        renderClarify(true)
        return
      }
      if (action === "next") {
        const q = c.questions[clarifyState.index]
        if (!q) return
        if (!clarifyHasAnswer(clarifyState.answers.get(q.id))) {
          toast("请选择一个选项、交给 AI 决定，或写下你的想法")
          return
        }
        if (clarifyState.index < c.questions.length - 1) {
          clarifyState.index++
          clarifySaveLater()
          renderClarify(true)
          return
        }
        const missing = c.questions.findIndex((item) => !clarifyHasAnswer(clarifyState.answers.get(item.id)))
        if (missing >= 0) {
          clarifyState.index = missing
          renderClarify(true)
          toast("还有题目未回答")
          return
        }
        await runClarifyAction("submitClarification", {
          id: c.id,
          answers: [...clarifyState.answers.values()].map((answer) => ({ ...answer })),
        })
      }
    })
  }
}
const notifySeen = new Map()
const notifyLastAt = new Map()
let notifyInitialized = false
function systemNotify(title, body, tag = "rooms-status") {
  if (!("Notification" in window) || Notification.permission !== "granted") return
  const now = Date.now()
  if (now - (notifyLastAt.get(tag) || 0) < 1500) return
  notifyLastAt.set(tag, now)
  try {
    const notice = new Notification(title, {
      body,
      icon: location.origin + "/mark.svg",
      tag,
    })
    notice.onclick = () => {
      window.focus()
      notice.close()
    }
  } catch {}
}
function updateNotifications(next) {
  if (!next?.rooms) return
  const enabled =
    localStorage.getItem("rooms.notify") === "1" &&
    "Notification" in window &&
    Notification.permission === "granted"
  const visible = document.visibilityState === "visible" && document.hasFocus()
  const currentRoom = next.detail?.room?.id
  const nextSeen = new Map()
  for (const item of next.rooms) {
    const prev = notifySeen.get(item.id)
    const cur = {
      pending: Number(item.pending) || 0,
      active: !!item.active,
      runState: item.id === currentRoom ? next.detail?.run?.state || null : null,
    }
    if (notifyInitialized && enabled && prev && !(visible && item.id === currentRoom)) {
      if (cur.pending > prev.pending)
        systemNotify(
          uiLanguage.translate("Rooms：有任务需要你的确认"),
          uiLanguage.translate("打开 Rooms 回答澄清、确认交付或处理待决定事项。"),
          "rooms-" + item.id,
        )
      else if (prev.active && !cur.active && cur.pending === 0)
        systemNotify(
          uiLanguage.translate("Rooms：一个房间的任务已结束或暂停"),
          uiLanguage.translate("点击查看结果或继续处理。"),
          "rooms-" + item.id,
        )
    }
    nextSeen.set(item.id, cur)
  }
  notifySeen.clear()
  for (const [key, value] of nextSeen) notifySeen.set(key, value)
  notifyInitialized = true
}
function syncNotifyToggle() {
  const box = $("#notify-toggle")
  if (!box) return
  const supported = "Notification" in window
  const granted = supported && Notification.permission === "granted"
  const denied = supported && Notification.permission === "denied"
  box.checked = localStorage.getItem("rooms.notify") === "1" && granted
  box.disabled = !supported || denied
  const status = $("#notify-status")
  if (status)
    status.textContent = !supported
      ? uiLanguage.translate("当前环境不支持系统通知")
      : denied
        ? uiLanguage.translate("系统通知已被浏览器禁止，请在浏览器设置中允许")
        : granted
          ? uiLanguage.translate("已授权；勾选后仅在任务完成、失败或需要确认时提醒")
          : uiLanguage.translate("勾选时会请求系统通知权限")
}
{
  document.addEventListener("click", async (ev) => {
    const id = ev.target?.id
    if (id !== "data-backup" && id !== "cache-clean") return
    const button = ev.target
    const status = $("#maintenance-status")
    const label = button.textContent
    if (button.disabled) return
    button.disabled = true
    button.textContent =
      id === "data-backup" ? uiLanguage.translate("正在备份…") : uiLanguage.translate("正在清理…")
    if (status) status.textContent = ""
    try {
      if (id === "data-backup") {
        const result = await api("backupData")
        const text = uiLanguage
          .translate("备份完成：{0} · {1} 个文件 · {2}")
          .replace("{0}", result.path)
          .replace("{1}", String(result.files))
          .replace("{2}", updateBytes(result.bytes))
        if (status) status.textContent = text + (result.warnings?.length ? " " + result.warnings.join(" ") : "")
        toast(uiLanguage.translate(result.ok === false ? "备份完成，但有部分内容需要检查" : "备份完成"))
      } else {
        const result = await api("cleanupCache")
        const text = result.removed.length
          ? uiLanguage
              .translate("已清理 {0} 个缓存目录 · {1}")
              .replace("{0}", String(result.removed.length))
              .replace("{1}", updateBytes(result.bytes))
          : uiLanguage.translate("没有可清理的旧缓存")
        if (status) status.textContent = text
        toast(text)
      }
    } catch (err) {
      if (status) status.textContent = err.message
      toast(err.message)
    } finally {
      if (button.isConnected) {
        button.disabled = false
        button.textContent = label
      }
    }
  })
}
{
  document.addEventListener("change", async (ev) => {
    if (ev.target?.id !== "notify-toggle") return
    if (!("Notification" in window)) return
    if (ev.target.checked) {
      let permission = Notification.permission
      if (permission === "default") permission = await Notification.requestPermission()
      if (permission === "granted") {
        localStorage.setItem("rooms.notify", "1")
        toast(uiLanguage.translate("已开启系统通知"))
      } else {
        localStorage.setItem("rooms.notify", "0")
        toast(uiLanguage.translate("未获得系统通知权限，可在浏览器设置中允许"))
      }
    } else {
      localStorage.setItem("rooms.notify", "0")
    }
    syncNotifyToggle()
  })
}
let runbarSignature = ""
let runbarJobsSignature = ""
let queueSignature = ""
let budgetNoticeRun = ""
function formatBudgetNumber(n) {
  const value = Number(n) || 0
  if (value >= 1e6) return (value / 1e6).toFixed(1) + "M"
  if (value >= 1e3) return (value / 1e3).toFixed(1) + "k"
  return String(Math.round(value))
}
function budgetInfo() {
  const usage = d?.controls?.usage
  const settings = d?.controls?.settings
  if (!usage || !d?.run) return null
  const ratios = []
  if (settings?.calls > 0) ratios.push(usage.calls / settings.calls)
  if (settings?.tokens > 0) ratios.push(usage.tokens / settings.tokens)
  if (settings?.cost > 0 && !usage.unpriced) ratios.push(usage.cost / settings.cost)
  const parts = [
    uiLanguage.translate("调用") + " " + usage.calls + (settings?.calls ? "/" + settings.calls : ""),
  ]
  if (d.run.persistent) {
    if (d.run.maxAutoWakes > 0) ratios.push(d.run.usedWakes / d.run.maxAutoWakes)
    parts.unshift(
      uiLanguage.translate("持续模式") +
        " · " +
        uiLanguage.translate("安全调用") +
        " " +
        d.run.usedWakes +
        "/" +
        d.run.maxAutoWakes +
        " · " +
        uiLanguage.translate("自动恢复") +
        " " +
        Number(d.run.persistentRecoveries || 0) +
        "/20" +
        (d.run.persistentDeadlineAt
          ? " · " +
            uiLanguage.translate("持续至") +
            " " +
            new Date(d.run.persistentDeadlineAt).toLocaleString(uiLanguage.locale) +
            (persistentDeadlinePassed(d.run)
              ? (uiLanguage.locale === "en" ? " (" : "（") + uiLanguage.translate("已到期") + (uiLanguage.locale === "en" ? ")" : "）")
              : "")
          : ""),
    )
  }
  if (usage.tokens || settings?.tokens)
    parts.push(
      uiLanguage.translate("Token") +
        " " +
        formatBudgetNumber(usage.tokens) +
        (settings?.tokens ? "/" + formatBudgetNumber(settings.tokens) : ""),
    )
  if (usage.cost || settings?.cost)
    parts.push(
      uiLanguage.translate("费用估算") +
        " " +
        (usage.unpriced ? "部分未知" : usage.cost.toFixed(3)) +
        (settings?.cost && !usage.unpriced ? "/" + Number(settings.cost).toFixed(2) : ""),
    )
  if (usage.missing) parts.push(uiLanguage.translate("用量未知 {0} 次").replace("{0}", String(usage.missing)))
  if (usage.unpriced) parts.push(uiLanguage.translate("部分模型未设单价"))
  const ratio = ratios.length ? Math.min(1, Math.max(...ratios)) : null
  const tone = ratio !== null && ratio >= 0.9 ? "danger" : ratio !== null && ratio >= 0.7 ? "warn" : ""
  return { text: parts.join(" · "), ratio, tone }
}
function renderQueue() {
  const box = $("#queue")
  if (!box) return
  const messages = new Map((d?.messages || []).map((m) => [m.id, m]))
  const waitingJobs = new Map(
    (d?.jobs || [])
      .filter((job) => !job.started)
      .map((job) => [job.id, job]),
  )
  const isWaiting = (delivery) =>
    delivery.state === "queued" ||
    (["admitted", "unknown"].includes(delivery.state) && waitingJobs.has(delivery.id))
  const byMessage = new Map()
  for (const delivery of d?.deliveries || []) {
    if (!delivery.messageId) continue
    const list = byMessage.get(delivery.messageId) || []
    list.push(delivery)
    byMessage.set(delivery.messageId, list)
  }
  const items = []
  for (const [messageId, deliveries] of byMessage) {
    const message = messages.get(messageId)
    if (!message || message.senderKind !== "human") continue
    const queued = deliveries.filter(isWaiting)
    if (!queued.length) continue
    const active = deliveries.filter((item) => ["queued", "admitted", "unknown", "delivered"].includes(item.state))
    const allQueued = active.every(isWaiting)
    const who = [
      ...new Set(
        queued
          .map((item) => d.members.find((member) => member.id === item.memberId)?.name || "")
          .filter(Boolean),
      ),
    ]
    items.push({ messageId, text: message.text || "", count: queued.length, allQueued, who })
  }
  if (!items.length) {
    if (!box.hidden || box.innerHTML) {
      box.hidden = true
      box.innerHTML = ""
      pinFeedBottom()
    }
    queueSignature = ""
    return
  }
  const t = uiLanguage.translate
  const signature = [
    room,
    uiLanguage.locale || "",
    ...items.map((item) => item.messageId + ":" + item.count + ":" + item.allQueued + ":" + item.who.join(",") + ":" + item.text.length),
  ].join("|")
  if (signature === queueSignature && !box.hidden) return
  queueSignature = signature
  const queueTop = box.scrollTop
  box.hidden = false
  box.innerHTML =
    `<div class="queue-head"><strong>${esc(t("待发送消息"))}</strong><small>${esc(t("当前任务结束后自动发送；排队中可撤回并编辑"))}</small></div>` +
    items
      .map(
        (item) =>
          `<div class="queue-item"><span class="queue-text">${esc(item.text.replace(/\s+/g, " ").slice(0, 130) || "（附件）")}</span><small>${esc(item.who.join("、") || t("队列"))}</small>${
            item.allQueued
              ? `<button type="button" class="small plain" data-queue-recall="${esc(item.messageId)}">${esc(t("撤回并编辑"))}</button>`
              : `<span class="badge">${esc(t("等待处理"))}</span>`
          }</div>`,
      )
      .join("")
  if (queueTop) box.scrollTop = queueTop
  pinFeedBottom()
}
{
  const queue = $("#queue")
  if (queue)
    queue.addEventListener("click", async (ev) => {
      const id = ev.target.closest?.("[data-queue-recall]")?.dataset.queueRecall
      if (!id || !d) return
      const message = d.messages.find((item) => item.id === id)
      const waitingJobs = new Map(
        (d?.jobs || []).filter((job) => !job.started).map((job) => [job.id, job]),
      )
      const delivery = (d.deliveries || []).find(
        (item) =>
          item.messageId === id &&
          (item.state === "queued" || (["admitted", "unknown"].includes(item.state) && waitingJobs.has(item.id))),
      )
      const box = $("#input")
      if (
        box.value.trim() &&
        !window.confirm(uiLanguage.translate("输入框里已有草稿，要把撤回的消息追加在后面吗？"))
      )
        return
      const ok = await act("recallMessage", { messageId: id })
      if (!ok || !message) return
      const text = message.text || ""
      box.value = box.value.trim() ? box.value.trimEnd() + "\n\n" + text : text
      const options = [...$("#target").options].map((option) => option.value)
      const targets = Array.isArray(message.targets) ? message.targets : []
      if (targets.length > 1 && options.includes("all")) $("#target").value = "all"
      else if (targets.length === 1 && options.includes(targets[0])) $("#target").value = targets[0]
      else if (delivery?.memberId && options.includes(delivery.memberId)) $("#target").value = delivery.memberId
      saveDraftLater()
      inputFitLength = -1
      queueInputFit()
      hint()
      box.focus()
      toast(uiLanguage.translate("已撤回并放回输入框，可修改后重新发送"))
    })
}
function wakeTopUpFor(run) {
  if (run?.persistent) return 1000
  const setting = Number(d?.controls?.settings?.wakeBudget ?? 0)
  return Number.isInteger(setting) && setting >= 30 ? Math.min(1000, setting) : 100
}
function persistentDeadlinePassed(run) {
  return !!(run?.persistent && run.persistentDeadlineAt && Date.now() >= run.persistentDeadlineAt)
}
function friendlyErrorText(message) {
  const raw = String(message || "").trim()
  const rules = [
    [/timeout|超时|timed out|ETIMEDOUT/i, "等待响应超时", "可能是网络较慢、代理不稳定或模型服务繁忙；已成功的岗位不会重跑，可稍后恢复。"],
    [/budget|预算|额度|quota|limit|上限|429|rate.?limit|too many requests/i, "请求受限或额度不足", "检查模型额度、代理或运行预算（Token/调用次数）后再恢复，已成功岗位会保留。"],
    [/login|unauthor|401|403|登录|认证|凭据/i, "模型工具未登录或凭据失效", "打开对应工具重新登录，或在会话与模型里换一个可用模型后重试。"],
    [/proxy|网络|connection|ECONN|ENOTFOUND|fetch failed|TLS|socket/i, "网络或代理连接失败", "检查系统代理与网络后重试；本地回环地址会自动绕过代理。"],
    [/permission|EACCES|EPERM|权限|拒绝访问/i, "目录或文件权限不足", "检查项目目录写权限、关闭占用文件的程序，或更换项目目录。"],
    [/ENOSPC|磁盘|空间不足/i, "磁盘空间不足", "清理磁盘或更换项目目录后再恢复。"],
    [/not found|ENOENT|不存在|missing|未找到/i, "所需文件或程序不存在", "确认项目目录、工具路径和文件名存在后重试。"],
    [/EADDRINUSE|端口|43721/i, "本地端口被占用", "可能已有 Rooms 在运行，请切换到已打开的窗口。"],
  ]
  const hit = rules.find(([pattern]) => pattern.test(raw))
  return hit ? { title: hit[1], hint: uiLanguage.translate(hit[2]) } : { title: raw || "操作未完成", hint: "" }
}
function jobActivity(job) {
  const t = uiLanguage.translate
  const raw = String(job.preview || "").trim()
  if (!raw) return t("等待模型响应")
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1] || ""
  if (/^思考中/.test(raw)) return t("正在思考")
  if (/^请求受限/.test(raw)) return t("等待自动重试")
  if (/^工具\s*/.test(last)) return t("使用工具") + " · " + last.replace(/^工具\s*/, "").slice(0, 70)
  return last.slice(0, 80)
}
function runbarInfo() {
  const t = uiLanguage.translate
  const c = d?.clarification
  const run = d?.run
  const jobs = (d?.jobs || []).filter((job) => job.started)
  const since = jobs.length ? Math.min(...jobs.map((job) => job.started)) : run?.createdAt
  if (c) {
    if (c.status === "summary")
      return {
        kind: "clarify",
        tone: "wait",
        title: t("主策正在整理需求复述") + "…",
        detail: t("确认前不会开始执行"),
        since: c.updatedAt,
        action: "clarify",
      }
    if (c.status === "confirm")
      return {
        kind: "clarify",
        tone: "wait",
        title: t("等待你审核需求复述"),
        detail: t("确认后才会开始执行"),
        since: c.updatedAt,
        action: "clarify",
      }
    if (c.status === "summary_failed")
      return {
        kind: "clarify",
        tone: "warn",
        title: t("需求复述没有生成成功"),
        detail: t("请在上方卡片重试或修改答案"),
        since: c.updatedAt,
        action: "clarify",
      }
    const total = c.questions?.length || 0
    const current = Math.min(total, (Number(c.current) || 0) + 1)
    return {
      kind: "clarify",
      tone: "wait",
      title: t("需求澄清") + " · " + t("第 {0} / {1} 题").replace("{0}", String(current)).replace("{1}", String(total)),
      detail: t("请在上方卡片选择或填写你的想法"),
      since: c.createdAt || c.updatedAt,
      action: "clarify",
    }
  }
  if (d?.flow?.waiting) {
    const step = d.flow.spec?.steps?.[d.flow.idx]
    return {
      kind: "gate",
      tone: "wait",
      title: t("等待你确认") + (step ? " · " + step.name : ""),
      detail: t("查看交付并决定下一步"),
      action: "gate",
    }
  }
  if (run?.state === "paused") {
    const p = d.pause
    const pauseKind = p?.kind || ""
    const rawDetail = p?.detail || ""
    const member = p?.member ? d?.members?.find((item) => item.id === p.member) : null
    const memberName = member?.name || ""
    const detailText = memberName && rawDetail.startsWith(memberName + " · ") ? rawDetail.slice(memberName.length + 3) : rawDetail
    const friendly = ["timeout", "call_failed", "budget", "summary_failed"].includes(pauseKind)
      ? friendlyErrorText(detailText || p?.title || "")
      : { hint: "" }
    const deadline = persistentDeadlinePassed(run)
    if (deadline) {
      return {
        kind: "pause",
        tone: "bad",
        title: t("持续模式已达最长运行时间"),
        detail: t("已到最长运行时间，请结束本轮并重新启动"),
        raw: rawDetail,
        member: p?.member || null,
        memberName,
        manual: false,
        pauseKind,
        deadline: true,
        topUp: 0,
        since: run.updatedAt,
        action: "pause",
      }
    }
    return {
      kind: "pause",
      tone: "bad",
      title: p?.title ? t(p.title) : t("流程已暂停"),
      detail: friendly.hint || t(detailText),
      raw: rawDetail,
      member: p?.member || null,
      memberName,
      manual: pauseKind === "manual",
      pauseKind,
      deadline: false,
      topUp: run.usedWakes >= run.maxAutoWakes ? wakeTopUpFor(run) : 0,
      since: run.updatedAt,
      action: "pause",
    }
  }
  if (run?.state === "running" || jobs.length) {
    const steps = d?.flow?.spec?.steps || []
    const idx = d?.flow?.idx ?? 0
    const step = steps[idx]
    const title =
      d?.flow && step
        ? t("第 {0} / {1} 步").replace("{0}", String(idx + 1)).replace("{1}", String(steps.length)) + " · " + step.name
        : t("正在工作")
    const details = jobs.map((job) => {
      const updatedAt = job.updatedAt || job.started || 0
      const quiet = !!updatedAt && Date.now() - updatedAt > 30000
      return {
        id: job.id || job.member + ":" + updatedAt,
        name: name(job.member),
        text: jobActivity(job),
        quiet,
        seconds: quiet ? Math.round((Date.now() - updatedAt) / 1000) : 0,
        at: updatedAt,
      }
    })
    return {
      kind: "run",
      tone: "run",
      title,
      detail: jobs.length ? "" : t("等待下一步调度"),
      jobs: details,
      since,
    }
  }
  return null
}
function copyDiagnostics() {
  const lines = [`Rooms 诊断信息`, `房间：${d?.room?.name || ""}`, `状态：${d?.run?.state || "idle"}`]
  if (d?.flow) lines.push(`流程步骤：${(d.flow.idx ?? 0) + 1} / ${d.flow.spec?.steps?.length || 0}`)
  if (d?.run?.state === "paused" && d?.pause)
    lines.push(`暂停：${d.pause.title}${d.pause.detail ? " · " + d.pause.detail : ""}`)
  if (d?.clarification)
    lines.push(
      `需求澄清：${d.clarification.status}${d.clarification.error ? " · " + d.clarification.error : ""}`,
    )
  for (const job of d?.jobs || []) {
    if (!job.started) continue
    const member = d.members.find((m) => m.id === job.member)
    lines.push(`岗位 ${member?.name || job.member}：${String(job.preview || "等待模型响应").replace(/\s+/g, " ").slice(0, 260)}`)
  }
  for (const message of (d?.messages || []).filter((m) => m.senderKind === "system").slice(-6))
    lines.push(`记录：${String(message.text || "").replace(/\s+/g, " ").slice(0, 240)}`)
  const text = lines.join("\n")
  if (navigator.clipboard?.writeText)
    navigator.clipboard
      .writeText(text)
      .then(() => toast(uiLanguage.translate("已复制脱敏诊断信息")))
      .catch(() => toast(text))
  else toast(text)
}
function runbarJobHtml(job, t) {
  const quiet = job.quiet
    ? ` · <span data-quiet-since="${job.at || 0}">${esc(t("已 {0} 秒无新输出").replace("{0}", String(job.seconds)))}</span>`
    : ""
  return `<span class="runbar-job${job.quiet ? " quiet" : ""}" data-job-id="${esc(job.id)}"><b>${esc(job.name)}</b> <span data-job-text>${esc(job.text)}</span>${quiet}</span>`
}
function syncRunbarJobs(box, jobs, t) {
  let host = box.querySelector(".runbar-jobs")
  if (!jobs.length) {
    host?.remove()
    return
  }
  if (!host) {
    host = document.createElement("div")
    host.className = "runbar-jobs"
    box.append(host)
  }
  const previous = new Map([...host.children].map((node) => [node.dataset.jobId || "", node]))
  const template = document.createElement("template")
  const nextNodes = []
  for (const job of jobs) {
    const key = String(job.id)
    let node = previous.get(key)
    const quietSince = job.quiet ? String(job.at || 0) : ""
    const existingQuiet = node?.querySelector("[data-quiet-since]")?.getAttribute("data-quiet-since") || ""
    if (node && node.classList.contains("quiet") === !!job.quiet && existingQuiet === quietSince) {
      const nameEl = node.querySelector("b")
      const textEl = node.querySelector("[data-job-text]")
      if (nameEl && nameEl.textContent !== job.name) nameEl.textContent = job.name
      if (textEl && textEl.textContent !== job.text) textEl.textContent = job.text
    } else {
      node?.remove()
      template.innerHTML = runbarJobHtml(job, t)
      node = template.content.firstElementChild
    }
    if (node) nextNodes.push(node)
  }
  const keep = new Set(nextNodes)
  for (const node of previous.values()) if (!keep.has(node)) node.remove()
  for (let i = 0; i < nextNodes.length; i++) {
    const node = nextNodes[i]
    if (host.children[i] !== node) host.insertBefore(node, host.children[i] || null)
  }
}
function renderRunbar() {
  const box = $("#runbar")
  if (!box) return
  const info = runbarInfo()
  if (!info) {
    if (!box.hidden || box.innerHTML) {
      box.hidden = true
      box.innerHTML = ""
      pinFeedBottom()
    }
    const announcer = $("#runbar-status")
    if (announcer && announcer.textContent) {
      announcer.textContent = ""
      announcer.dataset.text = ""
    }
    runbarSignature = ""
    runbarJobsSignature = ""
    return
  }
  const t = uiLanguage.translate
  const budget = budgetInfo()
  const jobsSig = (info.jobs || [])
    .map((job) => `${job.id}:${job.name}:${job.text}:${job.quiet ? "q" : "a"}:${job.at || 0}`)
    .join("|")
  const sig = [
    room,
    info.kind,
    info.tone || "",
    info.title,
    info.detail,
    info.raw || "",
    info.deadline || "",
    info.topUp || "",
    info.pauseKind || "",
    info.memberName || "",
    info.since || 0,
    budget?.text || "",
    budget?.tone || "",
    budget?.ratio ?? "",
    uiLanguage.locale || "",
  ].join("~")
  if (sig !== runbarSignature || box.hidden || !box.querySelector(".runbar-main")) {
    runbarSignature = sig
    box.hidden = false
    box.className = "runbar " + (info.tone || "")
    const elapsedLabel = info.kind === "clarify" ? t("已等待") : info.kind === "pause" ? t("已暂停") : t("已用时")
    const elapsed = info.since
      ? `<span class="runbar-elapsed"> · ${esc(elapsedLabel)} <span data-since="${info.since}">${esc(clarifyElapsed(info.since))}</span></span>`
      : ""
    const jobs =
      info.jobs && info.jobs.length
        ? `<div class="runbar-jobs">${info.jobs.map((job) => runbarJobHtml(job, t)).join("")}</div>`
        : ""
    let actions = ""
    if (info.kind === "gate") actions = btn("gate", t("查看交付"), "", "small")
    else if (info.kind === "clarify")
      actions = '<button type="button" class="small" data-runbar="clarify">' + esc(t("去回答")) + "</button>"
    else if (info.kind === "pause") {
      const failedMember = info.member && !info.manual && d?.members?.some((member) => member.id === info.member)
      const resumeLabel = info.deadline
        ? t("开始新一轮")
        : info.topUp
          ? t("追加 {0} 次并恢复").replace("{0}", String(info.topUp))
          : info.manual
            ? t("恢复")
            : t("只重试未完成岗位")
      const primary = info.deadline
        ? btn("restartRun", resumeLabel, "", "small")
        : btn("resume", resumeLabel, "", "small")
      actions =
        (failedMember && !info.deadline
          ? primary +
            '<button type="button" class="small plain" data-runbar="retry-model">' +
            esc(t("换模型后重试")) +
            "</button>"
          : primary) +
        btn("controls", t("运行设置"), "", "small plain") +
        '<button type="button" class="small plain" data-runbar="diagnose">' +
        esc(t("复制诊断")) +
        "</button>"
    }
    const rawOpen = !!box.querySelector(".runbar-raw")?.open
    const raw =
      info.raw && info.raw !== info.detail
        ? `<details class="runbar-raw"${rawOpen ? " open" : ""}><summary>${esc(t("原始信息"))}</summary><pre>${esc(info.raw)}</pre></details>`
        : ""
    const budgetHtml = budget
      ? `<div class="runbar-budget ${budget.tone || ""}"><span>${esc(budget.text)}</span>${
          budget.ratio !== null
            ? `<span class="runbar-budget-bar" role="progressbar" aria-label="${esc(t("本轮预算使用比例"))}" aria-valuetext="${Math.round(budget.ratio * 100)}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(budget.ratio * 100)}"><i></i></span><b>${Math.round(budget.ratio * 100)}%</b>`
            : ""
        }</div>`
      : ""
    box.innerHTML = `<div class="runbar-main"><span class="runbar-dot"></span><div class="runbar-text"><strong>${esc(info.title)}</strong>
    <small>${info.memberName ? `<span translate="no">${esc(info.memberName)}</span> · ` : ""}${esc(info.detail)}${info.detail && elapsed ? " ·" : ""}${elapsed}</small>${budgetHtml}${raw}</div><div class="runbar-actions">${actions}</div></div>${jobs}`
    runbarJobsSignature = jobsSig
    const announcer = $("#runbar-status")
    if (announcer) {
      const spoken = [info.title, info.memberName, info.detail].filter(Boolean).join(" · ")
      if (announcer.dataset.text !== spoken) {
        announcer.dataset.text = spoken
        announcer.textContent = spoken
      }
    }
    if (budget?.ratio !== null && budget?.ratio !== undefined) {
      const fill = box.querySelector(".runbar-budget-bar i")
      if (fill) fill.style.width = Math.round(budget.ratio * 100) + "%"
    }
    if (budget?.ratio !== null && budget?.ratio >= 0.9 && d?.run?.id && budgetNoticeRun !== d.run.id) {
      budgetNoticeRun = d.run.id
      toast(
        uiLanguage.translate("本轮预算已使用 {0}%，请留意剩余额度").replace("{0}", String(Math.round(budget.ratio * 100))),
      )
    }
    pinFeedBottom()
    return
  }
  if (jobsSig !== runbarJobsSignature) {
    syncRunbarJobs(box, info.jobs || [], t)
    runbarJobsSignature = jobsSig
    pinFeedBottom()
  }
}
{
  const runbar = $("#runbar")
  if (runbar)
    runbar.addEventListener("click", (ev) => {
      const action = ev.target.closest?.("[data-runbar]")?.dataset.runbar
      if (action === "clarify") $("#clarify")?.scrollIntoView({ block: "nearest", behavior: "smooth" })
      else if (action === "diagnose") copyDiagnostics()
      else if (action === "retry-model") {
        const failed = d?.members?.find((member) => member.id === d.pause?.member)
        if (!failed) {
          toast(uiLanguage.translate("未找到失败岗位，请先在会话与模型里调整"))
          return
        }
        modal(
          uiLanguage.translate("换模型并重试") + " · " + name(failed.id),
          `<div id="retry-model-box">${selectionHTML(failed.agent.runtime, failed.model || "", failed.effort || "", !!failed.login)}</div>
          <p>${esc(uiLanguage.translate("保存模型后只重试未完成岗位，已成功的成果会保留。"))}</p>${(() => {
            const r = d?.run
            const add = r && r.usedWakes >= r.maxAutoWakes ? wakeTopUpFor(r) : 0
            return add
              ? `<p>${esc(uiLanguage.translate("当前已达到调用上限，恢复时将追加 {0} 次调用。").replace("{0}", String(add)))}</p>`
              : ""
          })()}<footer><button type="button" class="muted" data-do="dismiss">${esc(uiLanguage.translate("取消"))}</button><button type="button" class="primary" id="retry-model-go">${esc(uiLanguage.translate("保存并重试"))}</button></footer>`,
        )
        const go = $("#retry-model-go")
        if (go)
          go.onclick = async () => {
            if (persistentDeadlinePassed(d?.run)) {
              toast(uiLanguage.translate("已到最长运行时间，请结束本轮并重新启动"))
              return
            }
            const run = d?.run
            const add = run && run.usedWakes >= run.maxAutoWakes ? wakeTopUpFor(run) : 0
            if (
              add &&
              !window.confirm(
                uiLanguage.translate("当前已达到调用上限，确认追加 {0} 次调用并重试未完成岗位？").replace("{0}", String(add)),
              )
            )
              return
            const box = $("#retry-model-box")
            const model = box?.querySelector("[name=model]")?.value.trim() || ""
            const effort = box?.querySelector("[name=effort]")?.value || ""
            const saved = await act("models", {
              updates: [
                {
                  member: failed.id,
                  model,
                  effort,
                  previousModel: failed.model || "",
                  previousEffort: failed.effort || "",
                },
              ],
            })
            if (!saved) return
            if (await act("resume")) toast(uiLanguage.translate("已保存模型并只重试未完成岗位"))
          }
      }
    })
}
function findRoom() {
  closeSides()
  modal("搜索房间", `<div id="room-search"><input type="search" autocomplete="off" aria-label="搜索房间" placeholder="输入房间名称…" />
    <div id="room-results"></div><small>↑ ↓ 选择　 Enter 打开　 Esc 关闭</small></div>`)
  const field = $("#room-search input"), list = $("#room-results")
  let index = 0
  const draw = () => {
    const term = field.value.trim().toLocaleLowerCase()
    const matches = data.rooms.filter((r) => !r.archivedAt && (r.name === "协作大厅" ? uiLanguage.translate(r.name) : r.name).toLocaleLowerCase().includes(term))
      .sort((a, b) => b.pending - a.pending || Number(b.active) - Number(a.active))
    index = 0
    list.innerHTML = matches.map((r, i) => btn("switch", icon("hash",16) +
      `<span translate="no">${esc(r.name === "协作大厅" ? uiLanguage.translate(r.name) : r.name)}</span>` +
      (r.pending ? `<em>${r.pending}</em>` : r.active ? '<i class="dot"></i>' : ""),
      r.id, i ? "" : "chosen")).join("") || "<p>没有匹配的房间</p>"
    list.scrollTop = 0
  }
  field.oninput = draw
  field.onkeydown = (ev) => {
    const entries = list.children
    if (!list.querySelector("button") || ev.isComposing) return
    if (ev.key === "Enter") { ev.preventDefault(); entries[index].click(); return }
    if (!["ArrowUp", "ArrowDown"].includes(ev.key)) return
    ev.preventDefault()
    entries[index].classList.remove("chosen")
    index = (index + (ev.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length
    entries[index].classList.add("chosen")
    entries[index].scrollIntoView({ block: "nearest" })
  }
  list.onclick = (ev) => { if (ev.target.closest("button")) $("#modal").close() }
  draw()
  field.focus()
}
function openSettings(page = "general") {
  modal(
    "设置与连接",
    `<div class="pref-nav"><button data-pref="general">常规</button><button data-pref="tools">工具与连接</button><button data-pref="api">API 接入</button></div>
    <section data-page="general"><label class="language-setting">界面语言 / Language<select id="ui-language">
          <option value="system">跟随系统 / System</option>
          <option value="zh-CN">简体中文</option><option value="en">English</option>
        </select></label><label class="notify-setting"><span>任务完成、失败或需要确认时发送系统通知</span><input type="checkbox" id="notify-toggle"></label><small id="notify-status" class="notify-status"></small><section id="updates" aria-live="polite"></section><section id="maintenance" class="maintenance"><h3>数据与维护</h3><p>备份 Rooms 数据目录与默认 projects 文件夹到本地，不会上传到网络；外部路径的项目请自行备份。</p><div class="maintenance-actions"><button type="button" class="small" id="data-backup">备份当前数据</button><button type="button" class="small plain" id="cache-clean">清理旧更新缓存</button></div><small id="maintenance-status" role="status"></small></section></section><section data-page="tools"><p>使用本机安装的工具或下方直接接入的 API。检测到程序仅表示可启动，账户和模型连接在实际发消息时验证。</p><div id="settings-tools">` +
      settingsToolsHTML() +
      `</div></section><div data-page="api" id="api-settings">` +
      apiSettingsHTML() +
      "</div>",
  )
  const selectPage = (name) => {
    for (const el of document.querySelectorAll("#dialog [data-page]")) el.hidden = el.dataset.page !== name
    for (const el of document.querySelectorAll("#dialog [data-pref]")) el.setAttribute("aria-pressed", String(el.dataset.pref === name))
    $("#modal").scrollTop = 0
  }
  for (const el of document.querySelectorAll("#dialog [data-pref]")) el.onclick = () => selectPage(el.dataset.pref)
  selectPage(page)
  $("#ui-language").value = uiLanguage.preference
  renderUpdates()
  void updateRequest("updateStatus")
  startUpdatePoll()
  if (typeof syncNotifyToggle === "function") syncNotifyToggle()
  bindApiSettings()
}
function bindApiSettings() {
  const root = $("#api-settings")
  const form = $("#api-form")
  if (!root || !form) return
  const providers = data.api?.providers || []
  const status = $("#api-status")
  const modelsBox = $("#api-models")
  const fetchButton = form.querySelector('[data-api-action="fetch"]')
  let fetchedModels = null
  let fetching = false,
    fetchTimer = 0,
    fetchStart = 0
  const setStatus = (text, kind = "") => {
    status.textContent = text
    status.className = kind
  }
  const stopFetchTimer = () => {
    if (fetchTimer) {
      clearInterval(fetchTimer)
      fetchTimer = 0
    }
  }
  const showModels = (models) => {
    fetchedModels = Array.isArray(models) && models.length ? models : null
    modelsBox.hidden = !fetchedModels
    modelsBox.innerHTML = fetchedModels
      ? `<strong>已获取 ${fetchedModels.length} 个模型（保存后在成员模型下拉中选择）</strong><div class="api-model-tags">${fetchedModels
          .slice(0, 80)
          .map((m) => `<span>${esc(m)}</span>`)
          .join("")}${fetchedModels.length > 80 ? `<span>…等 ${fetchedModels.length} 个</span>` : ""}</div>`
      : ""
  }
  const busy = (on) => {
    for (const b of form.querySelectorAll("button")) b.disabled = on && !(fetching && b === fetchButton)
  }
  const refreshBlock = () => {
    const toolsBox = $("#settings-tools")
    if (toolsBox) toolsBox.innerHTML = settingsToolsHTML()
    root.innerHTML = apiSettingsHTML()
    bindApiSettings()
  }
  const fill = (p) => {
    form.elements.id.value = p?.id || ""
    form.elements.preset.value = "custom"
    form.elements.name.value = p?.name || ""
    form.elements.protocol.value = p?.protocol || "openai"
    form.elements.baseUrl.value = p?.baseUrl || ""
    form.elements.apiKey.value = ""
    form.elements.apiKey.disabled = false
    form.elements.apiKey.placeholder = p?.hasKey ? "留空表示保留已保存的密钥（" + p.keyHint + "）" : "sk-...（本地服务可留空）"
    form.elements.clearKey.checked = false
    $("#api-clear-row").hidden = !p?.hasKey
    form.querySelector('[data-api-action="cancel"]').hidden = !p
    showModels(p?.models || [])
    setStatus(p ? "正在编辑「" + p.name + "」；密钥留空表示不修改。" : "")
    form.scrollIntoView({ block: "nearest" })
  }
  const payload = () => {
    const body = {
      name: form.elements.name.value.trim(),
      protocol: form.elements.protocol.value,
      baseUrl: form.elements.baseUrl.value.trim(),
      apiKey: form.elements.apiKey.value.trim(),
    }
    if (form.elements.id.value) body.id = form.elements.id.value
    if (form.elements.clearKey.checked) body.clearKey = true
    return body
  }
  form.elements.preset.onchange = () => {
    const preset = apiPresets.find((p) => p.key === form.elements.preset.value)
    if (!preset || preset.key === "custom" || form.elements.id.value) return
    form.elements.name.value = preset.name
    form.elements.protocol.value = preset.protocol
    form.elements.baseUrl.value = preset.baseUrl
    setStatus("已填入 " + preset.label + " 预设，请补充 API Key。")
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (fetching) {
      setStatus("正在取消获取模型列表…")
      void api("stopCheck").catch(() => {})
      return
    }
    const body = payload()
    if (!body.name) return setStatus("请填写 API 名称", "err")
    if (!body.baseUrl) return setStatus("请填写 API 地址", "err")
    fetching = true
    fetchStart = Date.now()
    busy(true)
    stopFetchTimer()
    fetchTimer = setInterval(() => {
      if (fetching) setStatus(uiLanguage.translate("正在获取模型列表…") + " " + clarifyElapsed(fetchStart))
    }, 1000)
    if (fetchButton) {
      fetchButton.textContent = uiLanguage.translate("取消获取")
      fetchButton.disabled = false
    }
    setStatus(uiLanguage.translate("正在获取模型列表…") + " 0:00")
    let saved = false
    try {
      const result = await api("apiFetchModels", {
        protocol: body.protocol,
        baseUrl: body.baseUrl,
        apiKey: body.apiKey,
        providerId: form.elements.id.value || undefined,
      })
      showModels(result.models)
      setStatus("已获取 " + result.models.length + " 个模型，正在保存…")
      const next = await api("apiSaveProvider", { provider: { ...body, models: result.models } })
      render(next)
      toast("API 接入已保存")
      saved = true
    } catch (err) {
      setStatus(err.message, "err")
    } finally {
      fetching = false
      stopFetchTimer()
      if (fetchButton && fetchButton.isConnected) {
        fetchButton.textContent = uiLanguage.translate("保存并获取模型")
        fetchButton.disabled = false
      }
      busy(false)
      if (saved) refreshBlock()
    }
  }
  form.querySelector('[data-api-action="save"]').onclick = async () => {
    const body = payload()
    if (!body.name) return setStatus("请填写 API 名称", "err")
    if (!body.baseUrl) return setStatus("请填写 API 地址", "err")
    busy(true)
    setStatus("正在保存…")
    try {
      const provider = { ...body }
      if (fetchedModels) provider.models = fetchedModels
      const next = await api("apiSaveProvider", { provider })
      render(next)
      toast("API 接入已保存")
      refreshBlock()
    } catch (err) {
      setStatus(err.message, "err")
      busy(false)
    }
  }
  form.querySelector('[data-api-action="cancel"]').onclick = () => fill(null)
  for (const b of root.querySelectorAll("[data-api-edit]"))
    b.onclick = () => fill(providers.find((p) => p.id === b.dataset.apiEdit))
  let pendingDelete = ""
  for (const b of root.querySelectorAll("[data-api-del]"))
    b.onclick = async () => {
      const p = providers.find((x) => x.id === b.dataset.apiDel)
      if (!p) return
      if (pendingDelete !== p.id) {
        pendingDelete = p.id
        b.dataset.label = b.textContent
        b.textContent = "再点一次确认删除"
        setTimeout(() => {
          if (b.isConnected) b.textContent = b.dataset.label || "删除"
          if (pendingDelete === p.id) pendingDelete = ""
        }, 3500)
        return
      }
      pendingDelete = ""
      b.disabled = true
      try {
        const next = await api("apiDeleteProvider", { id: p.id })
        render(next)
        toast("已删除 API 接入")
        refreshBlock()
      } catch (err) {
        b.disabled = false
        toast(err.message)
      }
    }
}
function enhanceDirectoryFields(root) {
  if (!root) return
  for (const input of root.querySelectorAll('input[name="directory"]')) {
    if (input.dataset.pickdir) continue
    input.dataset.pickdir = "1"
    if (input.closest(".dir-row")) continue
    const row = document.createElement("span")
    row.className = "dir-row"
    input.parentNode.insertBefore(row, input)
    row.appendChild(input)
    const button = document.createElement("button")
    button.type = "button"
    button.className = "pick-dir"
    button.title = "浏览并选择文件夹"
    button.setAttribute("aria-label", "浏览并选择文件夹")
    button.innerHTML = icon("folder", 14) + "<span>浏览</span>"
    if (input.disabled) {
      button.disabled = true
      button.title = "当前运行期间不可更改"
    }
    button.addEventListener("click", () => openDirectoryPicker(input))
    row.appendChild(button)
  }
}
function openDirectoryPicker(target) {
  const existing = document.getElementById("dirpicker")
  if (existing) {
    try {
      existing.close()
    } catch {}
    existing.remove()
  }
  const dlg = document.createElement("dialog")
  dlg.id = "dirpicker"
  dlg.innerHTML = `<div class="dir-body">
    <div class="row"><h2>选择文件夹</h2><button type="button" class="small" data-dirclose aria-label="关闭">${icon("close")}</button></div>
    <div class="dir-nav"><button type="button" data-dirup title="上一级" aria-label="上一级">${icon("up", 14)}</button><input class="dir-path" aria-label="文件夹路径" spellcheck="false" autocomplete="off"><button type="button" data-dirgo>前往</button></div>
    <div class="dir-drives"></div>
    <div class="dir-list" role="listbox" aria-label="文件夹"></div>
    <div class="dir-status"></div>
    <footer><button type="button" class="muted" data-dirclose>取消</button><button type="button" class="primary" data-dirpick>选择此文件夹</button></footer>
  </div>`
  document.body.appendChild(dlg)
  const part = (sel) => dlg.querySelector(sel)
  const listEl = part(".dir-list"),
    pathEl = part(".dir-path"),
    drivesEl = part(".dir-drives"),
    statusEl = part(".dir-status"),
    upButton = part("[data-dirup]")
  let current = (target?.value || "").trim() || (d?.directory || data?.workspace || "")
  let parent = null
  let loadSeq = 0
  dlg.showModal()
  const close = () => dlg.close()
  part("[data-dirpick]").onclick = () => {
    if (!current) return
    if (target) {
      target.value = current
      target.dispatchEvent(new Event("input", { bubbles: true }))
      target.dispatchEvent(new Event("change", { bubbles: true }))
    }
    close()
  }
  for (const b of dlg.querySelectorAll("[data-dirclose]")) b.onclick = close
  upButton.onclick = () => parent && load(parent)
  const go = () => load(pathEl.value.trim())
  part("[data-dirgo]").onclick = go
  pathEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault()
      go()
    }
  })
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault()
    close()
  })
  dlg.addEventListener("close", () => dlg.remove())
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) close()
  })
  async function load(path) {
    const seq = ++loadSeq
    statusEl.textContent = "读取中…"
    try {
      const res = await api("browseDirectory", { path })
      if (!dlg.isConnected || seq !== loadSeq) return
      current = res.path
      parent = res.parent
      pathEl.value = res.path
      upButton.disabled = !res.parent
      drivesEl.innerHTML = ""
      for (const drive of res.drives || []) {
        const b = document.createElement("button")
        b.type = "button"
        b.className = "dir-drive"
        b.textContent = drive.name
        b.title = drive.path
        b.onclick = () => load(drive.path)
        drivesEl.appendChild(b)
      }
      drivesEl.hidden = !drivesEl.childElementCount
      listEl.innerHTML = ""
      if (!res.dirs.length) listEl.innerHTML = `<div class="dir-empty">此文件夹下没有子文件夹</div>`
      for (const entry of res.dirs) {
        const b = document.createElement("button")
        b.type = "button"
        b.className = "dir-item"
        b.title = entry.path
        b.setAttribute("role", "option")
        b.innerHTML = `${icon("folder", 16)}<span></span>`
        b.querySelector("span").textContent = entry.name
        b.onclick = () => load(entry.path)
        listEl.appendChild(b)
      }
      statusEl.textContent =
        (res.dirs.length ? `共 ${res.dirs.length} 个子文件夹` : "没有子文件夹") +
        (res.hidden ? `（另有 ${res.hidden} 个未显示）` : "") +
        " · 单击文件夹进入"
    } catch (err) {
      if (!dlg.isConnected || seq !== loadSeq) return
      statusEl.textContent = err.message || "无法读取此目录"
    }
  }
  load(current)
}
function attachGoalDrop(form, textarea) {
  if (!form || !textarea || form.dataset.dropfiles) return
  form.dataset.dropfiles = "1"
  const tip = document.createElement("div")
  tip.className = "goal-drop-tip"
  tip.textContent = "也可以把参考文件拖到这里，上传后自动把文件路径写入目标"
  textarea.insertAdjacentElement("afterend", tip)
  let depth = 0,
    uploading = false
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files")
  const resetDrag = () => {
    depth = 0
    form.classList.remove("dragging-file")
  }
  form.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth++
    form.classList.add("dragging-file")
  })
  form.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = "copy"
    form.classList.add("dragging-file")
  })
  form.addEventListener("dragleave", () => {
    if (--depth <= 0) resetDrag()
  })
  for (const entry of [...dragResetHandlers]) if (!entry.element.isConnected) dragResetHandlers.delete(entry)
  dragResetHandlers.add({ element: form, reset: resetDrag })
  form.addEventListener("drop", async (e) => {
    const files = [...(e.dataTransfer?.files || [])]
    if (!files.length) return
    e.preventDefault()
    e.stopPropagation()
    depth = 0
    form.classList.remove("dragging-file")
    if (!d || d.room.archivedAt) return toast("房间已归档，无法上传附件")
    if (uploading) return toast("正在上传，请稍候")
    uploading = true
    const list = []
    const submit = form.querySelector('button[type="submit"]')
    if (submit) submit.disabled = true
    tip.classList.add("uploading")
    tip.textContent = `正在上传 ${files.length} 个文件…`
    try {
      await uploadFiles(files, room, list)
    } finally {
      uploading = false
      if (submit && form.isConnected) submit.disabled = false
      tip.classList.remove("uploading")
    }
    if (!form.isConnected) return
    if (!list.length) {
      tip.textContent = "没有文件上传成功，请重试"
      return
    }
    const lines = list.map((f) => `[附件] ${f.name}：${f.path}（${f.size} 字节）`)
    const currentText = textarea.value.trimEnd()
    let next = [currentText, lines.join("\n")].filter(Boolean).join("\n\n")
    const max = textarea.maxLength > 0 ? textarea.maxLength : 64000
    if (next.length > max) {
      const allowed = max - currentText.length - 2
      if (allowed < 16) {
        toast("当前目标已接近长度上限，无法附加文件路径")
        tip.textContent = "目标过长，未写入附件路径"
        return
      }
      next = [currentText, lines.join("\n").slice(0, allowed)].filter(Boolean).join("\n\n")
    }
    textarea.value = next
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    textarea.scrollTop = textarea.scrollHeight
    tip.classList.add("done")
    tip.textContent = `已附加 ${list.length} 个文件：${list.map((f) => f.name).join("、")}（路径已写入目标）`
  })
}
const input = (label, n, value = "", placeholder = "", required = true) =>
  `<label>${label}<input name="${n}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required ? "required" : ""}></label>`
const form = (op, body, label) =>
  `<form data-op="${op}">${body}<footer>${btn("dismiss", "取消", "", "muted")}<button class="primary" type="submit">${label}</button></footer></form>`
const runtimeOptions = () =>
  data.tools
    .map(
      (t) => `<option value="${t.runtime}" ${t.path ? "" : "disabled"}>${t.name}${t.path ? "" : "（未找到）"}</option>`,
    )
    .join("")
function chooseMode() {
  modal(
    d.lean ? "选择主策" : "协作方式",
    (d.lean
      ? "<p>主策只在启动时规划和手动点名时参与。组长负责整理交付简报。</p>"
      : (active().length > 1 ? btn("leanPicker", icon("spark", 16) + " 启用精简协作", "", "primary") : "") +
        "<p>传统管理模式下，选择以下成员负责分配、自动审核和阶段检查。</p>") +
      active()
        .map((m) =>
          btn("manage", av(m.agent.runtime) + name(m.id) + (m.role === "manager" ? icon("check") : ""), m.id, "line"),
        )
        .join("") +
      (!active().length ? btn("add", "添加成员", "", "primary") : "") +
      (d.room.mode === "managed" ? btn("flat", "退出管理，恢复自由讨论", "", "danger") : ""),
  )
}
function evidence(id) {
  const t = d.tasks.find((t) => t.id === id),
    r = d.reports.find((r) => r.id === id),
    a = d.artifacts.find((a) => a.id === id)
  if (t) return name(t.assignedToMemberId) + " · " + esc(t.objective) + "（" + state[t.state] + "）"
  if (r) return name(r.workerMemberId) + " · " + esc(r.text)
  return esc(a?.name || id)
}
function decision(id) {
  const x = d.decisions.find((d) => d.id === id)
  if (!x) return toast("决策不存在")
  modal(
    esc(x.title),
    `<p class="text">${esc(x.summary)}</p>${d.lean && x.category === "stage_acceptance" ? briefHTML(x) : ""}${x.test ? x.test.steps.map((s, i) => `<p>${i + 1}. ${esc(s)}</p>`).join("") : ""}${
      x.category === "stage_acceptance"
        ? d.stageChecks
            .filter((c) => c.stageId === x.stageId && c.stageRevision === x.stageRevision)
            .map(
              (c) =>
                `<div class="card"><strong>${esc(c.integrationSummary)}</strong>${c.criteriaResults.map((z) => `<p>${esc(d.stages.find((s) => s.id === x.stageId)?.criteria.find((k) => k.id === z.criterionId)?.description || z.criterionId)} · ${esc(z.explanation)}<br>${z.evidenceRefs.map(evidence).join("<br>")}</p>`).join("")}</div>`,
            )
            .join("")
        : ""
    }` +
      (x.state === "pending"
        ? input(
            d.lean && x.category === "stage_acceptance" ? "补充说明（返工时必填）" : "补充说明（可选）",
            "note",
            "",
            "",
            false,
          ) +
          x.options
            .map((o) =>
              btn(
                "resolve",
                `<strong>${esc(o.label)} ${x.recommendedOptionId === o.id ? " · 推荐" : ""}</strong>${o.description !== o.label ? `<p>${esc(o.description)}</p>` : ""}`,
                x.id + "|" + o.id,
                "card",
              ),
            )
            .join("")
        : `<strong>${state[x.state]} · ${esc(x.options.find((o) => o.id === x.resolution?.selectedOptionId)?.label)}</strong><p>${esc(x.resolution?.instruction)}</p>`),
  )
}
function togglePanel(show) {
  const narrow = window.matchMedia("(max-width: 1060px)").matches
  document.body.classList.remove("navOpen")
  document.body.classList.toggle("sideOpen", show && narrow)
  if (!narrow) document.body.classList.toggle("sideOff", !show)
  $("#veil").hidden = !show || !narrow
}
function closeSides() {
  document.body.classList.remove("navOpen", "sideOpen")
  $("#veil").hidden = true
}
function target(id) {
  $("#modal").close()
  closeSides()
  $("#target").value = id
  hint()
  $("#input").focus()
}
function bottom(smooth = false) {
  feedIntentSeq++
  stick = true
  feedDetached = false
  unread = false
  if (chatAutoGrow.has(room)) {
    chatAutoGrow.delete(room)
    chatLimits.delete(room)
  }
  const feed = $("#feed")
  render(data)
  feedAutoUntil = performance.now() + 1500
  if (smooth && !reducedMotion.matches && typeof feed.scrollTo === "function")
    feed.scrollTo({ top: feed.scrollHeight, behavior: "smooth" })
  else feed.scrollTop = feed.scrollHeight
}
async function send() {
  const box = $("#input"),
    text = box.value
  let t = $("#target").value
  const source = room
  const files = attached.slice()
  if ((!text.trim() && !files.length) || $("#send").disabled) return
  if (busy) {
    toast("上一个操作仍在处理，请稍候…")
    return
  }
  let simple = false
  if (simpleModes.has(room) && simpleAvailable() && t !== "note") {
    const solo = active().some((member) => member.id === t) ? t : simpleDefaultMemberId()
    if (solo) {
      t = solo
      simple = true
      if ($("#target").value !== solo) $("#target").value = solo
    }
  }
  const full = [
    text.trimEnd(),
    ...files.map((f) => `[附件] ${f.name}：${f.path}（${f.size} 字节）`),
  ]
    .filter(Boolean)
    .join("\n\n")
  const payload = { target: t, text: full }
  if (simple) payload.simple = true
  if (await act("send", payload)) {
    if (room !== source) return
    if (box.value === text) box.value = ""
    if (files.length) {
      for (const file of files) {
        const i = attached.indexOf(file)
        if (i >= 0) attached.splice(i, 1)
      }
      renderFiles()
    }
    box.style.height = ""
    inputFitLength = -1
    queueInputFit()
    hint()
    bottom()
    saveDraftLater()
    box.focus()
  }
}
function uploadChipHtml(task) {
  const percent = Math.max(0, Math.min(100, Number(task.percent) || 0))
  return `<span class="file-chip upload-chip" data-upload="${esc(task.id)}" title="${esc(task.name)}">${icon("file", 14)}<b>${esc(task.name)}</b><small class="upload-meta"><progress class="upload-progress" max="100" value="${percent}" aria-label="${esc(task.name)}"></progress><span class="upload-pct">${percent}%</span></small><button type="button" data-cancel-upload="${esc(task.id)}" aria-label="${esc(uiLanguage.translate("取消上传"))}">${icon("close", 12)}</button></span>`
}
function paintUploadChip(chip, task) {
  const percent = Math.max(0, Math.min(100, Number(task.percent) || 0))
  const bar = chip.querySelector("progress")
  if (bar) bar.value = percent
  const label = chip.querySelector(".upload-pct")
  if (label) label.textContent = percent + "%"
}
function renderFiles() {
  const box = $("#files")
  const tasks = (uploadProgress.get(room) || []).filter((task) => task.status === "uploading")
  box.hidden = !attached.length && !tasks.length
  if (box.hidden) {
    if (box.innerHTML) box.innerHTML = ""
    fileNodes.clear()
    filesSignature = ""
    pinFeedBottom()
    return
  }
  const wanted = []
  attached.forEach((f, i) =>
    wanted.push({
      key: `a:${i}:${f.path}:${f.name}:${f.size || 0}`,
      html: `<span class="file-chip" title="${esc(f.path)}">${icon("file", 14)}<b>${esc(f.name)}</b><small>${Math.max(1, Math.round(f.size / 1024))} KB</small><button type="button" data-rm="${i}" aria-label="移除附件">${icon("close", 12)}</button></span>`,
    }),
  )
  tasks.forEach((task) => wanted.push({ key: `u:${task.id}`, html: uploadChipHtml(task), task }))
  const signature = wanted.map((item) => item.key).join("|")
  const template = document.createElement("template")
  const next = new Map()
  for (const item of wanted) {
    let node = fileNodes.get(item.key)
    if (!node) {
      template.innerHTML = item.html
      node = template.content.firstElementChild
    }
    if (item.task && node) paintUploadChip(node, item.task)
    if (node) next.set(item.key, node)
  }
  if (signature !== filesSignature) {
    for (const [key, node] of fileNodes) if (!next.has(key)) node.remove()
    for (let i = 0; i < wanted.length; i++) {
      const node = next.get(wanted[i].key)
      if (node && box.children[i] !== node) box.insertBefore(node, box.children[i] || null)
    }
    while (box.children.length > wanted.length) box.lastElementChild.remove()
    filesSignature = signature
  }
  fileNodes.clear()
  for (const [key, node] of next) fileNodes.set(key, node)
  pinFeedBottom()
}
function updateUploadChip(task) {
  const chip = document.querySelector(`#files [data-upload="${task.id}"]`)
  if (chip) paintUploadChip(chip, task)
}
function cancelUpload(id) {
  for (const tasks of uploadProgress.values()) {
    const task = tasks.find((item) => item.id === id)
    if (task?.xhr) {
      task.xhr.abort()
      return
    }
  }
}
async function uploadDropped(files) {
  if (!d || d.room.archivedAt) return 0
  const source = room
  const list = attached
  const before = list.length
  uploading.set(source, (uploading.get(source) || 0) + 1)
  hint()
  try {
    await uploadFiles(files, source, list)
  } finally {
    const remaining = uploading.get(source) - 1
    if (remaining) uploading.set(source, remaining)
    else uploading.delete(source)
    if (room === source) {
      renderFiles()
      hint()
    }
    saveDraftLater()
  }
  return list.length - before
}
function clipboardFiles(event) {
  const data = event.clipboardData
  if (!data) return []
  const items = []
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== "file") continue
    const file = item.getAsFile()
    if (file) items.push(file)
  }
  if (!items.length) for (const file of Array.from(data.files || [])) items.push(file)
  const extensions = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/bmp": ".bmp",
    "image/svg+xml": ".svg",
    "text/markdown": ".md",
    "text/x-markdown": ".md",
  }
  const seen = new Set()
  const files = []
  for (const file of items) {
    const mime = String(file.type || "").toLowerCase()
    const ext = extensions[mime] || (mime.startsWith("image/") ? ".png" : ".bin")
    let name = String(file.name || "").trim()
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)
    if (!name) name = (mime.startsWith("image/") ? "粘贴图片-" : "粘贴文件-") + stamp + ext
    else if (!/\.[A-Za-z0-9]{1,10}$/.test(name)) name += ext
    const key = [name, file.size, mime].join("|")
    if (seen.has(key)) continue
    seen.add(key)
    files.push(
      name === file.name ? file : new File([file], name, { type: file.type || "application/octet-stream", lastModified: Date.now() }),
    )
  }
  return files
}
function pasteAttachments(event) {
  const files = clipboardFiles(event)
  if (!files.length) return false
  event.preventDefault()
  if (!d || d.room.archivedAt) {
    toast(uiLanguage.translate("房间已归档，无法上传附件"))
    return true
  }
  const source = room
  void uploadDropped(files).then((count) => {
    if (count > 0) toast(uiLanguage.translate("已粘贴 {0} 个附件，发送消息时一并带上").replace("{0}", count))
    if (room === source) $("#input").focus()
  })
  return true
}
async function uploadFiles(files, source, list) {
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) {
      toast(file.name + " 超过 20 MiB")
      continue
    }
    await new Promise((resolve) => {
      const id = "up" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
      const task = { id, name: file.name, percent: 0, status: "uploading", xhr: null }
      const tasks = uploadProgress.get(source) || []
      tasks.push(task)
      uploadProgress.set(source, tasks)
      if (room === source) renderFiles()
      const xhr = new XMLHttpRequest()
      task.xhr = xhr
      let done = false
      const finish = (error) => {
        if (done) return
        done = true
        task.xhr = null
        const current = uploadProgress.get(source) || []
        const index = current.indexOf(task)
        if (index >= 0) current.splice(index, 1)
        if (!current.length) uploadProgress.delete(source)
        if (room === source) {
          renderFiles()
          hint()
        }
        if (error) toast(error === "已取消上传" ? "已取消上传：" + file.name : file.name + "：" + error)
        resolve()
      }
      xhr.open("POST", "/api/upload")
      xhr.setRequestHeader("Content-Type", "application/octet-stream")
      xhr.setRequestHeader("X-Rooms", key)
      xhr.setRequestHeader("x-room", source)
      xhr.setRequestHeader("x-name", encodeURIComponent(file.name))
      xhr.responseType = "text"
      xhr.timeout = 120000
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) return
        task.percent = Math.min(99, Math.round((event.loaded / Math.max(1, event.total)) * 100))
        if (room === source) {
          updateUploadChip(task)
          hint()
        }
      }
      xhr.onload = () => {
        let data = {}
        try {
          data = JSON.parse(xhr.responseText || "{}")
        } catch {}
        if (xhr.status < 200 || xhr.status >= 300) {
          finish(data.error || "上传失败")
          return
        }
        list.push({ name: data.name || file.name, path: data.path, size: data.size ?? file.size })
        saveDraftLater()
        finish(null)
      }
      xhr.onerror = () => finish("上传失败，请检查本地工作台")
      xhr.ontimeout = () => finish("上传超时，请重试")
      xhr.onabort = () => finish("已取消上传")
      xhr.send(file)
    })
  }
}
{
  const composer = $("#composer")
  const picker = $("#attach-files")
  $("#attach").onclick = () => {
    picker.dataset.room = room
    picker.click()
  }
  picker.onchange = () => {
    const files = [...picker.files]
    picker.value = ""
    if (files.length && picker.dataset.room === room) void uploadDropped(files)
  }
  let depth = 0
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files")
  const resetDrag = () => {
    depth = 0
    composer.classList.remove("dragging")
  }
  composer.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth++
    composer.classList.add("dragging")
  })
  composer.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = "copy"
  })
  composer.addEventListener("dragleave", () => {
    if (--depth <= 0) resetDrag()
  })
  composer.addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files || [])]
    if (!files.length) return
    e.preventDefault()
    resetDrag()
    uploadDropped(files)
  })
  dragResetHandlers.add({ element: composer, reset: resetDrag })
  composer.addEventListener("paste", (e) => {
    pasteAttachments(e)
  })
  document.addEventListener("paste", (e) => {
    if (e.defaultPrevented) return
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable='true'], #modal, #composer")) return
    pasteAttachments(e)
  })
  $("#files").addEventListener("click", (e) => {
    const cancel = e.target.closest("[data-cancel-upload]")
    if (cancel) {
      cancelUpload(cancel.dataset.cancelUpload)
      return
    }
    const b = e.target.closest("[data-rm]")
    if (!b) return
    attached.splice(Number(b.dataset.rm), 1)
    renderFiles()
    hint()
    saveDraftLater()
  })
  window.addEventListener("dragover", (e) => {
    if (hasFiles(e)) e.preventDefault()
  })
  window.addEventListener("drop", (e) => {
    if (hasFiles(e)) e.preventDefault()
  })
}
let ctxMenu = null
function closeCtxMenu() {
  ctxMenu?.remove()
  ctxMenu = null
}
function showCtxMenu(x, y, items) {
  closeCtxMenu()
  const el = document.createElement("div")
  el.className = "ctx-menu"
  el.innerHTML = items
    .map(
      (it, i) =>
        `<button type="button" data-ctx="${i}" class="${it.danger ? "danger" : ""}">${it.icon ? icon(it.icon, 14) : ""}<span>${esc(it.label)}</span></button>`,
    )
    .join("")
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ctx]")
    if (!b) return
    e.preventDefault()
    e.stopPropagation()
    const it = items[Number(b.dataset.ctx)]
    closeCtxMenu()
    it?.run?.()
  })
  ;($("#modal").open ? $("#modal") : document.body).append(el)
  el.style.left = Math.max(6, Math.min(x, innerWidth - el.offsetWidth - 6)) + "px"
  el.style.top = Math.max(6, Math.min(y, innerHeight - el.offsetHeight - 6)) + "px"
  ctxMenu = el
}
document.addEventListener(
  "pointerdown",
  (e) => {
    if (ctxMenu && !ctxMenu.contains(e.target)) closeCtxMenu()
  },
  true,
)
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.isComposing && !$("#modal").open && data) {
    e.preventDefault()
    findRoom()
    return
  }
  if (e.key !== "Escape") return
  closeCtxMenu()
  if (!document.querySelector("dialog[open]")) {
    if (inspectorMemberId) closeMemberInspector()
    else closeSides()
  }
})
window.addEventListener("blur", closeCtxMenu)
window.addEventListener("resize", closeCtxMenu)
window.addEventListener(
  "scroll",
  (e) => {
    if (ctxMenu && !(e.target instanceof Node && ctxMenu.contains(e.target))) closeCtxMenu()
  },
  true,
)
async function manageRoom(op, id) {
  const token = beginOp()
  if (!token) return
  const originDialog = dialogRevision
  try {
    const res = await api(op, { room: id })
    const next = id === room ? res : await api("state", { room })
    if (activeOp !== token) return
    if (dialogRevision === originDialog) $("#modal").close()
    render(next)
  } catch (e) {
    if (activeOp === token) toast(e.message)
  } finally {
    endOp(token)
  }
}
function showRoomMenu(x, y, r) {
  const items = []
  if (r.id !== room) items.push({ label: "打开房间", icon: "arrow", run: () => click("switch", r.id) })
  if (!r.archivedAt) {
    items.push({
      label: "归档房间",
      icon: "box",
      run: () =>
        modal(
          "归档房间 · " + esc(r.name),
          `<p>将停止房间内的工作，取消活动任务及决策，保留历史记录。</p><footer>${btn("dismiss", "取消", "", "muted")}${btn("confirmRoomArchive", "确认归档", r.id, "danger")}</footer>`,
        ),
    })
  } else {
    items.push({ label: "恢复房间", icon: "up", run: () => click("confirmRoomRestore", r.id) })
  }
  items.push({
    label: "永久删除房间",
    icon: "trash",
    danger: true,
    run: () =>
      modal(
        "删除房间 · " + esc(r.name),
        `<p>${r.archivedAt ? "将永久删除该房间及全部消息、任务、成员和流程记录，不可恢复。" : "将先归档，再永久删除该房间及全部消息、任务、成员和流程记录，不可恢复。"}</p><footer>${btn("dismiss", "取消", "", "muted")}${btn("confirmRoomDelete", "确认删除", r.id, "danger")}</footer>`,
      ),
  })
  if (items.length) showCtxMenu(x, y, items)
}
document.addEventListener("contextmenu", (e) => {
  const roomEl = e.target.closest(".room-item")
  if (roomEl && roomEl.dataset.id && data) {
    const info = data.rooms.find((r) => r.id === roomEl.dataset.id)
    if (info) {
      e.preventDefault()
      e.stopPropagation()
      showRoomMenu(e.clientX, e.clientY, info)
      return
    }
  }
})
document.addEventListener("contextmenu", (e) => {
  const el = e.target.closest(".member")
  if (!el || !el.dataset.id || !d) return
  const id = el.dataset.id,
    m = member(id)
  if (!m || m.leftAt) return
  e.preventDefault()
  const items = []
  if (!d.room.archivedAt) items.push({ label: "重命名", icon: "pen", run: () => click("renameMember", id) })
  if (!d.flow) items.push({ label: "修改岗位与模型", icon: "sliders", run: () => click("configure", id) })
  else if (!d.room.archivedAt)
    items.push({ label: "在团队设计中修改", icon: "sliders", run: () => runFlowAction("editStudio") })
  if (!(d.flow && d.run) && !d.room.archivedAt)
    items.push({ label: "@ 发消息", icon: "arrow", run: () => target(id) })
  if (!d.flow && !d.room.archivedAt)
    items.push({ label: "移出房间", icon: "trash", danger: true, run: () => click("remove", id) })
  if (items.length) showCtxMenu(e.clientX, e.clientY, items)
})
let inspectorMemberId = null,
  inspectorPaused = false,
  inspectorFollow = true,
  inspectorLastSync = 0,
  inspectorShellFor = "",
  inspectorLastStatus = "",
  inspectorOutText = "",
  inspectorOutShown = false,
  inspectorOutJob = "",
  inspectorCloseSeq = 0,
  inspectorProgrammaticScroll = false,
  inspectorScrollTimer = 0
const miPhases = { plan: "规划", work: "执行", summary: "汇总", gate: "人工确认" }
const miReportTypes = { progress: "进展", checkpoint: "检查点", completed: "完成", blocked: "阻塞", decision_needed: "需决定", critical_incident: "异常" }
function miElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const en = uiLanguage.locale === "en"
  if (sec < 60) return en ? sec + "s" : sec + " 秒"
  const min = Math.floor(sec / 60)
  return en
    ? min + "m " + String(sec % 60).padStart(2, "0") + "s"
    : min + " 分 " + String(sec % 60).padStart(2, "0") + " 秒"
}
function miFlowInfo(m) {
  const f = d.flow
  if (!f) return {}
  const seat = (f.seats || []).find((x) => x.member === m.id)
  const session = seat ? f.spec.sessions.find((s) => s.id === seat.sid) : null
  const role =
    (session && f.spec.roles.find((r) => r.id === session.role)) ||
    f.spec.roles.find((r) => r.name === m.job) ||
    f.spec.roles.find((r) => r.name === m.name) ||
    null
  return { f, seat, session, role }
}
function miStepStatus(f, i) {
  const raw = f.progress?.[i] || ""
  if (!d.run || !raw) return { label: "待开始", cls: "" }
  if (raw === "已完成") return { label: "已完成", cls: "done" }
  if (raw === "运行中") return { label: "运行中", cls: "running" }
  if (raw === "已就绪") return { label: "待调度", cls: "" }
  return { label: raw, cls: "waiting" }
}
function miWorkState(m) {
  const info = miFlowInfo(m)
  const f = info.f
  const memberJobs = (d.jobs || []).filter((j) => j.member === m.id)
  const job = memberJobs.find((j) => j.started > 0) || null
  const pendingJobs = memberJobs.filter((j) => !(j.started > 0))
  const queue = (d.deliveries || []).filter((x) => x.memberId === m.id && ["queued", "admitted", "unknown"].includes(x.state))
  const steps = f && info.role ? f.spec.steps.map((step, i) => ({ step, i, status: miStepStatus(f, i) })).filter((x) => x.step.roles.includes(info.role.id)) : []
  const done = steps.filter((x) => x.status.label === "已完成")
  const running = steps.find((x) => x.status.label === "运行中") || null
  const idx = f?.idx ?? -1
  let current = null,
    next = null,
    label = "待命",
    tone = ""
  if (job) {
    current = running || steps.find((x) => x.i === idx && x.status.label !== "已完成") || null
    label = "运行中"
    tone = "working"
  } else if (queue.length || pendingJobs.length) {
    label = queue.some((x) => x.state === "admitted" || x.state === "unknown") ? "等待回应" : "排队中"
  } else if (d.room.archivedAt) {
    label = "房间已归档"
  } else if (!f) {
    label = d.stage ? "进行中 · " + (state[d.stage.state] || d.stage.state) : d.run?.state === "paused" ? "流程已暂停" : "空闲"
  } else if (!d.run) {
    current = steps[0] || null
    next = steps[0] || null
    label = steps.length ? "尚未启动流程" : "未安排岗位步骤"
  } else if (d.run.state === "paused") {
    current = steps.find((x) => x.status.label !== "已完成") || null
    next = current
    label = "流程已暂停"
    tone = "waiting"
  } else if (steps.length === 0) {
    label = "本轮未安排此岗位"
  } else if (done.length === steps.length) {
    current = steps[steps.length - 1] || null
    label = "本岗位步骤已完成"
  } else {
    const pending = steps.find((x) => x.status.label !== "已完成")
    current = pending || null
    next = pending || null
    if (pending) {
      label = pending.status.label
      tone = pending.status.cls
    } else label = "空闲"
  }
  if (current) next = steps.find((x) => x.i > current.i && x.status.label !== "已完成") || null
  return { info, f, job, pendingJobs, queue, steps, done, current, next, label, tone, idx }
}
function miMemberTask(m, info, ws) {
  const targets = new Set([m.name, info.session?.name, info.role?.name].filter(Boolean))
  let flowTask = "",
    from = ""
  for (const r of info.f?.results || []) {
    const step = info.f.spec.steps[r.idx]
    if (!step || step.kind !== "plan") continue
    for (const line of String(r.body || "").split(/\r?\n/)) {
      const hit = line.match(/^\s*TASK\s+(\{.*\})\s*$/)
      if (!hit) continue
      try {
        const item = JSON.parse(hit[1])
        if (typeof item?.text === "string" && item.text.trim() && targets.has(String(item.to || "").trim())) {
          flowTask = item.text.trim()
          from = step.name
        }
      } catch {}
    }
  }
  if (flowTask) return { text: flowTask, from: "来自「" + from + "」的 TASK", kind: "flow" }
  const task = (d.tasks || [])
    .filter((t) => t.assignedToMemberId === m.id && !["done", "cancelled", "failed"].includes(t.state))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
  if (task)
    return {
      text: task.objective + (task.acceptanceCriteria?.length ? "\n\n验收条件：\n- " + task.acceptanceCriteria.join("\n- ") : ""),
      from: "任务单 · " + (state[task.state] || task.state),
      kind: "task",
    }
  const step = ws.current?.step
  if (step?.instruction) return { text: step.instruction, from: "本步要求 · " + step.name, kind: "step" }
  return null
}
function miRecentItems(m, info) {
  const items = []
  for (const r of (info.f?.results || []).filter((x) => x.member === m.id).slice(-3).reverse()) {
    const step = info.f.spec.steps[r.idx]
    items.push({
      title: (step?.name || "步骤输出") + " · 输出",
      meta: "本轮第 " + ((r.idx ?? 0) + 1) + " 步",
      text: r.body || "",
    })
  }
  for (const r of (d.reports || []).filter((x) => x.workerMemberId === m.id).slice(-3).reverse()) {
    const text = [r.summary, r.text, r.checks ? "检查：" + r.checks : "", r.risks ? "风险：" + r.risks : ""].filter(Boolean).join("\n")
    items.push({
      title: "工作汇报 · " + (miReportTypes[r.type] || r.type || "汇报"),
      meta: r.createdAt ? time(r.createdAt) : "",
      text,
    })
  }
  return items.slice(0, 3)
}
function closeMemberInspector() {
  const el = $("#inspector")
  const seq = ++inspectorCloseSeq
  inspectorProgrammaticScroll = false
  clearTimeout(inspectorScrollTimer)
  inspectorMemberId = null
  inspectorPaused = false
  inspectorFollow = true
  inspectorShellFor = ""
  inspectorLastStatus = ""
  inspectorOutText = ""
  inspectorOutShown = false
  inspectorOutJob = ""
  miSyncSide()
  if (!el || el.hidden) return
  el.getAnimations().forEach((a) => a.cancel())
  el.hidden = true
  el.innerHTML = ""
}
function miSyncSide() {
  const side = $("#side")
  if (!side) return
  for (const el of side.querySelectorAll("button.member")) {
    el.classList.toggle("active", el.dataset.id === inspectorMemberId)
  }
}
function openMemberInspector(id) {
  if (!member(id)) return
  closeSides()
  inspectorCloseSeq++
  inspectorProgrammaticScroll = false
  clearTimeout(inspectorScrollTimer)
  inspectorMemberId = id
  inspectorPaused = false
  inspectorFollow = true
  inspectorShellFor = ""
  inspectorLastStatus = ""
  inspectorOutText = ""
  inspectorOutShown = false
  inspectorOutJob = ""
  const el = $("#inspector")
  if (!el) return
  el.getAnimations().forEach((a) => a.cancel())
  el.hidden = false
  miSyncSide()
  renderInspector()
}
function miSet(sel, html) {
  const el = $(sel)
  if (!el) return false
  if (el._miHtml === html) return false
  el._miHtml = html
  el.innerHTML = html
  return true
}
function renderInspector() {
  if (!inspectorMemberId) return
  const el = $("#inspector")
  if (!el || el.hidden) return
  const m = member(inspectorMemberId)
  if (!m) return closeMemberInspector()
  if (inspectorShellFor !== inspectorMemberId) {
    inspectorShellFor = inspectorMemberId
    const r = m.agent.runtime
    el.innerHTML = `<div class="mi-head">${av(r)}<div class="mi-head-main"><h3>${esc(m.name)}</h3><small>${esc(tool(r).name)}${m.model ? " · " + esc(m.model) : ""}${m.effort ? " · 推理 " + esc(m.effort) : ""}</small></div><div class="mi-head-side"><span id="mi-status"></span><button type="button" class="mi-close" id="mi-close" aria-label="关闭工作情况">${icon("close", 16)}</button></div></div>
<div class="mi-body">
 <div class="mi-sec"><h4>流程进度 <small id="mi-flow-count"></small></h4><div id="mi-progress"></div></div>
 <div class="mi-sec"><h4>当前任务 <small id="mi-task-from"></small></h4><div id="mi-task"></div></div>
 <div class="mi-sec" id="mi-output-sec" hidden><h4><span><i class="mi-live-dot"></i>实时输出</span><small id="mi-output-meta"></small></h4><pre class="mi-output" id="mi-output" tabindex="0" translate="no"></pre><div class="mi-output-tools"><span id="mi-output-elapsed"></span><button type="button" id="mi-follow-btn" hidden>回到最新</button></div></div>
 <div class="mi-sec"><h4>最近交付 <small>仅供参考，成功以流程状态为准</small></h4><div id="mi-recent" class="mi-list"></div></div>
 <div class="mi-sec"><h4>运行详情 <small id="mi-sync"></small></h4><dl class="mi-kv" id="mi-meta"></dl><div class="mi-pause-row"><label class="mi-pause"><input type="checkbox" id="mi-pause"> 暂停显示刷新（后台任务继续）</label></div></div>
 <div class="mi-actions" id="mi-actions"></div>
 <p class="mi-footnote">此面板只读取本地工作台状态快照，不会调用模型、发送消息或消耗 Token；状态约每 2 秒更新一次。</p>
</div>`
    el.querySelector("#mi-close").onclick = closeMemberInspector
    const out = el.querySelector("#mi-output")
    out.addEventListener(
      "scroll",
      () => {
        if (inspectorProgrammaticScroll) return
        const near = out.scrollTop + out.clientHeight >= out.scrollHeight - 28
        inspectorFollow = near
        const btn = el.querySelector("#mi-follow-btn")
        if (btn) btn.hidden = near
      },
      { passive: true },
    )
    for (const eventName of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      out.addEventListener(
        eventName,
        () => {
          inspectorProgrammaticScroll = false
          clearTimeout(inspectorScrollTimer)
        },
        { passive: true },
      )
    }
    el.querySelector("#mi-follow-btn").onclick = () => {
      inspectorFollow = true
      const o = $("#mi-output")
      if (o) {
        if (reducedMotion.matches || typeof o.scrollTo !== "function") o.scrollTop = o.scrollHeight
        else {
          inspectorProgrammaticScroll = true
          clearTimeout(inspectorScrollTimer)
          inspectorScrollTimer = setTimeout(() => {
            inspectorProgrammaticScroll = false
          }, 520)
          o.scrollTo({ top: o.scrollHeight, behavior: "smooth" })
        }
      }
      const btn = $("#mi-follow-btn")
      if (btn) btn.hidden = true
    }
    el.querySelector("#mi-pause").onchange = (e) => {
      inspectorPaused = e.target.checked
      if (!inspectorPaused) {
        for (const node of el.querySelectorAll("[id^=mi-]")) node._miHtml = null
        updateInspector()
      }
    }
  }
  updateInspector()
}
function updateInspector() {
  if (!inspectorMemberId || inspectorPaused) return
  const el = $("#inspector")
  if (!el || el.hidden) return
  const m = member(inspectorMemberId)
  if (!m) return closeMemberInspector()
  const body = el.querySelector(".mi-body")
  const bodyTop = body?.scrollTop || 0
  const ws = miWorkState(m)
  const info = ws.info
  const f = ws.f
  if (miSet("#mi-status", `<span class="status ${ws.tone === "working" || ws.job ? "working" : ""}"><i class="dot"></i>${esc(ws.label)}</span>`)) {
    if (inspectorLastStatus && inspectorLastStatus !== ws.label && !reducedMotion.matches) {
      const badge = el.querySelector("#mi-status .status")
      if (badge) {
        badge.classList.remove("mi-pop")
        void badge.offsetWidth
        badge.classList.add("mi-pop")
      }
    }
    inspectorLastStatus = ws.label
  }
  const total = f?.spec.steps.length || 0
  const curIdx = ws.idx >= 0 ? ws.idx + 1 : 0
  miSet("#mi-flow-count", esc(ws.steps.length ? "本岗位 " + ws.done.length + " / " + ws.steps.length + " 步" : total ? "未分配步骤" : ""))
  let progress = ""
  if (f) {
    const runLine = d.run
      ? (d.run.state === "paused" ? "流程已暂停" : f.waiting ? "等待人工确认" : "流程进行中") + " · 第 " + curIdx + " / " + total + " 步"
      : "流程尚未启动"
    progress += `<p class="mi-overall">${esc(runLine)}${ws.steps.length === 0 && info.role ? " · 本岗位未安排步骤" : ""}</p>`
    if (ws.steps.length) {
      progress +=
        '<ol class="mi-steps">' +
        ws.steps
          .map(
            (x) =>
              `<li class="mi-step ${ws.current?.i === x.i ? "current" : ""}"><span class="mi-num">${String(x.i + 1).padStart(2, "0")}</span><div><strong translate="no">${esc(x.step.name)}</strong><small>${esc(miPhases[x.step.kind] || x.step.kind)}${x.step.input === "all" ? " · 全部依赖" : x.step.input === "goal" ? " · 仅目标" : " · 前置交付"}</small></div><span class="badge ${x.status.cls}">${esc(x.status.label)}</span></li>`,
          )
          .join("") +
        "</ol>"
    } else {
      progress += `<p class="mi-task mi-task-muted">${info.role ? "流程中没有包含该岗位的步骤。" : "未在流程设计中找到对应岗位，无法显示个人步骤进度。"}</p>`
    }
    if (ws.steps.length && f && ws.idx >= 0 && info.role && f.spec.steps[ws.idx] && !f.spec.steps[ws.idx].roles.includes(info.role.id)) {
      progress += `<p class="mi-sub">当前流程正在进行第 ${ws.idx + 1} 步「${esc(f.spec.steps[ws.idx].name)}」，本岗位未参与该步。</p>`
    }
    if (ws.next && ws.next.i !== ws.current?.i)
      progress += `<p class="mi-sub">下一步：第 ${ws.next.i + 1} 步「${esc(ws.next.step.name)}」 · ${esc(ws.next.status.label)}</p>`
    if (ws.queue.length || ws.pendingJobs.length) {
      const waiting = ws.queue.length ? ws.queue : ws.pendingJobs.map(() => ({ state: "queued" }))
      const queueLabels = { queued: "排队中", admitted: "等待回应", unknown: "未知" }
      const queueList = waiting
        .map((x) => uiLanguage.translate(queueLabels[x.state] || "未知"))
        .join(uiLanguage.locale === "en" ? ", " : "、")
      progress += `<p class="mi-sub">排队/投递：${waiting.length} 条（${esc(queueList)}）</p>`
    }
  } else if (d.stage) {
    progress = `<p class="mi-overall">${esc(state[d.stage.state] || d.stage.state)} · ${esc(d.stage.goal)}</p><p class="mi-task mi-task-muted">经典协作模式，无自定义流程步骤；下方显示当前任务与工作汇报。</p>`
  } else {
    progress = `<p class="mi-task mi-task-muted">当前房间没有流程设计；${d.run?.state === "paused" ? "协作已暂停" : "可直接在房间中发消息或运行经典协作"}。</p>`
  }
  miSet("#mi-progress", progress)
  const task = miMemberTask(m, info, ws)
  miSet("#mi-task-from", esc(task?.from || ""))
  miSet(
    "#mi-task",
    task
      ? `<p class="mi-task" translate="no">${esc(task.text)}</p>` +
          (ws.current?.step?.instruction && task.kind === "flow" && task.text !== ws.current.step.instruction
            ? `<p class="mi-sub"><span>本步要求：</span><span translate="no">${esc(ws.current.step.instruction)}</span></p>`
            : "")
      : `<p class="mi-task mi-task-muted">当前没有分配给该岗位的具体任务${!d.run ? "（流程尚未启动）" : ""}。</p>`,
  )
  const outSec = $("#mi-output-sec")
  if (outSec) {
    const job = ws.job
    const showOut = !!job
    if (showOut !== inspectorOutShown) {
      inspectorOutShown = showOut
      outSec.hidden = !showOut
      if (showOut && !reducedMotion.matches && typeof outSec.animate === "function") {
        outSec.animate(
          [
            { opacity: 0, transform: "translateY(-5px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { id: "mi-outsec-in", duration: 230, easing: "cubic-bezier(.2,.8,.2,1)" },
        )
      }
    }
    if (job) {
      miSet("#mi-output-meta", esc("进行中 · 开始于 " + time(job.started)))
      miSet("#mi-output-elapsed", esc("已用时 " + miElapsed(Date.now() - job.started)))
      const out = $("#mi-output")
      const text = job.preview || "已发送请求，等待模型输出…"
      const jobKey = String(job.member) + ":" + String(job.started || "")
      if (inspectorOutJob !== jobKey) {
        inspectorOutJob = jobKey
        inspectorOutText = ""
      }
      if (out) {
        out.classList.remove("empty")
        if (inspectorOutText !== text) {
          const firstPaint = !inspectorOutText
          inspectorOutText = text
          out.textContent = text
          if (!firstPaint && !reducedMotion.matches) {
            out.classList.remove("mi-flash")
            void out.offsetWidth
            out.classList.add("mi-flash")
          }
        }
        if (inspectorFollow) out.scrollTop = out.scrollHeight
      }
      const btn = $("#mi-follow-btn")
      if (btn) btn.hidden = inspectorFollow
    }
  }
  const recent = miRecentItems(m, info)
  miSet(
    "#mi-recent",
    recent.length
      ? recent
          .map(
            (x) =>
              `<div class="mi-item"><strong>${esc(x.title)}</strong><small>${esc(x.meta)}</small><p translate="no">${esc(x.text || "（空）")}</p></div>`,
          )
          .join("")
      : `<p class="mi-task mi-task-muted">暂无交付或汇报记录。</p>`,
  )
  miSet("#mi-sync", esc(inspectorLastSync ? "同步于 " + time(inspectorLastSync) : "等待同步"))
  const pendingDeliveries = (d.deliveries || []).filter((x) => x.memberId === m.id && ["queued", "admitted", "unknown"].includes(x.state))
  const deliverLabels = { queued: "排队中", admitted: "等待回应", unknown: "未知" }
  const deliverList = pendingDeliveries
    .map((x) => uiLanguage.translate(deliverLabels[x.state] || "未知"))
    .join(uiLanguage.locale === "en" ? ", " : "、")
  const roleLine = info.role
    ? info.role.name + (info.role.parent ? " · 上级：" + (info.f.spec.roles.find((r) => r.id === info.role.parent)?.name || "?") : " · 顶层")
    : m.job || m.role || "—"
  miSet(
    "#mi-meta",
    `<dt>岗位</dt><dd>${esc(roleLine)}</dd><dt>职责</dt><dd>${esc(m.duty || "—")}</dd><dt>工具 / 模型</dt><dd>${esc(tool(m.agent.runtime).name + " · " + (m.model || "默认模型") + (m.effort ? " · 推理 " + m.effort : ""))}</dd><dt>会话 ID</dt><dd>${esc(m.session || "首次成功回复后生成")}</dd><dt>工作目录</dt><dd>${esc(m.agent.directory || "—")}</dd><dt>待处理投递</dt><dd>${esc(pendingDeliveries.length ? pendingDeliveries.length + " 条（" + deliverList + "）" : "无")}</dd>`,
  )
  const actions = []
  if (m.agent.runtime === "deepseek-harness" && !ws.job && !d.room.archivedAt)
    actions.push(
      btn("login", m.login ? "改用环境配置" : "使用 Harness 已保存的登录", m.id, "plain"),
    )
  if (!d.run && !d.room.archivedAt) actions.push(btn("reply", "单独联系", m.id, "plain"))
  actions.push(btn("editStudio", d.run ? "查看设计" : "团队设计", "", "plain"))
  miSet("#mi-actions", actions.join(""))
  if (body && body.scrollTop !== bodyTop) body.scrollTop = bodyTop
}
function info(m) {
  if (d.flow) return openMemberInspector(m.id)
  const r = m.agent.runtime,
    j = d.jobs.find((j) => j.member === m.id),
    locked = d.room.archivedAt
  modal(
    name(m.id),
    `<div class="line">${av(r)} ${tool(r).name} · ${esc(m.model || "默认模型")}</div><p>${esc(m.job)} ${m.supervisor && d.lean ? " · 向 " + name(m.supervisor) + " 汇报" : ""} ${m.effort ? " · 推理 " + esc(m.effort) : ""}</p><p>${esc(m.duty)}</p>${btn("workInspector", icon("spark", 14) + "查看工作情况（不消耗 Token）", m.id, "plain")}${!locked ? btn("configure", icon("sliders", 16) + "岗位与模型", m.id, "plain") : ""}<label>工作目录</label><p>${esc(m.agent.directory)}</p><label>原生会话 ID</label><p>${esc(m.session || "首次成功回复后生成")}</p>${j ? `<p class="text">${esc(j.preview || "请求进行中…")}</p>` + btn("stop", "停止该成员", m.id, "danger") : ""}` +
      (locked
        ? ""
        : `${r === "deepseek-harness" ? `<p>${m.login ? "使用 Harness 已保存的登录。" : "无界面模式默认使用环境中的 API 配置，不会自动读取桌面登录。"}</p>` + btn("login", m.login ? "改用环境配置" : "使用 Harness 已保存的登录", m.id, "muted") : ""}<footer>${btn("remove", "移出房间", m.id, "danger")}${m.role !== "manager" ? btn("manage", d.lean ? "设为主策" : "设为管理者", m.id, "muted") : ""}${btn("reply", "@ 发消息", m.id, "primary")}</footer>`),
  )
}
function detailList(archive) {
  const list = data.rooms.filter((r) => (archive ? r.archivedAt : r.pending))
  modal(
    archive ? "已归档房间" : "待我决定",
    list
      .map((r) =>
        btn(
          archive ? "switch" : "openDecision",
          icon(archive ? "box" : "inbox") + esc(r.name) + (archive ? "" : ` · ${r.pending} 项`),
          r.id,
          "line" + (archive ? " room-item" : ""),
        ),
      )
      .join("") || empty(archive ? "还没有归档房间" : "全部处理完毕", ""),
  )
}
const warnings = {
  remove: "仅从本房间移除会话，保留历史记录和原软件的数据。将停止该成员并取消其未完成任务。组员改向主策汇报。",
  archive: "将停止房间内的工作，取消活动任务及决策，保留历史记录。",
  flat: "将停止本轮工作，取消进行中的任务、阶段与普通决策。",
  cancel: "将停止本轮工作，并取消未完成的阶段、任务与决策。",
  stop: "将终止选中范围内的运行与排队请求。工具已完成的文件修改不会撤销。",
}
async function click(op, id) {
  if (op === "dismiss") {
    $("#modal").close()
    return
  }
  if (!d) return
  if (op === "findRoom") return findRoom()
  if (op === "quick") return quickStart()
  if (op === "controls") return showControls()
  if (op === "checkProject") return checkProject()
  if (op === "stopCheck") return api("stopCheck")
  if (["cleanTrees", "restoreTrees", "keepTrees"].includes(op)) return treeAction(op)
  if (flowActions.includes(op)) return runFlowAction(op, id)
  if (warnings[op])
    return modal(
      op === "remove" ? "移除会话 · " + name(id) : "确认操作",
      `<p>${warnings[op]}</p><footer>${btn("dismiss", "返回", "", "muted")}${btn("yes-" + op, "确认", id, "danger")}</footer>`,
    )
  if (op.startsWith("yes-")) return act(op.slice(4), { member: id })
  switch (op) {
    case "send":
      return send()
    case "toggleMsg": {
      const article = document.getElementById("msg-" + id)
      if (!article?.querySelector(".md-more")) return
      if (expandedMessages.has(id)) expandedMessages.delete(id)
      else expandedMessages.add(id)
      stick = false
      renderFeed(false, true)
      return
    }
    case "note":
      return target($("#target").value === "note" && !d.lean && !d.flow ? "all" : "note")
    case "simpleMode": {
      if (!simpleAvailable()) {
        toast("当前有流程或需求确认进行中，结束后可使用简单模式")
        return
      }
      if (simpleModes.has(room)) simpleModes.delete(room)
      else {
        simpleModes.add(room)
        const current = $("#target").value
        if (current === "note" || current === "all" || !active().some((member) => member.id === current)) {
          const id = simpleDefaultMemberId()
          if (id) $("#target").value = id
        }
      }
      saveSimpleModes()
      hint()
      saveDraftLater()
      return
    }
    case "nav":
      document.body.classList.remove("sideOpen")
      document.body.classList.add("navOpen")
      $("#veil").hidden = false
      break
    case "close":
      closeSides()
      break
    case "panel":
      togglePanel(
        innerWidth <= 1060
          ? !document.body.classList.contains("sideOpen")
          : document.body.classList.contains("sideOff"),
      )
      break
    case "showSteps":
      tab = "任务"
      render(data)
      togglePanel(true)
      break
    case "tab":
      tab = id
      render(data)
      break
    case "switch":
    case "openDecision":
      if (clarifyState && d?.clarification?.status === "ask") await saveClarifyDraft()
      closeSides()
      if ((await act("state", { room: id })) && op === "openDecision") {
        tab = "决策"
        render(data)
        togglePanel(true)
      }
      break
    case "archives":
    case "inbox":
      detailList(op === "archives")
      break
    case "tools":
      closeSides()
      openSettings(id === "tools" || id === "api" ? id : "general")
      break

    case "create":
    case "studio":
      closeSides()
      return studio()
    case "classic":
      return teamDialog()
    case "sessions":
      return sessionDialog()
    case "add":
      return newSession()
    case "duplicate":
      return newSession(member(id))
    case "renameMember": {
      const m = member(id)
      if (!m) break
      modal(
        "重命名 · " + esc(m.name),
        form(
          "renameMember",
          `<input type="hidden" name="member" value="${esc(id)}">` +
            input("名称", "name", m.name) +
            "<p>只修改显示名称，不改动会话历史。</p>",
          "保存名称",
        ),
      )
      break
    }
    case "jumpList":
      return modal(
        "消息目录",
        d.messages
          .map((m) => {
            const who = m.senderKind === "human" ? "我" : m.senderKind === "system" ? "Rooms" : name(m.senderMemberId)
            return btn(
              "jumpMsg",
              `<small>${time(m.createdAt)} · ${who}</small><p>${esc(m.text.replace(/\s+/g, " ").slice(0, 90))}</p>`,
              m.id,
              "card",
            )
          })
          .join("") || empty("暂无消息", ""),
      )
    case "jumpMsg": {
      $("#modal").close()
      const index = d.messages.findIndex((m) => m.id === id)
      if (index < 0) return
      const total = d.messages.length
      const start = total - chatVisible(total)
      if (index < start) {
        chatLimits.set(room, total - index + 2)
        render(data)
      }
      const message = document.getElementById("msg-" + id)
      if (!message) return
      stick = false
      unread = false
      message.scrollIntoView({ block: "center", behavior: reducedMotion.matches ? "instant" : "smooth" })
      if (!reducedMotion.matches) {
        message.animate(
          [{ backgroundColor: "#e5f4eb", offset: 0.45 }, { backgroundColor: "transparent" }],
          { duration: 1300, easing: "ease-out" },
        )
      }
      return
    }
    case "configure": {
      const m = member(id)
      modal(
        "岗位与模型 · " + name(id),
        form(
          "configure",
          '<input type="hidden" name="member" value="' +
            id +
            '">' +
            input("会话名", "name", m.name) +
            positionEditor(m) +
            selectionHTML(m.agent.runtime, m.model, m.effort, m.login) +
            "<p>下一次调用生效，保留原生会话。模型必须在当前工具中可用。</p>",
          "保存设置",
        ),
      )
      break
    }
    case "usage":
      return usageDialog()
    case "brief":
      return act("brief", { decision: id })
    case "mode":
      return chooseMode()
    case "editDirectory":
      return modal(
        "更改项目目录",
        form(
          "setDirectory",
          input("项目目录", "directory", d.directory) +
            "<p>更改后此房间的会话使用新目录；当前绑定的原生会话会解除，旧会话仍保留在原工具中。运行期间不可更改。</p>",
          "保存目录",
        ),
      )
    case "roomMenu":
    case "project":
      if (d.flow) return flowMenu()
      modal(
        esc(d.room.name),
        `<label>项目目录</label><p>${esc(d.directory)}</p><p>自动协作每轮默认最多唤醒 100 次，手动发送独立计算。暂停后仍可手动发送，已经启动的工作会继续。</p>` +
          (d.room.archivedAt
            ? btn("restore", "恢复房间", "", "line")
            : btn("editDirectory", icon("folder", 16) + " 更改项目目录", "", "line") +
              btn("sessions", "会话与模型", "", "line") +
              btn("add", "新建会话", "", "line") +
              btn("mode", "设置管理者", "", "line") +
              btn(
                d.closed || d.run?.state === "paused" ? "resume" : "pause",
                d.closed ? "开始新一轮自动协作" : d.run?.state === "paused" ? "恢复自动协作" : "暂停自动协作",
                "",
                "line",
              ) +
              (d.run ? btn("cancel", "结束本轮工作", "", "line") : "") +
              btn("archive", "归档房间", "", "line")),
      )
      break
    case "member":
      return info(member(id))
    case "workInspector":
      $("#modal").close()
      return openMemberInspector(id)
    case "login":
      return act(op, { member: id, login: !member(id).login })
    case "leanPicker":
      return modal(
        "选择精简协作的主策",
        "<p>沿用每个会话的模型和历史。初始都向主策汇报，可在「会话与模型」设置组长。切换不会调用模型。</p>" +
          active()
            .map((m) =>
              btn(
                "enableLean",
                av(m.agent.runtime) + name(m.id) + " · " + esc(m.model || tool(m.agent.runtime).name),
                m.id,
                "line",
              ),
            )
            .join(""),
      )
    case "enableLean":
    case "manage":
      return act(op, { member: id })
    case "reply":
      return target(id)
    case "report": {
      const task = d.tasks.find((t) => t.id === id)
      if (!$("#input").value)
        $("#input").value =
          uiLanguage.locale === "en"
            ? "Check the current status of “" + task.objective + "” and use report to provide results, evidence or blockers."
            : "请核对任务「" + task.objective + "」的当前情况，并按本轮协作格式用 report 汇报真实结果、验证证据或阻塞原因。"
      target(task.assignedToMemberId)
      break
    }
    case "quote":
    case "combine": {
      const origin = d.messages.find((m) => m.id === id)
      const list =
        op === "quote"
          ? [origin]
          : [origin, ...d.messages.filter((m) => m.parentMessageId === id && m.senderKind === "member")]
      const quote = list
        .map(
          (m) => "【" + (m.senderKind === "human" ? uiLanguage.translate("我") : member(m.senderMemberId)?.name || uiLanguage.translate("成员")) + "】\n" + m.text,
        )
        .join("\n\n")
      const box = $("#input")
      const content =
        (box.value ? box.value + "\n\n" : "") +
        quote +
        "\n\n" +
        (op === "combine" ? uiLanguage.translate("请综合上述回复，列出共识、分歧和你建议的下一步。") : "")
      if (content.length > 64000) return toast("引用内容过长，请复制所需部分")
      box.value = content
      box.dispatchEvent(new Event("input"))
      box.scrollTop = box.scrollHeight
      if (op === "combine")
        modal(
          "选择汇总人",
          "<p>原问题和回复已放入草稿，确认后再发送。</p>" +
            active()
              .map((m) => btn("reply", av(m.agent.runtime) + name(m.id), m.id, "line"))
              .join(""),
        )
      else box.focus()
      break
    }
    case "copy":
      await navigator.clipboard.writeText(d.messages.find((m) => m.id === id).text)
      toast("已复制")
      break
    case "latest":
      return bottom(true)
    case "hideChatBanner":
      if (room) {
        chatBannerHidden.add(room)
        saveChatBannerHidden()
      }
      render(data)
      return
    case "chatOlder": {
      if (room) {
        chatBannerHidden.delete(room)
        saveChatBannerHidden()
      }
      const total = d.messages.length
      const next = chatVisible(total) + CHAT_PAGE
      chatLimits.set(room, next >= total ? Infinity : next)
      chatAutoGrow.delete(room)
      const visible = chatVisible(total)
      feedRevealId = d.messages[Math.max(0, total - visible)]?.id || ""
      stick = false
      feedDetached = true
      feedIntentSeq++
      render(data)
      return
    }
    case "chatOlderAll": {
      if (room) {
        chatBannerHidden.delete(room)
        saveChatBannerHidden()
      }
      chatLimits.set(room, Infinity)
      chatAutoGrow.delete(room)
      feedRevealId = d.messages[0]?.id || ""
      stick = false
      feedDetached = true
      feedIntentSeq++
      render(data)
      return
    }
    case "foldChat":
      chatLimits.delete(room)
      chatAutoGrow.delete(room)
      feedRevealId = ""
      feedIntentSeq++
      stick = true
      feedDetached = false
      unread = false
      if (room) {
        chatBannerHidden.delete(room)
        saveChatBannerHidden()
      }
      render(data)
      return
    case "prompt":
      $("#input").value = uiLanguage.translate(id).replaceAll("\\n", "\n")
      $("#input").focus()
      hint()
      break
    case "jobs":
      modal(
        "正在工作",
        d.jobs
          .map((j) =>
            btn(
              "member",
              `<strong>${name(j.member)}</strong><p>${esc(j.preview || (j.started ? "等待工具回复…" : "排队中"))}</p>`,
              j.member,
              "card",
            ),
          )
          .join(""),
      )
      break
    case "stage":
      modal(
        "启动阶段",
        form(
          "stage",
          '<label>阶段目标<textarea name="goal" rows="5" placeholder="说明需要交付的结果、允许范围和验收要求" required></textarea></label><p>' +
            (d.lean
              ? "启动只通知主策一次，由主策按需派工。执行者自测后逐层提交简报，最终由你验收。"
              : "启动会立即通知管理者。管理者可以分派任务，检查结果后提交给你验收。") +
            "</p>",
          "启动阶段",
        ),
      )
      {
        const stageForm = $("#dialog form[data-op=stage]")
        if (stageForm) attachGoalDrop(stageForm, stageForm.querySelector("textarea[name=goal]"))
      }
      break
    case "decision":
      decision(id)
      break
    case "resolve": {
      const [decision, option] = id.split("|")
      return act("resolve", { decision, option, task: $("#redo-task")?.value, note: $("[name=note]").value })
    }
    case "artifact": {
      const a = await api(op, { artifact: id })
      modal(
        "共享产物",
        d.artifacts.find((t) => t.id === id)?.mimeType === "text/x-diff"
          ? diffHTML(a.text)
          : `<pre>${esc(a.text)}</pre>`,
      )
      break
    }
    case "confirmRoomArchive":
      return manageRoom("archive", id)
    case "confirmRoomRestore":
      return manageRoom("restore", id)
    case "confirmRoomDelete":
      return manageRoom("deleteRoom", id)
    case "restore":
    case "pause":
    case "resume":
    case "resumeStage":
      return act(op)
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]")
  if (b) {
    e.preventDefault()
    click(b.dataset.do, b.dataset.id || "").catch((err) => toast(err.message))
  }
})
document.addEventListener("submit", (ev) => {
  ev.preventDefault()
  const form = ev.target,
    f = new FormData(form),
    fields = Object.fromEntries(f)
  if (form.dataset.op === "create") fields.team = f.getAll("team")
  if (form.dataset.op === "startFlow") fields.revision = Number(fields.revision)
  fields.login = f.get("login") === "on"
  act(form.dataset.op, fields)
})
document.addEventListener("change", (e) => {
  if (e.target.name === "runtime") {
    $("#model").innerHTML = selectionHTML(e.target.value)
    $("[name=session]").value = ""
  }
  if (e.target.id === "target") {
    hint()
    saveDraftLater()
  }
})
$("#feed").onscroll = () => {
  const el = $("#feed")
  if (performance.now() < feedAutoUntil) return
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight
  if (feedDetached) stick = distance <= 2
  else stick = distance <= 48
  if (stick && feedDetached) feedDetached = false
  if (stick && chatAutoGrow.has(room)) {
    chatAutoGrow.delete(room)
    chatLimits.delete(room)
    unread = false
    render(data)
    return
  }
  if (stick && unread) {
    unread = false
    render(data)
  }
}
$("#feed").addEventListener("scrollend", () => {
  feedAutoUntil = 0
  const el = $("#feed")
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight
  if (feedDetached) stick = distance <= 2
  else stick = distance <= 48
  if (stick && feedDetached) feedDetached = false
})
const feedScrollKeys = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " ", "Spacebar"])
function cancelFeedAuto() {
  const feed = $("#feed")
  if (feed && performance.now() < feedAutoUntil && typeof feed.scrollTo === "function") {
    try {
      feed.scrollTo({ top: feed.scrollTop, behavior: "instant" })
    } catch {}
  }
  feedAutoUntil = 0
}
for (const eventName of ["wheel", "touchstart", "pointerdown"]) {
  window.addEventListener(
    eventName,
    (ev) => {
      feedIntentSeq++
      cancelFeedAuto()
      if (ev.target instanceof Element && ev.target.closest("#feed")) {
        stick = false
        feedDetached = true
      }
    },
    { passive: true },
  )
}
window.addEventListener(
  "keydown",
  (ev) => {
    cancelFeedAuto()
    const target = ev.target
    const editable = target instanceof Element && target.closest("input,textarea,select,[contenteditable='true']")
    if (editable || !feedScrollKeys.has(ev.key)) return
    if (
      target instanceof Element &&
      target.closest("button,a,[role=button],summary,label")
    )
      return
    const scoped =
      target === document.body ||
      target === document.documentElement ||
      (target instanceof Element && !!target.closest("#feed"))
    if (!scoped) return
    const feed = $("#feed")
    const beforeTop = feed ? feed.scrollTop : 0
    const previousDetached = feedDetached
    const previousStick = stick
    const intent = ++feedIntentSeq
    const startRoom = room
    stick = false
    feedDetached = true
    setTimeout(() => {
      if (intent !== feedIntentSeq || room !== startRoom) return
      const current = $("#feed")
      if (!current) return
      if (current.scrollTop === beforeTop) {
        feedDetached = previousDetached
        stick = previousStick
      } else if (feedDetached) reattachFeedIfBottom()
    }, 0)
  },
  { passive: true },
)
window.addEventListener(
  "keyup",
  (ev) => {
    if (feedScrollKeys.has(ev.key)) reattachFeedIfBottom()
  },
  { passive: true },
)
window.addEventListener("resize", () => {
  if (stick) pinFeedBottom()
})
window.visualViewport?.addEventListener("resize", () => {
  if (stick) pinFeedBottom()
})
if (typeof ResizeObserver === "function") {
  const feedObserver = new ResizeObserver(() => {
    if (stick) pinFeedBottom()
  })
  for (const selector of ["#bottom", "#runbar"]) {
    const el = $(selector)
    if (el) feedObserver.observe(el)
  }
}
$("#input").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}
$("#input").oninput = (e) => {
  const box = e.target
  saveDraftLater()
  queueInputFit()
  if (e.data === "@" && box.value === "@" && !(d.flow && d.run)) {
    box.value = ""
    inputFitLength = -1
    queueInputFit()
    modal(
      "选择收件人",
      (d.lean || d.flow ? "" : btn("reply", "所有成员", "all", "line")) +
        active()
          .map((m) => btn("reply", av(m.agent.runtime) + name(m.id), m.id, "line"))
          .join("") +
        btn("reply", "仅记录", "note", "line"),
    )
  }
  hint()
}
$("#modal").addEventListener("click", (e) => {
  if (e.target === $("#modal") && !$("#studio")) $("#modal").close()
})
$("#modal").addEventListener("close", stopUpdatePoll)
matchMedia("(max-width: 1060px)").addEventListener("change", closeSides)
matchMedia("(max-width: 780px)").addEventListener("change", closeSides)
uiLanguage.init()
window.addEventListener("rooms-language", () => {
  dayFormat = new Intl.DateTimeFormat(uiLanguage.locale)
  timeFormat = new Intl.DateTimeFormat(uiLanguage.locale, { hour: "2-digit", minute: "2-digit" })
  if (data) render(data)
})
readSavedDrafts()
refresh()
setInterval(refresh, 1800)
setInterval(() => {
  for (const el of document.querySelectorAll("[data-since]")) el.textContent = clarifyElapsed(el.dataset.since)
  for (const el of document.querySelectorAll("[data-quiet-since]")) {
    const seconds = Math.max(0, Math.round((Date.now() - (Number(el.dataset.quietSince) || Date.now())) / 1000))
    el.textContent = uiLanguage.translate("已 {0} 秒无新输出").replace("{0}", String(seconds))
  }
  if (!pointerHeld) renderRunbar()
  if (d?.flow && d.run?.persistent && d.run.persistentDeadlineAt && persistentDeadlinePassed(d.run)) {
    if (d.run.state === "paused") {
      const controls = $("#controls")
      if (controls && !controls.querySelector('[data-do="restartRun"]')) put("#controls", flowControls())
    }
    const side = $("#side")
    if (side && tab !== "产物" && !side.querySelector(".run-expired")) put("#side", sideHTML())
  }
}, 1000)
void updateRequest("updateCheck")
setInterval(() => void updateRequest("updateCheck"), 60 * 60 * 1000)
setInterval(guardUi, 1200)

function rChief() {
  return d.room.rootManagerMemberId
}
function orderedTeam(team) {
  const ordered = []
  function visit(parent) {
    for (const m of team.filter((m) => m.supervisor === parent && !ordered.includes(m))) {
      ordered.push(m)
      visit(m.id)
    }
  }
  visit(null)
  return ordered.concat(team.filter((m) => !ordered.includes(m)))
}
function positionEditor(m = {}) {
  const parent = m.supervisor || rChief()
  return (
    `<label>岗位<input name="job" maxlength="40" placeholder="例如：前端工程师" value="${esc(m.job)}"></label>
 <label>职责<textarea name="duty" rows="3" maxlength="600" placeholder="负责的模块、工作方法与交付要求">${esc(m.duty)}</textarea></label>` +
    (d.lean && m.id !== rChief()
      ? `<label>向谁汇报<select name="supervisor">${active()
          .filter((n) => n.id !== m.id)
          .map((n) => `<option value="${n.id}" ${parent === n.id ? "selected" : ""}>${esc(n.name)}</option>`)
          .join("")}</select></label>`
      : "")
  )
}
function leanWelcome() {
  const groups = new Set(
    active()
      .map((m) => m.supervisor)
      .filter((id) => id && id !== rChief()),
  ).size
  return `<div class="welcome lean-welcome">
 <div class="org">${av(member(rChief()).agent.runtime)}<span></span><div>${active()
   .filter((m) => m.id !== rChief())
   .map((m) => av(m.agent.runtime))
   .join("")}</div></div>
 <h1>由${name(rChief())}规划，按需派工</h1>
 <p>${active().length - 1} 个执行岗 · ${groups ? groups + " 个组长逐层汇总" : "直接汇总"}<br>执行者自测并提交差异，主策不自动复查。</p>
 <div class="suggest">${btn("stage", icon("play", 16) + "启动阶段", "", "primary")}${btn("usage", icon("sliders", 16) + "查看调用量")}</div>
 </div>`
}
function usageStrip() {
  const total = d.stats.reduce((n, t) => n + t.calls, 0)
  const plans = d.stats.reduce((n, t) => n + t.plans, 0)
  return btn(
    "usage",
    `<span>房间调用 · ${total} 次</span><span>${d.lean || d.flow ? "规划 " + plans + " 次" : "用量明细"} ${icon("arrow", 13)}</span>`,
    "",
    "usage-strip",
  )
}
function usageDialog() {
  modal(
    "模型调用与用量",
    `<p>按房间累计。调用次数按发起的命令计，包含失败请求。Token 仅统计工具返回用量的轮次，缓存命中包含在输入中。</p>` +
      (d.stats
        .map(
          (t) =>
            `<div class="card"><strong>${name(t.member)} · ${t.calls} 次${t.briefs ? "（含 " + t.briefs + " 次简报评议）" : ""}</strong><p>${t.counted ? "输入 " + t.input.toLocaleString() + " · 输出 " + t.output.toLocaleString() + " · 命中缓存 " + t.cached.toLocaleString() : "工具未提供可统计的单轮用量"}</p><small>${t.counted} / ${t.calls} 轮有用量数据</small></div>`,
        )
        .join("") || empty("尚未调用", "创建团队不会启动模型。")),
  )
}
function reportHTML(r) {
  return `<p class="text">${esc(r.text)}</p>${r.summary ? `<p>验证 · ${esc(r.checks || "未提供")}<br>风险 · ${esc(r.risks || "未说明")}</p><small>${esc(r.summary)}</small>` : ""}${r.artifact ? btn("artifact", icon("file", 14) + "查看 diff", r.artifact, "plain") : ""}`
}
function briefHTML(x) {
  const tasks = d.tasks.filter((t) => x.taskIds.includes(t.id))
  return `<div class="brief"><p>以下为执行者提交的证据，请核验后决定。</p>
 ${tasks
   .map(
     (t) =>
       `<details><summary>${name(t.assignedToMemberId)} · ${esc(t.objective)}</summary>${d.reports
         .filter((r) => r.taskId === t.id && r.createdAt <= x.createdAt)
         .slice(-1)
         .map(reportHTML)
         .join("")}</details>`,
   )
   .join("")}
 ${
   x.state === "pending"
     ? `<div class="mode"><div><strong>可选 · 主策评议</strong><p>一次独立调用，只提供目标和简报，不附原始 diff 或历史会话。不会替你验收。</p>${d.reviewed === x.id ? "<strong>已评议 · 建议见房间消息</strong>" : btn("brief", "请主策只看简报", x.id, "muted")}</div></div>
 <label>返工对象（退回时选择）<select id="redo-task"><option value="">选择任务</option>${tasks.map((t) => `<option value="${t.id}">${name(t.assignedToMemberId)} · ${esc(t.objective)}</option>`).join("")}</select></label>`
     : ""
 }</div>`
}
function diffHTML(text) {
  return (
    '<section id="patch"><small>本轮相对执行前基线的变更节选，仅供核对。</small><pre>' +
    text
      .split("\n")
      .map(
        (line) =>
          `<span class="${line.startsWith("+") ? "ins" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "pos" : ""}">${esc(line)}</span>`,
      )
      .join("") +
    "</pre></section>"
  )
}
