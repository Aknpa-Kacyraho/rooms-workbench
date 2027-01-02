import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const read = (file: string) => readFileSync(new URL("../" + file, import.meta.url), "utf8")
const app = read("web/app.js")
const studio = read("web/studio.js")
function section(source: string, start: string, end: string) {
  const a = source.indexOf(start)
  const b = source.indexOf(end, a)
  assert.ok(a >= 0 && b > a)
  return source.slice(a, b)
}
const source = section(app, "const icons =", "document.querySelectorAll") +
  section(app, "const esc =", "const key = location") +
  section(studio, "function lobbyHome()", "function flowPath(") +
  section(app, "function findRoom()", "function bindApiSettings()")
const rooms = [
  { id: "home", name: "协作大厅" },
  { id: "1", name: "Idle" },
  { id: "2", name: "Hidden", archivedAt: 100 },
  { id: "3", name: "Active", active: true },
  { id: "4", name: "Decide <img>", pending: 1 },
].map((r) => ({ pending: 0, active: false, count: 2, ...r }))
const base = { room: "home", data: { rooms, tools: [] }, uiLanguage: { translate: (v: string) => v } }

test("大厅优先待决与运行房间，过滤归档，转义房间名，保留所有创建入口", () => {
  const html = runInNewContext(source + "lobbyHome()", base)
  assert.ok(html.indexOf("Decide &lt;img&gt;") < html.indexOf("Active"))
  assert.ok(html.indexOf("Active") < html.indexOf("Idle"))
  assert.doesNotMatch(html, /Hidden|协作大厅|<img>/)
  for (const action of ["quick","gallery","studio","classic","tools","findRoom"])
    assert.ok(html.includes('data-do="' + action + '"'))
  assert.match(html, /尚未检测到工具/)
})

test("房间搜索过滤名称，方向键切换，回车选择，组合输入不误触", () => {
  let selected = -1
  const field: any = { value: "", focus() {} }
  const list = { innerHTML: "", querySelector: () => true,
    children: [0,1].map((i) => ({
      classList: { add() {}, remove() {} }, scrollIntoView() {}, click() { selected = i },
    })) }
  runInNewContext(source + "findRoom()", { ...base, modal() {}, closeSides() {},
    $: (q: string) => q === "#room-results" ? list : field })
  assert.doesNotMatch(list.innerHTML, /Hidden/)
  const key = (key: string, isComposing = false) => field.onkeydown({ key, isComposing, preventDefault() {} })
  key("ArrowUp")
  key("Enter", true)
  assert.equal(selected, -1)
  key("Enter")
  assert.equal(selected, 1)
  field.value = " aCTiVe "
  field.oninput()
  assert.match(list.innerHTML, /Active/)
  assert.doesNotMatch(list.innerHTML, /Idle/)
  field.value = "zzzz"
  field.oninput()
  assert.match(list.innerHTML, /没有匹配/)
})

test("设置切换只隐藏非当前页，工具入口直达连接页", () => {
  const tabs = ["general","tools","api"].map((pref) => ({dataset:{pref}, setAttribute() {}, onclick() {} }))
  const panels = tabs.map((t) => ({dataset:{page:t.dataset.pref}, hidden:false}))
  runInNewContext(source + 'openSettings("tools")', { ...base, modal() {}, settingsToolsHTML() {}, apiSettingsHTML() {},
    renderUpdates() {}, updateRequest() {}, startUpdatePoll() {}, bindApiSettings() {}, $: () => ({}),
    document: {querySelectorAll: (q: string) => q.includes("data-page") ? panels : tabs} })
  assert.deepEqual(panels.map((p) => p.hidden), [true,false,true])
  tabs[2].onclick()
  assert.deepEqual(panels.map((p) => p.hidden), [true,true,false])
})

test("大厅图形同时包含在网页白名单与桌面分发清单", () => {
  assert.match(read("web/workspace.svg"), /<svg /)
  assert.match(read("src/server.ts"), /"\/workspace\.svg", "workspace\.svg"/)
  assert.match(read("scripts/build-desktop.ps1"), / workspace\.svg /)
})

test("Markdown 脚本同时包含在网页白名单与桌面分发清单", () => {
  assert.match(read("src/server.ts"), /"\/markdown\.js", "markdown\.js"/)
  assert.match(read("scripts/build-desktop.ps1"), / markdown\.js /)
  assert.match(read("web/index.html"), /<script src="\/markdown\.js" defer><\/script>/)
})

test("更新代理与下载辅助脚本包含在桌面分发清单", () => {
  assert.match(read("scripts/build-desktop.ps1"), / proxy\.ts /)
  assert.match(read("scripts/build-desktop.ps1"), / update-fetch\.ts /)
  assert.match(read("scripts/build-desktop.ps1"), / clarify\.ts /)
  assert.match(read("src/updates.ts"), /from "\.\/proxy\.ts"/)
  assert.match(read("src/updates.ts"), /--use-env-proxy/)
})

test("共享项目根模块被核心路径使用并包含在桌面分发清单", () => {
  assert.match(read("scripts/build-desktop.ps1"), / project-root\.ts /)
  for (const file of [
    "src/diff.ts",
    "src/flow.ts",
    "src/handoff.ts",
    "src/isolation.ts",
    "src/controls.ts",
    "src/workbench.ts",
  ])
    assert.match(read(file), /from "\.\/project-root\.ts"/, file)
})

test("需求澄清面板、排队消息与运行状态栏已接线", () => {
  const html = read("web/index.html")
  assert.match(html, /id="clarify"/)
  assert.match(html, /id="queue"/)
  assert.match(html, /id="runbar"/)
  assert.match(app, /submitClarification/)
  assert.match(app, /approveClarification/)
  assert.match(app, /recallMessage/)
  assert.match(app, /updateNotifications/)
  assert.match(read("src/workbench.ts"), /from "\.\/clarify\.ts"/)
})

test("聊天输入框接线覆盖粘贴附件、Markdown 渲染与长消息折叠", () => {
  assert.match(app, /composer\.addEventListener\("paste"/)
  assert.match(app, /document\.addEventListener\("paste"/)
  assert.match(app, /renderMarkdown\(raw\)/)
  assert.match(app, /class="md-body/)
  assert.match(app, /case "toggleMsg"/)
})

test("更新对话框显示下载进度条并轮询状态", () => {
  assert.match(app, /class="update-bar"/)
  assert.match(app, /startUpdatePoll\(\)/)
  assert.match(app, /update-progress/)
  assert.match(read("web/style.css"), /\.update-bar/)
  assert.match(read("web/i18n-main.js"), /正在下载更新 \{0\} \/ \{1\}/)
})

test("更新进度按准备、下载、校验和重启阶段渲染", () => {
  const start = app.indexOf("let updateState")
  const end = app.indexOf("async function updateRequest")
  assert.ok(start >= 0 && end > start)
  const fill = { style: { width: "" } }
  const dot = { hidden: false }
  const box: any = { innerHTML: "", querySelector: () => fill }
  const context = {
    $: (selector: string) => selector === "#updates" ? box : dot,
    esc: (value: unknown) => String(value),
    uiLanguage: { translate: (value: string) => value, locale: "zh-CN" },
  }
  const draw = (state: unknown, applying: boolean, message = "") =>
    runInNewContext(
      `{ ${app.slice(start, end)}
      updateState=${JSON.stringify(state)};updateApplying=${applying};updatePending=${applying};updateMessage=${JSON.stringify(message)};renderUpdates() }`,
      context,
    )
  const base = {
    checked: Date.now(), desktop: true, auto: true, applying: true, progress: null,
    app: { current: "0.27.6", next: "0.27.7" }, skills: { current: "1.1.0" },
  }
  draw(base, true)
  assert.match(box.innerHTML, /正在准备更新…/)
  draw({ ...base, progress: { stage: "downloading", received: 1024 * 1024, total: 4 * 1024 * 1024 } }, true)
  assert.match(box.innerHTML, /正在下载更新 1\.0 MB \/ 4\.0 MB/)
  assert.match(box.innerHTML, /25%/)
  assert.equal(fill.style.width, "25%")
  fill.style.width = ""
  draw({ ...base, progress: { stage: "verifying", received: 4 * 1024 * 1024, total: 4 * 1024 * 1024 } }, true)
  assert.match(box.innerHTML, /正在校验安装包…/)
  assert.match(box.innerHTML, /update-bar busy/)
  assert.equal(fill.style.width, "")
  draw({ ...base, progress: { stage: "restarting", received: 4 * 1024 * 1024, total: 4 * 1024 * 1024 } }, false, "已校验安装包，正在重启…")
  assert.match(box.innerHTML, /已校验安装包，正在重启…/)
  assert.doesNotMatch(box.innerHTML, /正在下载更新/)
})

test("桌面窗口使用持久配置，关闭后保留草稿与通知设置；托盘不可用时正常退出", () => {
  const cs = read("scripts/Rooms.cs")
  assert.match(cs, /Path\.Combine\(Root, "\.tmp", "webview"\)/)
  assert.doesNotMatch(cs, /Directory\.Delete\(userData/)
  assert.match(cs, /trayReady = true/)
  assert.match(cs, /!allowClose && trayReady && ready/)
  assert.match(cs, /Local\\\\Rooms-Activate-/)
  assert.match(read("src/desktop.ts"), /edge-profile/)
})

test("长聊天展开历史、切房上传进度与澄清提交状态修复保持有效", () => {
  assert.match(app, /feedRevealId = d\.messages\[Math\.max\(0, total - visible\)\]\?\.id/)
  assert.match(app, /if \(feedRevealId\)[\s\S]*?getElementById\("msg-" \+ feedRevealId\)/)
  assert.match(app, /if \(changed \|\| firstLoad\) renderFiles\(\)/)
  assert.match(app, /finally \{\s*clarifyBusy = ""\s*renderClarify\(true\)\s*\}/)
  assert.match(app, /clarifyState\.goalDraft/)
  assert.match(app, /正在上传附件 \{0\}%，完成后即可发送/)
  assert.match(app, /document\.hasFocus\(\)/)
  assert.match(app, /feedScrollKeys[\s\S]*?closest\("#feed"\)\) \{\s*stick = false\s*feedDetached = true/)
  assert.match(read("web/style.css"), /#clarify \{ max-height: max\(120px, min\(45dvh/)
})

test("长聊天与长输入不会重复阻塞主线程", () => {
  assert.match(app, /requestAnimationFrame\(fitInput\)/)
  assert.doesNotMatch(app, /box\.style\.height = "auto"/)
  assert.match(app, /box\.offsetHeight >= 179 && length >= inputFitLength/)
  assert.match(app, /text === lastStateText/)
  assert.match(app, /feedSignature/)
  assert.match(app, /markdownCache/)
  assert.match(app, /const CHAT_PAGE = 30/)
  assert.match(app, /const FOLD_PREVIEW = 1400/)
  assert.match(app, /chat-compressed/)
  assert.match(app, /chatOlderAll/)
  assert.match(app, /feedStartId/)
  assert.match(app, /feedAutoUntil/)
  assert.match(app, /renderFeed\(false, true\)/)
  assert.match(app, /box\.scrollTop = atBottom \? box\.scrollHeight : top/)
  assert.match(read("web/style.css"), /#input \{[\s\S]*?max-height: 180px;[\s\S]*?overflow-y: auto;/)
  assert.match(read("web/style.css"), /#feed \{[\s\S]*?overflow-anchor: none;[\s\S]*?overscroll-behavior: contain;/)
  assert.match(read("web/style.css"), /#queue \{[\s\S]*?max-height: min\(30dvh, 220px\);[\s\S]*?overflow-y: auto;/)
  assert.match(app, /\.chat-compressed/)
  assert.match(read("web/style.css"), /\.chat-compressed \{[\s\S]*?position: sticky;/)
  assert.match(read("web/i18n-main.js"), /已折叠较早的 \{0\} 条消息/)
})

test("折叠消息提示可以隐藏并按房间记住，输入框上方保留展开入口", () => {
  assert.match(app, /CHAT_BANNER_KEY = "rooms\.chatBannerHidden"/)
  assert.match(app, /const chatBannerHidden = /)
  assert.match(app, /chatBannerHidden\.has\(room\) \? "h" : "v"/)
  assert.match(app, /if \(hidden > 0 && !chatBannerHidden\.has\(room\)\)/)
  assert.match(app, /btn\("hideChatBanner", "隐藏", "", "small plain", "隐藏折叠提示"\)/)
  assert.match(app, /chatHidden > 0 && chatBannerHidden\.has\(room\)[\s\S]*?btn\("chatOlder", "展开更早的 "/)
  assert.match(app, /case "hideChatBanner":[\s\S]*?chatBannerHidden\.add\(room\)[\s\S]*?saveChatBannerHidden\(\)[\s\S]*?render\(data\)/)
  for (const action of ["chatOlder", "chatOlderAll", "foldChat"])
    assert.match(app, new RegExp(`case "${action}":[\\s\\S]*?chatBannerHidden\\.delete\\(room\\)[\\s\\S]*?saveChatBannerHidden\\(\\)`))
  assert.match(read("web/i18n-main.js"), /\["隐藏","Hide"\]/)
  assert.match(read("web/i18n-main.js"), /\["隐藏折叠提示","Hide collapsed-messages bar"\]/)
})

test("聊天滚动区不做整块位移动画，运行栏静默计时原地更新", () => {
  assert.doesNotMatch(app, /enter\(\$\("#feed"\)/)
  assert.doesNotMatch(app, /enter\(\$\("#side"\)/)
  assert.match(app, /job\.at \|\| 0/)
  assert.match(app, /data-quiet-since/)
  assert.match(app, /querySelectorAll\("\[data-quiet-since\]"\)/)
  const css = section(read("web/style.css"), ".chat-compressed {", ".chat-compressed span {")
  assert.match(css, /position: sticky;/)
  assert.doesNotMatch(css, /backdrop-filter/)
})

test("交互可靠性：遮罩无滤镜与退出过渡、无高危整块动画、增量节点与生命周期清理", () => {
  const css = read("web/style.css")
  const studioCss = read("web/studio.css")
  assert.doesNotMatch(css, /backdrop-filter/)
  assert.doesNotMatch(studioCss, /backdrop-filter/)
  assert.doesNotMatch(css, /allow-discrete/)
  const toast = section(css, "#toast {", "#veil {")
  assert.match(toast, /pointer-events: none;/)
  assert.doesNotMatch(css, /aside \{\s*transition: margin-right/)
  assert.doesNotMatch(css, /transition: translate 235ms/)
  assert.doesNotMatch(css, /#inspector \{\s*will-change/)
  assert.doesNotMatch(css, /miSecIn|miHeadIn/)
  assert.match(app, /window\.matchMedia\("\(max-width: 1060px\)"\)\.matches/)
  assert.match(app, /pointerHeld = true/)
  assert.match(app, /if \(pointerHeld\) \{\s*refreshPending = true/)
  assert.match(app, /function runbarJobHtml/)
  assert.match(app, /function syncRunbarJobs/)
  assert.match(app, /data-job-id/)
  assert.match(app, /function paintUploadChip/)
  assert.match(app, /const fileNodes = new Map\(\)/)
  assert.match(app, /feedDetached = true/)
  const org = read("web/org.js")
  assert.match(org, /return \(\) => cleanup\.abort\(\)/)
  assert.match(org, /return \(\) => \{\s*release\(\)\s*observer\.disconnect\(\)\s*cleanup\.abort\(\)\s*\}/)
  assert.match(app, /reattachFeedIfBottom/)
  assert.match(app, /pointerHoldId = e\.pointerId/)
  assert.match(app, /pointerActiveAt/)
  assert.match(app, /event\.pointerId !== pointerHoldId/)
  assert.match(app, /current\.scrollTop === beforeTop/)
  assert.match(read("web/studio.js"), /closed = true[\s\S]*?overlay\.hidden = true[\s\S]*?overlay\.innerHTML = ""/)
  assert.match(app, /window\.addEventListener\("resize", closeCtxMenu\)/)
  assert.match(app, /window\.addEventListener\(\s*"scroll",[\s\S]*?ctxMenu\.contains\(e\.target\)[\s\S]*?closeCtxMenu\(\)/)
  assert.match(app, /\(event\.buttons & 1\) !== 0/)
  assert.match(app, /feedIntentSeq/)
  assert.match(app, /const dragResetHandlers = new Set\(\)/)
  assert.match(app, /const resetAllDragStates = \(\) => \{/)
  assert.match(app, /dragResetHandlers\.add\(\{ element: composer, reset: resetDrag \}\)/)
  assert.match(app, /dragResetHandlers\.add\(\{ element: form, reset: resetDrag \}\)/)
  assert.doesNotMatch(read("scripts/Rooms.cs"), /ShowBalloonTip/)
})

test("所有滚动区使用统一细圆角滚动条并去掉系统箭头", () => {
  const css = read("web/style.css") + read("web/studio.css") + read("web/team.css")
  assert.match(css, /\*::-webkit-scrollbar \{[\s\S]*?width: 8px;[\s\S]*?height: 8px;/)
  assert.match(css, /\*::-webkit-scrollbar-thumb \{[\s\S]*?border-radius: 999px;/)
  assert.match(css, /\*::-webkit-scrollbar-button,\s*\*::-webkit-scrollbar-corner \{[\s\S]*?display: none;/)
  assert.match(css, /nav \*::-webkit-scrollbar-thumb/)
  assert.doesNotMatch(css, /scrollbar-width:\s*thin/)
  assert.match(read("web/i18n-main.js"), /压缩聊天记录/)
})

test("设计器自动编排按钮、系统步骤识别与岗位增补提示已接线", () => {
  const studioSource = read("web/studio.js")
  assert.match(studioSource, /b\("auto",/)
  assert.match(studioSource, /autoSteps\(spec, reviewerEnabled\)/)
  assert.match(studioSource, /const isAuto = \(s\) =>[\s\S]*?auto-integrate[\s\S]*?auto-final-qa[\s\S]*?auto-review/)
  assert.match(studioSource, /\["auto-integrate", "auto-final-qa", "auto-review"\]\.includes\(step\.id\)/)
  assert.match(studioSource, /const AUTO_INSTRUCTIONS = \{[\s\S]*?VERDICT/)
  assert.match(read("web/i18n-studio.js"), /当前为自动编排/)
  assert.match(read("web/i18n-errors.js"), /最多 12 步/)
  assert.match(read("src/workflow-ai.ts"), /workflowRepairPrompt/)
  assert.match(read("src/workbench.ts"), /workflowRepairPrompt/)
  assert.match(read("src/flow.ts"), /增岗提示/)
})

test("持续模式设置、确认提示、安全状态与桌面分发清单已接线", () => {
  const controls = read("web/controls.js")
  assert.match(controls, /name="persistent"/)
  assert.match(controls, /num\("persistentHours"/)
  assert.match(controls, /num\("reviewRounds"[^\n]*locked\)/)
  assert.match(controls, /num\("persistentHours"[^\n]*locked\)/)
  assert.match(controls, /持续模式已开启/)
  assert.match(read("src/persistent.ts"), /PERSISTENT_STALL_LIMIT = 3/)
  assert.match(read("src/controls.ts"), /persistentHours/)
  assert.match(read("src/store.ts"), /persistent_deadline_at/)
  assert.match(read("src/workbench.ts"), /armPersistentRecovery/)
  assert.match(read("src/flow.ts"), /persistent_stalled/)
  assert.match(read("web/studio.js"), /确认并启动持续模式/)
  assert.match(read("web/studio.js"), /data-st="leaveAuto"/)
  assert.match(read("web/studio.js"), /case "leaveAuto":/)
  assert.match(read("web/studio.js"), /el\.dataset\.st === "aiWorkflowRun"/)
  assert.match(read("web/app.js"), /持续模式/)
  assert.match(read("web/app.js"), /startingPersistent[\s\S]*?persistentLaunchNotice/)
  assert.match(read("web/i18n-controls.js"), /持续模式（谨慎开启）/)
  assert.match(read("scripts/build-desktop.ps1"), / persistent\.ts /)
})

test("持续模式运行栏按暂停类型展示真实原因，并显示追加额度与截止状态", () => {
  const start = app.indexOf("function wakeTopUpFor")
  const end = app.indexOf("function copyDiagnostics")
  assert.ok(start >= 0 && end > start)
  const source = app.slice(start, end)
  const evalInfo = (d: unknown) =>
    runInNewContext(source + "\nrunbarInfo()", {
      d,
      name: (id: string) => id,
      uiLanguage: { translate: (v: string) => v, locale: "zh-CN" },
    })
  const limit = "本轮已达到 1000 次安全调用上限，已暂停等待你决定是否追加额度后继续。"
  const budget = evalInfo({
    run: { state: "paused", persistent: true, usedWakes: 1000, maxAutoWakes: 1000, updatedAt: Date.now() },
    pause: { kind: "persistent_limit", title: "持续模式已达到安全调用上限", detail: limit },
    controls: { settings: { wakeBudget: 0 } },
  })
  assert.equal(budget.detail, limit)
  assert.equal(budget.topUp, 1000)
  const stalledDetail = "连续 3 次在「单轮超时」上未检测到项目文件变化或有效进展，已暂停等待你检查。"
  const stalled = evalInfo({
    run: { state: "paused", persistent: true, usedWakes: 10, maxAutoWakes: 1000, updatedAt: Date.now() },
    pause: { kind: "persistent_stalled", title: "持续模式已暂停：连续无进展", detail: stalledDetail },
  })
  assert.equal(stalled.detail, stalledDetail)
  const expired = evalInfo({
    run: {
      state: "paused",
      persistent: true,
      usedWakes: 10,
      maxAutoWakes: 1000,
      persistentDeadlineAt: Date.now() - 1000,
      updatedAt: Date.now(),
    },
    pause: { kind: "manual", title: "已手动暂停", detail: "已手动暂停持续模式；点击恢复继续未完成的步骤。" },
  })
  assert.equal(expired.deadline, true)
  assert.equal(expired.title, "持续模式已达最长运行时间")
  assert.equal(expired.detail, "已到最长运行时间，请结束本轮并重新启动")
  assert.equal(expired.topUp, 0)
  const timeout = evalInfo({
    run: { state: "paused", updatedAt: Date.now() },
    pause: { kind: "timeout", title: "单轮等待超时", detail: "请求超时" },
  })
  assert.match(timeout.detail, /网络较慢/)
})

test("持续模式按钮按截止时间和调用上限显示对应动作", () => {
  const studio = read("web/studio.js")
  const start = studio.indexOf("function flowControls()")
  const end = studio.indexOf("function flowMenu()")
  assert.ok(start >= 0 && end > start)
  const source = studio.slice(start, end)
  const render = (d: unknown, deadlinePassed: boolean) =>
    runInNewContext(source + "\nflowControls()", {
      d,
      btn: (op: string, label: string) => `<button data-do="${op}">${label}</button>`,
      icon: () => "",
      persistentDeadlinePassed: () => deadlinePassed,
      wakeTopUpFor: (run: any) => (run?.persistent ? 1000 : 100),
    })
  const base = {
    clarification: null,
    room: { archivedAt: null },
    jobs: [],
    flow: { waiting: false },
    controls: { settings: { wakeBudget: 0 } },
  }
  const expired = render(
    {
      ...base,
      run: { state: "paused", persistent: true, usedWakes: 10, maxAutoWakes: 1000, persistentDeadlineAt: 1 },
    },
    true,
  )
  assert.match(expired, /data-do="restartRun"/)
  assert.match(expired, /开始新一轮/)
  assert.doesNotMatch(expired, /data-do="resume"/)
  const atLimit = render(
    {
      ...base,
      run: { state: "paused", persistent: true, usedWakes: 1000, maxAutoWakes: 1000 },
    },
    false,
  )
  assert.match(atLimit, /data-do="resume"/)
  assert.match(atLimit, /追加 1000 次并恢复/)
})

test("持续模式启动横幅与设置页面在英文模式下翻译完整", () => {
  const controls = read("web/controls.js")
  const start = controls.indexOf("function persistentLaunchNotice()")
  const end = controls.indexOf("function verificationView")
  assert.ok(start >= 0 && end > start)
  const sandbox: any = { window: { roomsEnglish: [] } }
  for (const file of ["web/i18n-studio.js", "web/i18n-controls.js", "web/i18n-errors.js", "web/i18n-main.js"])
    runInNewContext(read(file), sandbox)
  const exact = new Map<string, string>()
  for (const group of sandbox.window.roomsEnglish) for (const [zh, en] of group) exact.set(zh, en)
  const translate = (value: string) => exact.get(value.trim()) ?? value
  const html = runInNewContext(controls.slice(start, end) + "\nlaunchBanner()", {
    d: {
      controls: {
        settings: {
          persistent: true,
          localOnly: true,
          isolated: true,
          reviewer: true,
          reviewRounds: 3,
          seats: { owner: { mcp: ["github", "filesystem"] } },
          command: "",
          calls: 0,
          tokens: 0,
        },
      },
    },
    esc: (value: unknown) => String(value),
    uiLanguage: { translate, locale: "en" },
  })
  assert.match(html, /MCP on-demand gateway/)
  assert.match(html, /\(direct: github, filesystem\)/)
  assert.match(html, /Final reviewer \(up to 3 rounds\)/)
  assert.match(html, /Persistent mode is on:/)
  assert.doesNotMatch(html, /MCP 自动按需网关|最终审查官（最多|持续模式已开启/)
  const injected = runInNewContext(controls.slice(start, end) + "\nlaunchBanner()", {
    d: {
      controls: {
        settings: {
          seats: { owner: { mcp: ["<img src=x onerror=alert(1)>"] } },
          command: "",
          calls: 0,
          tokens: 0,
        },
      },
    },
    esc: (value: unknown) =>
      String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"),
    uiLanguage: { translate, locale: "en" },
  })
  assert.match(injected, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.doesNotMatch(injected, /<img src=x/)
  for (const zh of [
    "可选直连 MCP · 无需勾选：rooms 按需网关已默认可用，智能体会自行发现并调用；只有希望某个 MCP 直接注入工具列表时才勾选（会随会话一起加载）",
    "可选直连 MCP · 此工具没有发现可配置的 MCP；rooms 按需网关仍可用",
    "外部 MCP 默认通过 rooms 按需网关提供：会话启动时只加载这一个轻量网关，智能体需要 GitHub、浏览器、Blender、COMSOL、Godot 等能力时会自己调用 mcp_list → mcp_tools → mcp_call，目标服务才启动，不会一次性加载全部，也不需要你手动勾选。下方复选框是可选的直连注入，不勾选即可。",
    "项目目录不可用",
    "磁盘空间不足",
    "有会话的工具未检测到",
    "未发现 Git 仓库",
    "有待确认的需求澄清",
    "持续模式在应用重启后已暂停",
    "已到持续模式最长运行时间。将结束本轮并开始新一轮，当前未完成的步骤会被取消。要继续吗？",
  ])
    assert.notEqual(translate(zh), zh, zh)
  const linked = exact.get("连续 {0} 次在「{1}」上未检测到项目文件变化或有效进展，已暂停等待你检查。")
  assert.ok(linked?.includes("{0}") && linked?.includes("{1}"))
})

test("真实 i18n 引擎可翻译带占位符与半角标点的持续模式动态消息", () => {
  const sandbox: any = {
    document: {
      documentElement: { dataset: { language: "en", system: "en" }, lang: "" },
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener() {},
    },
    navigator: { language: "en" },
    Event: class {},
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    MutationObserver: class {
      observe() {}
    },
    console,
  }
  sandbox.window = { addEventListener() {}, dispatchEvent() {}, roomsEnglish: [] }
  runInNewContext(read("web/i18n.js"), sandbox)
  sandbox.roomsEnglish = sandbox.window.roomsEnglish
  for (const file of ["web/i18n-studio.js", "web/i18n-controls.js", "web/i18n-errors.js", "web/i18n-main.js"])
    runInNewContext(read(file), sandbox)
  const api = runInNewContext("uiLanguage.init(); uiLanguage", sandbox)
  const translate = (value: string) => api.translate(value)
  const missing = translate(
    "申报文件缺失（missing.txt），已自动要求 Worker 修正并重试。（持续模式自动处理第 1/3 次，全轮自动恢复 1/20 次）",
  )
  assert.match(missing, /Reported files are missing \(missing\.txt\)/)
  assert.match(missing, /persistent mode handled it 1\/3; auto-recoveries this run: 1\/20/)
  const plan = translate("派工前发现「缺少分工 Worker」，已自动要求主策修正规划并重新分工。（全轮自动恢复 1/20 次）")
  assert.match(plan, /Found a dispatch issue: “Missing assignments: Worker”/)
  assert.match(plan, /auto-recoveries this run: 1\/20/)
  assert.equal(
    translate("自动唤醒次数已用完，恢复时将按当前自动唤醒预算追加后继续。"),
    "The auto-wake budget is used up. Resuming adds the current auto-wake budget and continues.",
  )
  assert.match(translate("目录不存在、不是文件夹或不可写：D:\\work"), /not writable: D:\\work/)
  assert.match(translate("Codex、Claude。请确认已安装，或在团队里改选工具。"), /Codex, Claude\. Make sure/)
})

test("持续模式运行栏不翻译成员姓名，实时状态区独立且不包含每秒计时器", () => {
  const start = app.indexOf("function wakeTopUpFor")
  const end = app.indexOf("function copyDiagnostics")
  const source = app.slice(start, end)
  const translate = (value: string) =>
    value === "请检查工具、登录状态与并发限制后恢复。" ? "Check the tool, sign-in state and concurrency limit, then resume." : value
  const info = runInNewContext(source + "\nrunbarInfo()", {
    d: {
      members: [{ id: "m1", name: "测试" }],
      run: { state: "paused", updatedAt: Date.now() },
      pause: { kind: "dispatch_failed", title: "有会话未能启动", member: "m1", detail: "测试 · 请检查工具、登录状态与并发限制后恢复。" },
    },
    uiLanguage: { translate, locale: "en" },
  })
  assert.equal(info.memberName, "测试")
  assert.equal(info.detail, "Check the tool, sign-in state and concurrency limit, then resume.")
  assert.doesNotMatch(info.detail, /Testing|测试/)
  assert.match(read("web/index.html"), /id="runbar-status" class="sr-only" role="status" aria-live="polite"/)
  assert.doesNotMatch(app, /class="runbar-text" role="status"/)
  assert.match(read("web/style.css"), /\.sr-only\s*\{/)
  assert.match(read("web/studio.js"), /const isolated = !!\(d\?\.controls\?\.state\?\.isolation && !d\.controls\.state\.cleaned\)/)
  assert.match(read("src/workbench.ts"), /上一轮工作树尚未处理/)
})

test("面板刷新与设计器编辑保留滚动位置", () => {
  assert.match(app, /const top = e\.scrollTop[\s\S]*?e\.innerHTML = v[\s\S]*?if \(top\) e\.scrollTop = top/)
  assert.match(app, /const bodyTop = body\?\.scrollTop \|\| 0/)
  assert.match(app, /if \(body && body\.scrollTop !== bodyTop\) body\.scrollTop = bodyTop/)
  assert.match(app, /function pinFeedBottom\(\) \{\s*if \(!stick\) return\s*const feed = \$\("#feed"\)\s*if \(feed\) feed\.scrollTop = feed\.scrollHeight\s*\}/)
  assert.match(app, /case "foldChat":\s*chatLimits\.delete\(room\)(?:\s*chatAutoGrow\.delete\(room\))?(?:\s*feedRevealId = "")?(?:\s*feedIntentSeq\+\+)?\s*stick = true(?:\s*feedDetached = false)?\s*unread = false/)
  assert.match(app, /const queueTop = box\.scrollTop/)
  assert.match(app, /box\.innerHTML = ""\s*pinFeedBottom\(\)/)
  assert.match(app, /box\.scrollTop = atBottom \? box\.scrollHeight : top\s*pinFeedBottom\(\)/)
  const studio = read("web/studio.js")
  assert.match(studio, /panelKey/)
  assert.match(studio, /const panelScroll = panelKey === nextPanelKey \? panel\.scrollTop : 0/)
  assert.match(studio, /const top = \$\("#modal"\)\.scrollTop/)
  assert.match(studio, /wrap\.innerHTML = deliverableSection\(\)[\s\S]*?\$\("#modal"\)\.scrollTop = top/)
  assert.match(studio, /deliverableSource === "ai" \? "由本轮 AI 根据你的要求判定" : "按本轮目标扫描筛选"/)
  assert.match(studio, /deliverableSection\(\) \+ notesSection\(\)/)
  assert.match(studio, /\[\s*\["updated", "主要更新"\],\s*\["fixed", "主要修复"\],\s*\["changed", "主要更改"\],?\s*\]/)
  assert.match(read("web/i18n-studio.js"), /由本轮 AI 根据你的要求判定/)
  assert.match(read("web/i18n-studio.js"), /可直接验收的交付文件/)
  for (const label of ["本轮交付速览", "给玩家看的简短日志", "主要更新", "主要修复", "主要更改"])
    assert.ok(read("web/i18n-studio.js").includes(`["${label}",`), label)
  assert.match(read("web/style.css"), /\.st-notes-group\s*\{/)
})

test("输入区简单模式按钮只向单个成员发送简单模式请求并提示当前执行者", () => {
  const html = read("web/index.html")
  const script = read("web/app.js")
  const css = read("web/style.css")
  const i18n = read("web/i18n-main.js")
  assert.match(html, /id="simple-mode" data-do="simpleMode" aria-pressed="false"/)
  assert.match(script, /const SIMPLE_KEY = "rooms\.simpleMode"/)
  assert.match(script, /function simpleAvailable\(\) \{\s*return !!d && !d\.room\?\.archivedAt && !d\.run && !d\.clarification && active\(\)\.length > 0/)
  assert.match(script, /function simpleDefaultMemberId\(\)/)
  assert.match(script, /if \(simple\) payload\.simple = true/)
  assert.match(script, /case "simpleMode":/)
  assert.match(script, /简单模式：由 " \+ name\(simpleId\) \+ " 直接修复、简单自检并汇报/)
  assert.match(css, /#simple-mode\.on\s*\{/)
  for (const label of ["简单模式", "简单模式：由 {0} 直接修复、简单自检并汇报，不启动完整流程"])
    assert.ok(i18n.includes(`["${label}",`), label)
})
