const phaseNames = { plan: "规划", work: "执行", summary: "汇总", gate: "人工确认" }
const pick = (id, text, chosen) => `<option value="${esc(id)}" ${id === chosen ? "selected" : ""}>${esc(text)}</option>`
const newId = () => crypto.randomUUID()
const blankSpec = () => ({ roles: [], sessions: [], profiles: [], steps: [] })
const AUTO_INSTRUCTIONS = {
  integrate: "所有执行岗位完成后，由你以用户视角检查各岗位交付并决定本轮可直接验收的最终产物：逐个核对源码与构建输入齐全，没有被遗漏在临时文件或未跟踪文件里；若任务是程序、网页、游戏或安装包，运行项目构建/打包命令重新生成最终可运行入口（用户要求多端或打包时列出全部要求的产物）；若任务只是文档整理、调研、方案、数据整理等没有可执行产物的任务，根据用户目标把最终要交付的文件整理成可直接打开的最终文件或归档（例如在 builds/ 下生成 交付-<主题>.zip，可用 zip / Compress-Archive / tar 等），不要把源码、缓存、临时文件或无关资料混进交付包；把新增或改动的构建输入（源码/脚本/资源）本地 git add + commit；记录最终产物路径、大小、SHA-256 与构建命令结果；最终产物优先放在 builds/、dist/ 或 release/，不要交付 tools/、scripts/ 或 SDK 内部文件；若发现需要某个岗位返工，在交付里写明需要的岗位与原因，不要自己替代他人重写整块业务。只核查最终产物与构建输入，不重读无关源码。交付说明控制在 600 字内。在 FILES 行之前单独一行输出 DELIVERABLES 后跟本轮可直接验收的最终产物相对路径 JSON 数组（1 到 8 项，按验收优先级排列，路径必须真实存在且相对项目根目录，不列入源码或中间文件），例如：DELIVERABLES [\"builds/交付-文档整理.zip\"]。同时用玩家或最终用户能看懂的话写好简短交付日志：在 FILES 行之前单独一行输出 RELEASE_NOTES 后跟 JSON 对象 {\"updated\":[...],\"fixed\":[...],\"changed\":[...]}，分别写主要更新、主要修复、主要更改，每类 0 到 2 条，每条不超过 40 字；只写玩家或用户能感知的变化，不写内部文件名、函数名、测试命令或技术术语，没有内容的分类写空数组，例如：RELEASE_NOTES {\"updated\":[\"新增双人联机模式\"],\"fixed\":[\"修复载具炮手偏移\"],\"changed\":[]}。",
  finalQa: "针对『集成构建』之后的最终产物重新执行独立验收：核对最终产物指纹（大小/SHA-256/修改时间），与上一轮验收对象不同时必须完整重跑；覆盖可运行入口启动、核心用户流程、胜负/重置（如适用）、控制台与页面错误、关键公共接口；不要只引用上一轮报告，不要修改实现代码；只验证最终产物与必要证据，不重读全部源码、不重复其他岗位的调研；报告开头先列出本轮可直接验收的最终产物路径（例如 .exe、.zip 或 .apk），再输出最终产物指纹、逐项结果（通过/失败/未验证）、缺陷与风险。界面与交互验证只能用自动化脚本或在无头/隔离环境运行，不要使用系统级鼠标、键盘或窗口自动化操作真实桌面；无法自动化时把该项标为未验证并跳过。报告控制在 800 字内，不重述计划与历史材料。",
  reviewer: "你是独立的最终审查官，不代表主策或执行岗位。请对照用户原始需求（目标字段）与规划里的验收标准，实际检查最终产物本身（打开/运行入口、核对构建产物或证据、抽查关键流程），判断产品是否真正满足用户要求，不能只看报告。重点检查：用户明确提出的核心功能/玩法是否真的实现并可操作（不是只有静态页面、说明或占位）、交付入口可用、明显缺陷与偏离需求之处；不得修改任何文件。验证只能使用自动化脚本或在无头/隔离环境运行；不要使用系统级鼠标、键盘或窗口自动化操作真实桌面，无法自动化时把该项标为未验证并跳过。报告控制在 600 字内，只写结论、关键证据与问题。最后必须单独一行输出 VERDICT {\"pass\":true或false,\"summary\":\"一句话结论\",\"issues\":[\"具体问题\"],\"instructions\":\"给主策的下一轮具体改进要求与验收标准\"}。只要有任何一项不符合用户要求，pass 必须为 false，并在 instructions 中写清让主策安排返工的内容。",
}
function autoSteps(spec, reviewer = false) {
  const staffed = spec.roles.filter((r) => spec.sessions.some((s) => s.role === r.id && s.profile))
  const isReviewer = (r) => r.name === "审查官" || /^独立审查官/.test((r.duty || "").trim())
  const isQa = (r) => {
    const name = (r.name || "").trim()
    const duty = (r.duty || "").trim()
    if (/负责人|经理|主管|组长|总监|主策|项目经理|\blead\b|\bmanager\b|统筹/i.test(name)) return false
    return /测试|质量|QA|QC|质检/i.test(name) || /^(QA|QC|测试|质量)/i.test(duty) || /独立测试|质量审计|回归测试|验收报告/.test(duty)
  }
  const reviewers = staffed.filter(isReviewer)
  const qaRoles = staffed.filter((r) => !isReviewer(r) && isQa(r))
  const exec = staffed.filter((r) => !isReviewer(r) && !isQa(r))
  const roots = exec.filter((r) => !r.parent),
    rest = exec.filter((r) => r.parent)
  const result = []
  const put = (name, kind, group) =>
    result.push({
      id: "auto-" + kind,
      name: uiLanguage.translate(name),
      kind,
      roles: group.map((r) => r.id),
      instruction: "",
      input: result.length ? "previous" : "goal",
    })
  if (roots.length) put("制定方案", "plan", roots)
  if (rest.length) put("分工执行", "work", rest)
  const groups = new Map()
  for (const leader of rest) {
    if (rest.filter((r) => r.parent === leader.id).length < 2) continue
    let depth = 0,
      p = leader
    while (p.parent) {
      depth++
      p = spec.roles.find((r) => r.id === p.parent) || { parent: null }
    }
    if (!groups.has(depth)) groups.set(depth, [])
    groups.get(depth).push(leader.id)
  }
  for (const depth of [...groups.keys()].sort((a, b) => b - a)) {
    result.push({
      id: "auto-summary-" + depth,
      name: uiLanguage.translate("第 " + (depth + 1) + " 层汇总"),
      kind: "summary",
      roles: groups.get(depth),
      instruction: uiLanguage.translate("归纳本组成员的交付、验证与遗留问题，不重新执行。"),
      input: "all",
    })
  }
  if (!result.length) return []
  const integrator = roots[0] || rest[0] || exec[0]
  const hasSystemSteps = rest.length > 0 || exec.length > 1 || qaRoles.length > 0 || (reviewer && reviewers.length > 0)
  if (hasSystemSteps) {
    const depend = result.filter((step) => step.kind !== "plan").map((step) => step.id)
    if (integrator)
      result.push({
        id: "auto-integrate",
        name: uiLanguage.translate("集成构建"),
        kind: "work",
        roles: [integrator.id],
        instruction: AUTO_INSTRUCTIONS.integrate,
        input: "previous",
        ...(depend.length ? { dependsOn: depend } : {}),
      })
    const qa = qaRoles.filter((r) => r.id !== integrator?.id)
    const finalRoles = qa.length ? qa : integrator ? [integrator] : []
    if (finalRoles.length) {
      result.push({
        id: "auto-final-qa",
        name: uiLanguage.translate("最终复验"),
        kind: "work",
        roles: finalRoles.map((r) => r.id),
        instruction: AUTO_INSTRUCTIONS.finalQa,
        input: "all",
        ...(integrator ? { dependsOn: ["auto-integrate"] } : {}),
      })
      if (reviewer && reviewers.length)
        result.push({
          id: "auto-review",
          name: uiLanguage.translate("最终审查"),
          kind: "work",
          roles: reviewers.map((r) => r.id),
          instruction: AUTO_INSTRUCTIONS.reviewer,
          input: "all",
          dependsOn: ["auto-final-qa"],
        })
    }
  }
  result.push({ id: "auto-gate", name: uiLanguage.translate("交付验收"), kind: "gate", roles: [], instruction: "", input: "previous" })
  return result
}
function exampleTeam(mixed) {
  const spec = blankSpec()
  const children = mixed ? ["产品", "交互", "前端", "后端", "数据", "测试", "审查", "文档"] : ["开发", "界面", "测试"]
  const duties = [
    "明确目标、接口与验收标准，拆分互不冲突的工作。",
    "负责产品需求和范围边界。",
    "负责交互流程与可用性。",
    "实现界面并验证。",
    "实现业务逻辑并自测。",
    "检查数据一致性。",
    "提供可复现的验证结果。",
    "核对风险和影响范围。",
    "整理使用方式与变更说明。",
  ]
  for (const [i, name] of ["Manager", ...children].entries()) {
    const id = "seat" + i,
      runtime = i === 0 && mixed ? "codex" : mixed && i <= 4 ? "opencode" : "deepseek-harness"
    spec.roles.push({
      id,
      name,
      department: i ? "研发组" : "",
      duty: mixed || !i ? duties[i] : ["", "实现业务逻辑并自测。", "实现用户界面并验证。", "补充回归用例和证据。"][i],
      parent: i ? "seat0" : null,
    })
    spec.profiles.push({
      id,
      runtime,
      model: "",
      effort: runtime === "opencode" ? "" : i ? "low" : "high",
    })
    spec.sessions.push({ id, name, role: id, profile: id })
  }
  spec.steps = autoSteps(spec)
  for (const t of spec.steps) t.id = newId()
  const work = spec.steps[1]
  work.roles = work.roles.slice(0, mixed ? 5 : 2)
  spec.steps.splice(2, 0, {
    id: newId(),
    kind: "work",
    name: "验证与交付",
    roles: spec.roles.slice(mixed ? 6 : 3).map((r) => r.id),
    input: "all",
    instruction: "核对交付、记录风险和验证结果。",
  })
  for (const role of spec.roles) {
    role.name = uiLanguage.translate(role.name)
    role.department = uiLanguage.translate(role.department)
    role.duty = uiLanguage.translate(role.duty)
  }
  for (const session of spec.sessions) session.name = uiLanguage.translate(session.name)
  for (const step of spec.steps) {
    step.name = uiLanguage.translate(step.name)
    step.instruction = uiLanguage.translate(step.instruction)
  }
  return spec
}

const isAuto = (s) =>
  s.id === "auto-" + s.kind ||
  (s.kind === "summary" && /^auto-summary-\d+$/.test(s.id)) ||
  ["auto-integrate", "auto-final-qa", "auto-review"].includes(s.id)
async function studio(edit = false, gallery = false, proposal = null) {
  const initial = edit ? d.flow : null
  const roomId = room
  if (edit && !initial) return
  const { templates, gameSkills } = await api("templates")
  const archived = !!d.room.archivedAt
  const runActive = !!d.run
  const jobsActive = !!d.jobs.length
  const clarifyActive = !!d.clarification
  const lock = edit && !!(runActive || archived || jobsActive || clarifyActive)
  const reviewerEnabled = edit && d?.controls?.settings?.reviewer === true
  const lockMessage = archived
    ? "只读预览：房间已归档。请先恢复房间并结束本轮流程后再保存团队；也可以先「保存模板」。"
    : clarifyActive
      ? "只读预览：正在等待需求澄清。请先完成或取消当前需求澄清后再保存团队；也可以先保存模板。"
      : jobsActive
        ? "只读预览：有会话正在工作。请等待当前回复结束或先结束本轮流程后再保存团队；也可以先「保存模板」。"
        : "只读预览：本轮流程尚未结束（运行中、已暂停或等待确认）。请先关闭设计器，在房间右上角「…」→「取消本轮流程」结束后再回来保存团队；也可以先「保存模板」。"
  const lockLabel = archived ? "已归档 · 仅预览" : clarifyActive ? "等待需求澄清 · 仅预览" : jobsActive ? "会话工作中 · 仅预览" : "本轮未结束 · 仅预览"
  let spec = initial ? structuredClone(initial.spec) : blankSpec(),
    current = null,
    auto = !edit || (initial.spec.steps.length > 0 && initial.spec.steps.every(isAuto)),
    dirty = false,
    view = "roles"
  const selected = { roles: spec.roles[0]?.id, sessions: null, steps: null }
  const logins = new Set(initial?.seats.filter((x) => member(x.member)?.login).map((x) => x.sid) || [])
  const uid = (group, id) => spec[group].find((x) => x.id === id)
  const prof = (s) => uid("profiles", s?.profile)
  const assigned = (r) => spec.sessions.filter((s) => s.role === r)
  const totalCalls = () =>
    spec.steps.reduce((n, t) => n + t.roles.reduce((v, id) => v + assigned(id).filter(prof).length, 0), 0)
  const unique = (group, base) => {
    let n = 1,
      value = base
    while (spec[group].some((t) => t.name === value)) value = base.slice(0, 34) + " " + ++n
    return value
  }
  const b = (op, text, id = "", cls = "") =>
    `<button type="button" data-st="${op}" data-key="${esc(id)}" class="${cls}">${text}</button>`
  const section = (title, extra = "") => `<div class="st-row"><strong>${title}</strong>${extra}</div>`
  const tabs = { roles: "组织架构", sessions: "会话与模型", steps: "工作流程" }
  let clean,
    clipboard = null,
    panelKey = "",
    submitting = false,
    generating = false,
    generatingRequest = 0,
    closed = false
  const clearProblem = () => {
    const box = $("#st-problem")
    if (!box) return
    box.hidden = true
    box.textContent = ""
  }
  const showProblem = (message) => {
    const text = String(message || "保存失败，请检查配置")
    const box = $("#st-problem")
    if (!box) return toast(text)
    box.hidden = false
    box.innerHTML = `<span>${esc(text)}</span><button type="button" class="small plain" id="st-fix-problem">${esc(uiLanguage.translate("定位到问题"))}</button>`
    const target = $("#st-fix-problem")
    if (target)
      target.onclick = () => {
        const stepName = text.match(/步骤「([^」]+)」/)?.[1]
        const roleName = text.match(/岗位「([^」]+)」/)?.[1]
        const sessionName = text.match(/会话「([^」]+)」/)?.[1]
        let nextView = view
        let nextId = null
        if (stepName) nextView = "steps"
        if (stepName) nextId = spec.steps.find((item) => item.name === stepName)?.id || null
        else if (roleName) {
          nextView = "roles"
          nextId = spec.roles.find((item) => item.name === roleName)?.id || null
        } else if (sessionName) {
          nextView = "sessions"
          nextId = spec.sessions.find((item) => item.name === sessionName)?.id || null
        } else if (/岗位|汇报|成环|下属|技能|自定义/.test(text)) nextView = "roles"
        else if (/会话|模型|工具|登录|推理强度/.test(text)) nextView = "sessions"
        else if (/步骤|流程|依赖|退回|验收/.test(text)) nextView = "steps"
        view = nextView
        if (nextId) selected[nextView] = nextId
        hide()
        render()
        const entry = area.querySelector(".st-entry.st-active") || area.querySelector(".st-entry")
        entry?.scrollIntoView({ block: "nearest" })
      }
  }
  modal(
    "团队设计器",
    `<div id="studio" class="${lock ? "st-locked" : ""}">
 <div class="st-top"><div class="st-mark">${icon("users", 20)}</div><strong>${edit ? esc(d.room.name) : "团队设计器"}</strong>
 ${!edit ? b("gallery", icon("box", 15) + " 模板库", "", "st-line") : ""}
 <div class="st-tabs">${Object.entries(tabs)
   .map(([k, v]) => b("tab", v, k))
   .join("")}</div>
 <div class="st-actions">${b("save", "保存模板", "", "st-line")}${b("apply", edit ? (lock ? lockLabel : "保存团队") : "创建房间" + icon("arrow", 15), "", "primary")}${b("exit", icon("close"), "", "small")}</div></div>
${lock ? `<div class="st-lock">${icon("sliders", 16)}<span>${esc(lockMessage)}</span></div>` : ""}
 <div id="st-problem" class="st-problem" role="alert" hidden></div>
 <div class="st-body"><div id="st-area"></div><div id="st-inspector"></div></div>
 <div class="st-foot"><span id="st-info"></span><button type="button" data-st="budget" class="plain st-budget"><span id="st-hint"></span>调用明细 ${icon("arrow", 13)}</button></div><div id="st-overlay" hidden></div></div>`,
  )
  const root = $("#studio"),
    area = $("#st-area"),
    panel = $("#st-inspector"),
    overlay = $("#st-overlay")
  if (lock) root.querySelector("[data-st=apply]").disabled = true
  const escape = (e) => {
    e.preventDefault()
    if (overlay.hidden) quit()
    else hide()
  }
  $("#modal").addEventListener("cancel", escape)
  $("#modal").addEventListener(
    "close",
    () => {
      closed = true
      if (generating) cancelGenerate()
      overlay.hidden = true
      overlay.innerHTML = ""
      clean?.()
      $("#modal").removeEventListener("cancel", escape)
    },
    { once: true },
  )
  function cancelGenerate() {
    if (!generating) return
    generating = false
    generatingRequest++
    api("stopCheck", { room: edit ? roomId : "new-flow" }).catch(() => {})
  }
  const hide = () => {
    if (generating) cancelGenerate()
    overlay.hidden = true
    overlay.innerHTML = ""
  }
  function pop(title, content) {
    overlay.hidden = false
    overlay.innerHTML = `<section>${section(esc(title), b("hide", icon("close"), "", "small"))}${content}</section>`
    enhanceDirectoryFields(overlay)
    overlay.querySelector("input")?.focus()
  }
  function quit() {
    if (dirty)
      pop("放弃未保存的修改？", `<footer>${b("hide", "继续编辑")}${b("discard", "放弃修改", "", "danger")}</footer>`)
    else $("#modal").close()
  }
  function library() {
    pop(
      "团队模板",
      `<div class="st-library">${[
        ["blank", "从空白开始", "自由添加岗位和连接"],
        ["small", "轻量研发组", "4 个 Harness 会话 · 规划、开发和验证"],
        ["eight", "一位主管与八位执行者", "Codex 主策 · 4 个 OpenCode 和 4 个 Harness"],
      ]
        .map(([k, n, h]) =>
          b("load", icon(k === "blank" ? "plus" : "users", 18) + `<div>${n}<small>${h}</small></div>`, k, "st-entry"),
        )
        .join("")}
 <small>我的模板 · ${templates.length}</small>
 ${templates.map((t) => `<div class="st-row">${b("load", icon("box") + `<div>${esc(t.name)}<small>${t.spec.roles.length} 岗位 · ${t.spec.sessions.length} 会话 · ${t.spec.steps.length} 步</small></div>`, t.id, "st-entry")}${b("delete", "删除", t.id, "small")}</div>`).join("")}
 </div>${dirty ? "<p>载入后会替换当前未保存的设计。</p>" : ""}`,
    )
  }
  function sync() {
    root.dataset.dirty = String(dirty)
    if (auto) spec.steps = autoSteps(spec, reviewerEnabled)
    $("#st-info").textContent =
      spec.roles.length + " 个岗位　·　" + spec.sessions.length + " 个会话　·　" + spec.steps.length + " 个步骤"
    const managedFlow = !auto && spec.steps.some((step) => /^wf_/.test(step.id))
    const flowMode = uiLanguage.translate(auto ? "自动编排" : managedFlow ? "Manager 生成主骨架" : "自定义流程")
    $("#st-hint").textContent =
      uiLanguage.locale === "en"
        ? flowMode + " / about " + totalCalls() + " model calls (retries excluded)"
        : flowMode + "　/　预计 " + totalCalls() + " 次模型调用（不含重试）"
  }
  function budget() {
    const groups = new Map()
    const inactive = []
    for (const seat of spec.sessions) {
      const p = prof(seat)
      const stages = spec.steps.filter((t) => t.roles.includes(seat.role))
      if (!p || !stages.length) {
        inactive.push(seat.name + (p ? " · 未参与" : " · 未绑定"))
        continue
      }
      const key = JSON.stringify([p.runtime, p.model, p.effort])
      if (!groups.has(key)) groups.set(key, { p, count: 0, rows: [] })
      const group = groups.get(key)
      group.count += stages.length
      const detail = stages.map((t) => t.name).join(" → ")
      group.rows.push(
        b(
          "inspectSeat",
          "<div>" + esc(seat.name) + "<small>" + esc(detail) + "</small></div><span>" + stages.length + " 次</span>",
          seat.id,
          "st-entry",
        ),
      )
    }
    const cards = [...groups.values()].map(({ p, count, rows }) => {
      const tool = data.tools.find((t) => t.runtime === p.runtime)?.name || p.runtime
      const label = [tool, p.model || "默认模型", p.effort].filter(Boolean).join(" · ")
      return '<div class="st-cost">' + section(esc(label), "<b>" + count + " 次</b>") + rows.join("") + "</div>"
    })
    pop(
      "预计调用 " + totalCalls() + " 次",
      "<p>按工具、模型和推理强度分组。每个会话每参与一步计一次，不含退回与重试。点击会话可调整模型。</p>" +
        cards.join("") +
        (inactive.length ? "<p>未计入　" + esc(inactive.join("、")) + "</p>" : "") +
        (!spec.sessions.length ? "<p>添加会话并配置流程后，这里会显示分工。</p>" : "") +
        "<footer>" +
        b("inspectSteps", "调整工作流程", "", "st-line") +
        "</footer>",
    )
  }
  function customize() {
    if (!auto) return
    auto = false
    for (const step of spec.steps) {
      if (
        ["auto-integrate", "auto-final-qa", "auto-review"].includes(step.id) ||
        (step.kind === "summary" && /^auto-summary-\d+$/.test(step.id))
      )
        continue
      const active = step.id === selected.steps
      step.id = newId()
      if (active) selected.steps = step.id
    }
  }
  function change() {
    dirty = true
    clearProblem()
    sync()
  }
  function addSession(role, runtime = "", copy = null, label = "") {
    const s = {
      id: newId(),
      role,
      name: unique("sessions", label || uid("roles", role)?.name || uiLanguage.translate("独立会话")),
      profile: null,
    }
    if (runtime) {
      const p = {
        id: newId(),
        runtime,
        model: copy?.model ?? "",
        effort: copy?.effort ?? "",
      }
      spec.profiles.push(p)
      s.profile = p.id
    }
    spec.sessions.push(s)
    return s
  }
  function addRole(parent, label = "", duty = "", runtime = "") {
    const r = {
      id: newId(),
      name: unique("roles", label || (parent ? "Worker" : spec.roles.length ? uiLanguage.translate("负责人") : "Manager")),
      department: uid("roles", parent)?.department || "",
      duty,
      parent,
    }
    spec.roles.push(r)
    if (runtime) addSession(r.id, runtime)
    selected.roles = r.id
    change()
    return r
  }
  function below(id, ancestor) {
    while (id) {
      if (id === ancestor) return true
      id = uid("roles", id)?.parent
    }
    return false
  }
  function move(id, parent) {
    if (below(parent, id)) return toast("不能向自己或下属汇报")
    uid("roles", id).parent = parent || null
    selected.roles = id
    change()
    render()
  }
  const field = (key, title, v, max = 40, placeholder = "") =>
    `<label>${title}<input data-f="${key}" value="${esc(v)}" maxlength="${max}" placeholder="${esc(placeholder)}"></label>`
  const areaField = (k, t, v, n) =>
    `<label>${t}<textarea data-f="${k}" rows="3" maxlength="${n}">${esc(v)}</textarea></label>`
  const select = (k, title, options) => `<label>${title}<select data-f="${k}">${options}</select></label>`
  const roleOptions = (id, omit) =>
    pick("", omit ? "无上级 · 顶层" : "暂不分配", id) +
    spec.roles
      .filter((r) => !below(r.id, omit))
      .map((r) => pick(r.id, r.name, id))
      .join("")
  const tools = (id) =>
    pick("", "暂不绑定", id) +
    data.tools.map((t) => pick(t.runtime, t.name + (t.path ? "" : " · 未检测到"), id)).join("")
  function modelEditor(s) {
    const p = prof(s)
    return `<div class="st-config" data-sid="${s?.id || ""}">${select("tool", "运行工具", tools(p?.runtime))}
 ${p ? selectionHTML(p.runtime, p.model, p.effort, logins.has(s.id)) : "<small>可先设计空岗，选定工具后再配置会话。</small>"}</div>`
  }
  function skillEditor(r) {
    const en = uiLanguage.locale === "en"
    const cards = gameSkills.map((s) => {
      const checked = r.skills?.includes(s.id)
      const name = en ? s.en : s.name
      return `<label title="${esc(en ? s.preview : s.guide)}"><input type="checkbox" data-skill="${esc(s.id)}" ${checked ? "checked" : ""}><span>${esc(name)}</span></label>`
    })
    return `<details class="st-skills">
      <summary><span>主策自动分配 · 固定技能</span> · <span data-skill-count>${r.skills?.length || 0}</span> / ${gameSkills.length}<span data-notes-flag ${r.skillNotes ? "" : "hidden"}> + SKILL.md</span></summary>
      <small>默认由主策按本轮任务自动选择。下方勾选项会额外固定给本岗位，可全部留空。</small>
      <div>${cards.join("")}</div>
      ${areaField("skillNotes", "自定义方法 · 粘贴 SKILL.md 摘要", r.skillNotes || "", 4000)}
      <small>最多 4000 字。仅粘贴已审阅的内容，勿含密钥。随团队和模板保存。</small>
    </details>`
  }
  function inspector(r) {
    if (!r)
      return `<h2>快速开始</h2><p>01　添加负责人，选择工具、模型和该模型支持的推理强度。</p><p>02　右键岗位或点击下方的 ＋ 连接下属；右键空白处可新建、粘贴，右键岗位可编辑、移动、复制、剪切或删除。</p><p>03　在工作流程里调整步骤和参与者。</p><br>${edit ? "" : b("gallery", icon("box", 15) + " 从模板开始", "", "st-line")}`
    const team = assigned(r.id)
    const stages = spec.steps.filter((t) => t.roles.includes(r.id)).map((t) => t.name)
    return (
      section("岗位设置", b("remove", "移除岗位", "", "small")) +
      field("name", "岗位名称", r.name) +
      `<div class="st-pair">${field("department", "部门", r.department, 40, "可选")}${select("parent", "上级岗位", roleOptions(r.parent, r.id))}</div>` +
      areaField("duty", "岗位职责", r.duty, 600) +
      skillEditor(r) +
      `<div class="st-divider"></div>${section("绑定会话 · " + team.length, b("newSession", icon("plus", 14) + " 会话", r.id, "plain"))}
 ${team.length <= 1 ? modelEditor(team[0]) : ""}
 ${team.map((s) => b("session", esc(s.name) + " " + icon("arrow", 14), s.id, "st-link")).join("")}
 <div class="st-next">${b("child", icon("plus", 14) + " 连接下属", r.id, "st-line")}${b("batch", "批量添加", r.id, "st-line")}</div>${b("tab", esc(stages.join(" · ") || "未参与流程，去设置") + icon("arrow", 13), "steps", "plain st-phase")}`
    )
  }
  function sessionEditor(s) {
    const p = prof(s)
    return (
      section("会话设置", b("remove", "移除会话", "", "small")) +
      field("name", "会话名", s.name, 48) +
      select("role", "所属岗位", roleOptions(s.role)) +
      modelEditor(s) +
      `<div class="st-divider"></div>${b("clone", "复制为独立会话", s.id, "st-line")}
 <p>${p ? "可从其他会话复制模型配置，各会话仍独立调整。" : "此会话暂不调用模型。"}</p>` +
      select(
        "reuse",
        "复制模型设置",
        pick("", "选择来源会话", "") +
          spec.sessions
            .filter((a) => a !== s && prof(a))
            .map((a) => pick(a.id, a.name + " · " + (prof(a).model ? modelLabel(prof(a).runtime, prof(a).model, logins.has(a.id)) : tool(prof(a).runtime).name)))
            .join(""),
      ) +
      (edit ? "<p>同一工具内换岗位或模型保留历史。更换工具或解除工具绑定后将重新建立原生会话。</p>" : "")
    )
  }
  function dependencyEditor(t) {
    const previous = spec.steps.slice(0, spec.steps.indexOf(t)).filter((x) => x.kind !== "gate")
    if (!previous.length) return ""
    return (
      select(
        "waitFor",
        "启动条件",
        pick("auto", "等待上一模型步骤", t.dependsOn ? "" : "auto") +
          pick("custom", "指定前置步骤", t.dependsOn ? "custom" : ""),
      ) +
      (t.dependsOn
        ? '<div class="st-checks">' +
          previous
            .map(
              (x) =>
                '<label class="choice">' +
                esc(x.name) +
                '<input type="checkbox" data-dep="' +
                x.id +
                '" ' +
                (t.dependsOn.includes(x.id) ? "checked" : "") +
                "></label>",
            )
            .join("") +
          "</div><p>全部勾选项交付后启动。留空可与其他步骤并行，仍需通过前面的人工确认。</p>"
        : "")
    )
  }
  function stepEditor(t) {
    return (
      section("步骤设置", b("remove", "移除步骤", "", "small")) +
      field("name", "步骤名称", t.name, 60) +
      select(
        "kind",
        "步骤类型",
        Object.entries(phaseNames)
          .map(([k, v]) => pick(k, v, t.kind))
          .join(""),
      ) +
      (t.kind === "gate"
        ? "<p>暂停并等待你确认，允许退回之前的步骤。</p>"
        : dependencyEditor(t) +
          select(
            "input",
            "传给本步的材料",
            pick("goal", "只看目标", t.input) +
              pick("previous", "目标和直接前置交付", t.input) +
              pick("all", "目标和全部依赖摘要", t.input),
          ) +
          `<label>参与岗位 · 同一步并行</label><div class="st-checks">${spec.roles.map((r) => `<label class="choice">${esc(r.name)} · ${assigned(r.id).length} 个会话<input type="checkbox" data-role="${r.id}" ${t.roles.includes(r.id) ? "checked" : ""}></label>`).join("") || "请先添加岗位"}</div>`) +
      areaField("instruction", t.kind === "gate" ? "确认要求" : "本步指令", t.instruction, 2000) +
      (t.kind === "plan" ? "<p>本步负责人可按用户要求或岗位缺口自动新增岗位和执行会话，并加入执行步骤；新岗位默认沿用主策的工具、模型和强度。</p>" : "") +
      `<div class="st-next">${b("up", icon("up", 14) + " 上移", "", "st-line")}${b("down", icon("down", 14) + " 下移", "", "st-line")}</div>`
    )
  }

  function snapshotRole(id) {
    const role = uid("roles", id)
    if (!role) return null
    return {
      role: { ...role },
      sessions: assigned(id).map((s) => ({
        id: s.id,
        name: s.name,
        login: logins.has(s.id),
        profile: prof(s) ? { ...prof(s) } : null,
      })),
    }
  }
  function copyRole(id) {
    const snap = snapshotRole(id)
    if (!snap) return
    clipboard = { ...snap, cut: false }
    toast("已复制岗位「" + snap.role.name + "」，可右键粘贴")
  }
  function cutRole(id) {
    const snap = snapshotRole(id)
    if (!snap) return
    clipboard = { ...snap, cut: true }
    const role = uid("roles", id)
    for (const s of assigned(id)) {
      detach(s)
      logins.delete(s.id)
    }
    spec.sessions = spec.sessions.filter((s) => s.role !== id)
    for (const other of spec.roles) if (other.parent === id) other.parent = role.parent
    for (const step of spec.steps) step.roles = step.roles.filter((r) => r !== id)
    spec.roles = spec.roles.filter((r) => r !== role)
    if (selected.roles === id) selected.roles = spec.roles[0]?.id || null
    change()
    render()
    toast("已剪切岗位「" + snap.role.name + "」，右键空白处或岗位可粘贴")
  }
  function pasteRole(parent = null) {
    if (!clipboard) return toast("还没有复制或剪切的岗位")
    const reuse = !!clipboard.cut
    const seats = clipboard.sessions
    const addedProfiles = seats.filter(
      (seat) => seat.profile && !(reuse && spec.profiles.some((p) => p.id === seat.profile.id)),
    ).length
    if (spec.roles.length >= 64 || spec.sessions.length + seats.length > 64 || spec.profiles.length + addedProfiles > 64)
      return toast("岗位、会话和模型配置各最多 64 项")
    const roleId = reuse && !spec.roles.some((r) => r.id === clipboard.role.id) ? clipboard.role.id : newId()
    const role = { ...clipboard.role, id: roleId, name: unique("roles", clipboard.role.name), parent: parent || null }
    spec.roles.push(role)
    for (const seat of seats) {
      const sid = reuse && seat.id && !spec.sessions.some((s) => s.id === seat.id) ? seat.id : newId()
      const s = { id: sid, role: role.id, name: unique("sessions", seat.name), profile: null }
      if (seat.profile) {
        const existing = reuse ? spec.profiles.find((p) => p.id === seat.profile.id) : null
        if (existing) s.profile = existing.id
        else {
          const p = { ...seat.profile, id: reuse ? seat.profile.id : newId() }
          spec.profiles.push(p)
          s.profile = p.id
        }
      }
      if (seat.login) logins.add(s.id)
      spec.sessions.push(s)
    }
    if (reuse) clipboard.cut = false
    selected.roles = role.id
    change()
    render()
    panel.querySelector("input")?.select()
  }

  function draw() {
    clean?.()
    clean = null
    if (view === "roles") {
      clean = mountOrg(
        area,
        spec,
        selected.roles,
        (id) => {
          selected.roles = id
          render()
        },
        move,
        (parent) => {
          addRole(parent)
          render()
          panel.querySelector("input")?.select()
        },
        {
          onEdit: (id) => {
            selected.roles = id
            render()
            const input = panel.querySelector("input")
            input?.focus()
            input?.select()
          },
          onDelete: (id) => {
            selected.roles = id
            render()
            Promise.resolve(handle("remove", id)).catch((err) => toast(err.message))
          },
          onCopy: (id) => copyRole(id),
          onCut: (id) => cutRole(id),
          onPaste: (parent) => pasteRole(parent),
          canPaste: () => !!clipboard,
          isLogin: (sid) => logins.has(sid),
        },
      )
      if (spec.roles.length)
        area.insertAdjacentHTML("beforeend", b("newRole", icon("plus", 15) + " 顶层岗位", "", "st-float st-line"))
      return
    }
    const steps = view === "steps"
    const autoAction = auto
      ? `<button type="button" class="badge st-auto" data-st="leaveAuto" data-key="" title="${esc(uiLanguage.translate("点击转为自定义流程"))}">${icon("users", 12)} ${esc(uiLanguage.translate("自动编排中"))}</button>`
      : lock
        ? `<button type="button" class="st-line" disabled>${icon("users", 14)} ${esc(uiLanguage.translate("自动编排"))}</button>`
        : b("auto", icon("users", 14) + " " + esc(uiLanguage.translate("自动编排")), "", "st-line")
    const action = steps
      ? autoAction +
        (lock
          ? `<button type="button" class="st-line" disabled>${icon("spark", 14)} Manager 生成主骨架</button>`
          : b("aiWorkflow", icon("spark", 14) + " Manager 生成主骨架", "", "st-line")) +
        b("newStep", icon("plus", 15) + " 添加步骤", "", "primary")
      : b("newSession", icon("plus", 15) + " 新建会话", "", "primary")
    const old = area.querySelector(".st-list")?.scrollTop || 0
    area.innerHTML = `<div class="st-list">
 ${section(tabs[view], `<div>${action}</div>`)}
 <p>${steps
   ? auto
     ? esc(uiLanguage.translate("当前为自动编排：按岗位层级自动生成步骤（含集成构建、最终复验与交付验收），增删岗位会自动更新；修改任何步骤后转为自定义流程。也可以改用 Manager 生成主骨架。"))
     : "主骨架长期复用；每轮启动后主策会读取最新项目，自动生成本轮执行计划与各岗位 TASK，不会改动主骨架。默认顺序执行；选择步骤可指定依赖，独立分支并行，人工确认会暂停整个流程。"
   : "一个岗位可以绑定多个会话。各会话保留自己的模型、强度与历史。"}</p>
 ${spec[view]
   .map((item, i) => {
     let title, sub, tag, mark
     if (steps) {
       title = item.name
       mark = `<b class="st-num">${String(i + 1).padStart(2, "0")}</b>`
       sub =
         item.kind === "gate"
           ? "由你确认或退回"
           : item.roles.map((id) => uid("roles", id)?.name).join(" · ") || "尚未选择岗位"
       if (item.dependsOn)
         sub += item.dependsOn.length
           ? "　← " + item.dependsOn.map((id) => uid("steps", id)?.name).join("、")
           : " · 独立启动"
       tag = item.kind === "plan" ? "执行计划" : phaseNames[item.kind]
     } else {
       const p = prof(item)
       mark = p ? av(p.runtime) : icon("users")
       title = item.name
       sub = p
         ? [tool(p.runtime).name, p.model ? modelLabel(p.runtime, p.model, logins.has(item.id)) : "工具默认", p.effort]
             .filter(Boolean)
             .join(" · ")
         : "等待绑定模型"
       tag = uid("roles", item.role)?.name || "待分配"
     }
     return b(
       "select",
       mark +
         `<div><strong>${esc(title)}</strong><small>${esc(sub)}</small></div><span class="badge">${esc(tag)}</span>`,
       item.id,
       "st-entry " + (steps ? "st-step " : "") + (item.id === selected[view] ? "st-active" : ""),
     )
   })
   .join("")}
 </div>`
    area.firstChild.scrollTop = old
  }
  function render() {
    sync()
    root.querySelectorAll("[data-st=tab]").forEach((el) => el.classList.toggle("on", el.dataset.key === view))
    if (!uid(view, selected[view])) selected[view] = spec[view][0]?.id
    const obj = uid(view, selected[view])
    const nextPanelKey = view + ":" + (obj?.id || "")
    const panelScroll = panelKey === nextPanelKey ? panel.scrollTop : 0
    panelKey = nextPanelKey
    panel.innerHTML =
      view === "roles"
        ? inspector(obj)
        : !obj
          ? "<p>在左侧添加" + (view === "steps" ? "步骤" : "会话") + "后进行编辑。</p>"
          : view === "sessions"
            ? sessionEditor(obj)
            : stepEditor(obj)
    panel.scrollTop = panelScroll
    draw()
  }
  function detach(s) {
    if (!s) return
    const id = s.profile
    s.profile = null
    if (!spec.sessions.some((x) => x.profile === id)) spec.profiles = spec.profiles.filter((p) => p.id !== id)
  }
  function bind(s, rt, copy = null) {
    detach(s)
    if (!rt) return
    const profile = {
      id: newId(),
      runtime: rt,
      model: copy?.model ?? "",
      effort: copy?.effort || "",
    }
    spec.profiles.push(profile)
    s.profile = profile.id
  }
  panel.oninput = (e) => {
    const x = e.target,
      obj = uid(view, selected[view])
    if (!obj) return
    const k = x.dataset.f
    if (k === "skillNotes") x.closest(".st-skills").querySelector("[data-notes-flag]").hidden = !x.value.trim()
    if (view === "roles" && x.dataset.skill) {
      const group = x.closest(".st-skills")
      obj.skills = Array.from(group.querySelectorAll("[data-skill]:checked"), (el) => el.dataset.skill)
      group.querySelector("[data-skill-count]").textContent = obj.skills.length
      change()
      return
    }
    if (!k && !x.dataset.role && !x.dataset.dep && !x.name) return
    const seat = uid("sessions", x.closest("[data-sid]")?.dataset.sid)
    if (view === "steps") customize()
    if (k === "tool") {
      if (seat) {
        bind(seat, x.value)
        logins.delete(seat.id)
      } else if (x.value) addSession(obj.id, x.value)
    } else if (k === "reuse") {
      const p = prof(uid("sessions", x.value))
      if (p) bind(obj, p.runtime, p)
    } else if (x.name === "login") {
      if (x.checked) logins.add(seat.id)
      else logins.delete(seat.id)
    } else if (["effort", "model"].includes(x.name)) {
      const p = prof(seat)
      if (spec.sessions.filter((a) => a.profile === p.id).length > 1) bind(seat, p.runtime, p)
      prof(seat)[x.name] = x.value
    } else if (k === "waitFor") {
      if (x.value === "auto") delete obj.dependsOn
      else
        obj.dependsOn = spec.steps
          .slice(0, spec.steps.indexOf(obj))
          .filter((t) => t.kind !== "gate")
          .slice(-1)
          .map((t) => t.id)
    } else if (x.dataset.dep) {
      obj.dependsOn = x.checked ? [...obj.dependsOn, x.dataset.dep] : obj.dependsOn.filter((id) => id !== x.dataset.dep)
    } else if (x.dataset.role) {
      obj.roles = x.checked ? [...obj.roles, x.dataset.role] : obj.roles.filter((r) => r !== x.dataset.role)
    } else if (k) {
      if (k === "name" && view === "roles" && assigned(obj.id).length === 1 && assigned(obj.id)[0].name === obj.name)
        assigned(obj.id)[0].name = x.value
      const oldKind = obj.kind
      obj[k] = x.value || (["parent", "role"].includes(k) ? null : "")
      if (k === "kind" && x.value === "gate") {
        if (spec.steps.some((t) => t.dependsOn?.includes(obj.id))) {
          obj.kind = oldKind
          render()
          return toast("请先解除其他步骤对该步骤的依赖")
        }
        obj.roles = []
        delete obj.dependsOn
      }
    }
    change()
    if (["tool", "kind", "reuse", "waitFor"].includes(k)) render()
    else if (k !== "skillNotes" && k !== "duty" && k !== "instruction") draw()
  }
  async function handle(op, id) {
    const item = uid(view, selected[view])
    switch (op) {
      case "budget":
        return budget()
      case "inspectSeat":
        hide()
        view = "sessions"
        selected.sessions = id
        break
      case "inspectSteps":
        hide()
        view = "steps"
        break
      case "hide":
        return hide()
      case "exit":
        return quit()
      case "discard":
        return $("#modal").close()
      case "gallery":
        return library()
      case "load": {
        current = templates.find((t) => t.id === id)
        selected.steps = null
        selected.sessions = null
        spec = current ? structuredClone(current.spec) : id === "blank" ? blankSpec() : exampleTeam(id === "eight")
        auto = id === "blank" || (!!current && spec.steps.length > 0 && spec.steps.every(isAuto))
        dirty = false
        view = "roles"
        selected.roles = null
        logins.clear()
        hide()
        break
      }
      case "tab":
        view = id
        break
      case "select":
        selected[view] = id
        break
      case "session":
        view = "sessions"
        selected.sessions = id
        break
      case "newRole":
      case "child":
        addRole(id || null)
        break
      case "newSession":
      case "clone": {
        const p = op === "clone" ? prof(item) : null
        const s = addSession(op === "clone" ? item.role : id || null, p?.runtime, p)
        if (op === "clone" && logins.has(id)) logins.add(s.id)
        view = "sessions"
        selected.sessions = s.id
        change()
        break
      }
      case "batch":
        return pop(
          "批量连接到 " + item.name,
          `<div class="st-pair">${input("岗位前缀", "prefix", "Worker")}<label>数量<input id="st-count" type="number" min="1" max="64" value="4"></label></div>
 <label>工具<select id="st-rt">${tools("opencode")}</select></label><div id="st-pre">${selectionHTML("opencode")}</div>
 <p>选定工具后，每个岗位都有独立会话。之后可以单独调整。</p><footer>${b("batchOk", "添加岗位", id, "primary")}</footer>`,
        )
      case "batchOk": {
        const count = Number($("#st-count").value),
          rt = $("#st-rt").value,
          base = overlay.querySelector("[name=prefix]").value.trim().slice(0, 34) || "Worker"
        if (
          !Number.isInteger(count) ||
          count < 1 ||
          spec.roles.length + count > 64 ||
          (rt && spec.sessions.length + count > 64)
        )
          return toast("请检查数量，岗位和会话各最多 64 个")
        let serial = 1
        for (let n = 1; n <= count; n++) {
          while (spec.roles.some((r) => r.name === base + " " + serial)) serial++
          const role = addRole(id, base + " " + serial++)
          if (rt) {
            const s = addSession(role.id, rt, {
              model: overlay.querySelector("[name=model]").value,
              effort: overlay.querySelector("[name=effort]").value,
            })
            if (overlay.querySelector("[name=login]")?.checked) logins.add(s.id)
          }
        }
        selected.roles = id
        change()
        hide()
        break
      }
      case "aiWorkflow": {
        if (lock) return toast("只读预览时不能重新生成主骨架，请先结束本轮流程或先保存模板")
        if (!spec.roles.some((r) => !r.parent && assigned(r.id).some((s) => prof(s))))
          return showProblem("请先为顶层主策岗位绑定会话与模型")
        return pop(
          "Manager 生成主骨架",
          "<p>主策将根据当前岗位、职责与上下级关系，设计一套可长期复用的工作流程主骨架：第一步是每轮生成执行计划的步骤，其余是按职责划分的实施步骤。之后项目状态变化不需要重做主骨架，每轮启动后主策会读取最新项目并自动生成本轮执行计划与各岗位 TASK。</p>" +
            "<p>此操作只把岗位、职责、内置技能名称、会话与模型信息发送给主策当前使用的模型服务，不读取项目文件。生成会替换当前步骤（仍可手工修改），并自动追加系统安排的集成构建、最终复验与交付验收。</p>" +
            `<p class="st-ai-status" id="st-ai-status" role="status"></p><footer>` +
            b("hide", "取消") +
            b("aiWorkflowRun", icon("spark", 14) + " 开始生成", "", "primary") +
            "</footer>",
        )
      }
      case "aiWorkflowRun": {
        if (lock) return toast("只读预览时不能重新生成主骨架，请先结束本轮流程或先保存模板")
        if (generating) return
        const status = overlay.querySelector("#st-ai-status")
        const buttons = overlay.querySelectorAll("[data-st]")
        for (const el of buttons) el.disabled = true
        const requestId = ++generatingRequest
        generating = true
        const requestRoom = roomId
        const requestRevision = initial?.revision
        const generateStarted = Date.now()
        const paintStatus = () => {
          if (!status) return
          status.innerHTML =
            esc(uiLanguage.translate("主策正在根据岗位职责设计可复用的工作流程主骨架…")) +
            ' <span class="gen-elapsed">' +
            esc(clarifyElapsed(generateStarted)) +
            '</span> <button type="button" class="small plain" id="st-gen-cancel">' +
            esc(uiLanguage.translate("取消生成")) +
            "</button>"
          const cancel = status.querySelector("#st-gen-cancel")
          if (cancel)
            cancel.onclick = () => {
              cancelGenerate()
              if (timer) clearInterval(timer)
              timer = 0
              if (status) status.textContent = "已取消生成，可重新开始。"
              for (const el of buttons) el.disabled = false
            }
        }
        let timer = setInterval(paintStatus, 1000)
        paintStatus()
        try {
          const res = await api("generateWorkflow", {
            spec: { roles: spec.roles, profiles: spec.profiles, sessions: spec.sessions, steps: [] },
            logins: [...logins],
            room: edit ? roomId : "new-flow",
          })
          if (requestId !== generatingRequest) return
          generating = false
          if (closed || !root.isConnected || room !== requestRoom) {
            toast("主骨架已生成，但设计器已关闭或房间已切换，结果未应用（已发出的模型调用不会撤销）")
            return
          }
          if (edit && d.flow && d.flow.revision !== requestRevision) {
            toast("团队设计已在别处更新，生成结果未应用；请重新打开设计器后再生成")
            return
          }
          if (!res || !Array.isArray(res.steps) || !res.steps.length) throw Error("主策没有返回有效的工作流程主骨架")
          spec.steps = res.steps
          auto = false
          selected.steps = res.steps[0].id
          view = "steps"
          dirty = true
          hide()
          render()
          toast("主策已生成 " + res.steps.length + " 步工作流程主骨架")
        } catch (err) {
          if (requestId !== generatingRequest) return
          generating = false
          if (closed) return
          if (status) status.textContent = err.message || "生成失败，请重试"
          for (const el of buttons) el.disabled = false
        } finally {
          if (timer) clearInterval(timer)
          timer = 0
        }
        return
      }
      case "auto":
        return pop(
          uiLanguage.translate("转为自动编排？"),
          `<p>${esc(uiLanguage.translate("当前自定义步骤会被替换。自动编排按岗位层级生成：顶层岗位负责制定方案，非顶层执行岗位分工执行，有两名及以上直属执行岗的中层负责汇总；随后自动追加集成构建、最终复验（开启最终审查官时含最终审查），最后由你验收；测试/QA 岗位只参与最终复验，审查官只参与最终审查。"))}</p><footer>` +
            b("regen", esc(uiLanguage.translate("转为自动编排")), "", "primary") +
            "</footer>",
        )
      case "regen":
        auto = true
        change()
        hide()
        break
      case "leaveAuto":
        return pop(
          uiLanguage.translate("转为自定义流程？"),
          `<p>${esc(uiLanguage.translate("将保留当前自动生成的步骤作为可编辑步骤，之后增删岗位不再自动更新流程。确定转为自定义流程吗？"))}</p><footer>` +
            b("hide", esc(uiLanguage.translate("取消"))) +
            b("leaveAutoOk", esc(uiLanguage.translate("转为自定义")), "", "primary") +
            "</footer>",
        )
      case "leaveAutoOk":
        customize()
        change()
        hide()
        break
      case "newStep": {
        const step = { id: newId(), name: uiLanguage.translate("新步骤"), kind: "work", roles: [], instruction: "", input: "previous" }
        customize()
        spec.steps.push(step)
        selected.steps = step.id
        change()
        break
      }
      case "up":
      case "down": {
        const i = spec.steps.indexOf(item),
          j = i + (op === "up" ? -1 : 1)
        if (!spec.steps[j]) return
        if (item.dependsOn?.includes(spec.steps[j].id) || spec.steps[j].dependsOn?.includes(item.id))
          return toast("前置步骤必须排在依赖它的步骤之前")
        customize()
        spec.steps.splice(i, 1)
        spec.steps.splice(j, 0, item)
        change()
        break
      }
      case "remove":
        if (view === "steps" && spec.steps.some((t) => t.dependsOn?.includes(item.id)))
          return toast("请先解除其他步骤对该步骤的依赖")
        return pop(
          "移除「" + item.name + "」？",
          (view === "roles" ? "<p>下属改向其上级汇报，原会话保留为待分配，相关步骤移除该岗位。</p>" : "") +
            "<footer>" +
            b("hide", "取消") +
            b("removeOk", "确认移除", "", "danger") +
            "</footer>",
        )
      case "removeOk": {
        if (view === "roles") {
          for (const x of spec.roles) if (x.parent === item.id) x.parent = item.parent
          for (const x of assigned(item.id)) x.role = null
          for (const x of spec.steps) x.roles = x.roles.filter((r) => r !== item.id)
        } else if (view === "sessions") {
          detach(item)
          logins.delete(item.id)
        } else customize()
        spec[view] = spec[view].filter((x) => x !== item)
        hide()
        change()
        break
      }
      case "delete":
        return pop(
          "删除这个模板？",
          "<p>已创建的房间不会受影响。</p><footer>" +
            b("hide", "取消") +
            b("deleteOk", "删除", id, "danger") +
            "</footer>",
        )
      case "deleteOk": {
        const t = templates.find((x) => x.id === id)
        await api("deleteTemplate", { id, revision: t.revision })
        templates.splice(templates.indexOf(t), 1)
        if (t === current) current = null
        return library()
      }
      case "save":
        return pop(
          "保存团队模板",
          input("模板名称", "templateName", current?.name || "", "我的团队") +
            "<p>保留岗位、会话配置、模型和流程。不复制登录选择、对话历史或项目目录。</p><footer>" +
            (current ? b("saveNew", "另存为", "", "st-line") : "") +
            b("saveOk", current ? "更新模板" : "保存模板", "", "primary") +
            "</footer>",
        )
      case "saveNew":
      case "saveOk": {
        const replace = op === "saveOk" && current
        const result = await api("saveTemplate", {
          name: overlay.querySelector("input").value,
          spec,
          id: replace ? current.id : undefined,
          revision: replace ? current.revision : undefined,
        })
        if (replace) templates.splice(templates.indexOf(current), 1)
        current = result.template
        templates.unshift(current)
        hide()
        if (!edit) dirty = false
        sync()
        return toast("已保存到「团队模板」")
      }
      case "apply": {
        if (lock) return toast("运行中或已归档的团队可另存模板，结束后才能修改")
        if (!spec.roles.length) return showProblem("请先创建岗位")
        if (edit) {
          const renewed = initial.seats.filter(
            (x) =>
              member(x.member)?.session && member(x.member).agent.runtime !== prof(uid("sessions", x.sid))?.runtime,
          )
          if (renewed.length)
            return pop(
              "确认更新会话",
              "<p>" +
                renewed.map((x) => name(x.member)).join("、") +
                " 将解除原生会话绑定。原软件数据保留。</p><footer>" +
                b("hide", "取消") +
                b("applyOk", "保存团队", "", "primary") +
                "</footer>",
            )
          return handle("applyOk", "")
        }
        return pop(
          "创建项目房间",
          input("房间名称", "title", current?.name || "", "例如 产品研发") +
            input("项目目录", "directory", data.workspace) +
            "<p>请使用可信项目的绝对路径。创建房间不会调用模型。</p><footer>" +
            b("applyOk", "创建房间", "", "primary") +
            "</footer>",
        )
      }
      case "applyOk": {
        if (room !== roomId) return toast("当前房间已切换，请重新打开")
        const params = { spec, logins: [...logins], revision: initial?.revision, proposal: proposal?.id }
        if (!edit)
          Object.assign(params, {
            name: overlay.querySelector("[name=title]").value,
            directory: overlay.querySelector("[name=directory]").value,
          })
        if (await act(edit ? "saveFlow" : "createFlow", params)) {
          clearProblem()
          return true
        }
        hide()
        showProblem(lastActionError || "保存失败，请检查配置")
        return false
      }
    }
    render()
  }
  root.onclick = async (e) => {
    const el = e.target.closest("[data-st]")
    if (!el) return
    if (el.dataset.st === "aiWorkflowRun") {
      if (generating) return
      try {
        await handle(el.dataset.st, el.dataset.key)
      } catch (err) {
        toast(err.message)
      }
      return
    }
    if (submitting) return
    submitting = true
    try {
      await handle(el.dataset.st, el.dataset.key)
    } catch (err) {
      toast(err.message)
    } finally {
      submitting = false
    }
  }
  overlay.onchange = (e) => {
    if (e.target.id === "st-rt")
      $("#st-pre").innerHTML = e.target.value
        ? selectionHTML(e.target.value)
        : ""
  }
  if (proposal) {
    const m = initial.seats.find((x) => x.member === proposal.manager)
    addRole(uid("sessions", m?.sid)?.role || null, proposal.name, proposal.duty)
  }
  render()
  if (gallery) library()
}

function flowControls() {
  const run = d.run
  const deadline = run?.state === "paused" && persistentDeadlinePassed(run)
  if (d.clarification && !d.room.archivedAt)
    return '<span class="badge">等待需求确认</span>' + btn("roomMenu", icon("more"), "", "small", "房间选项")
  return (
    (run
      ? (d.flow.waiting
          ? btn("gate", "查看交付", "", "primary")
          : deadline
            ? btn("restartRun", "开始新一轮", "", "muted")
            : btn(
                run.state === "paused" ? "resume" : "pause",
                run.state === "paused"
                  ? run.usedWakes >= run.maxAutoWakes
                    ? "追加 " + wakeTopUpFor(run) + " 次并恢复"
                    : "恢复"
                  : "暂停",
                "",
                "muted",
              )) + (d.jobs.length ? btn("stop", "停止", "", "danger") : "")
      : btn("editStudio", icon("sliders", 15) + " 团队", "", "muted") +
        btn("launch", icon("play", 14) + " 启动流程", "", "primary")) +
    btn("controls", "运行设置", "", "muted") +
    btn("roomMenu", icon("more"), "", "small")
  )
}
function flowMenu() {
  modal(
    esc(d.room.name),
    "<p>" +
      esc(d.directory) +
      "</p>" +
      btn("editStudio", icon("users") + " 查看团队与流程", "", "line") +
      (d.room.archivedAt
        ? btn("restore", "恢复房间", "", "line")
        : btn("editDirectory", icon("folder", 16) + " 更改项目目录", "", "line") +
          (d.run ? btn("cancel", "取消本轮流程", "", "line") : "") +
          btn("archive", "归档房间", "", "line")),
  )
}
function lobbyHome() {
  const available = data.tools.filter((t) => t.path)
  const rooms = data.rooms.filter((r) => r.id !== room && !r.archivedAt)
    .sort((a,b) => b.pending - a.pending || Number(b.active) - Number(a.active))
  const option = (op, mark, title, description) => btn(op,
    `<i>${icon(mark,21)}</i><div><strong>${title}</strong><small>${description}</small></div>${icon("arrow",16)}`,
    "", "start-option")
  return `<div class="lobby">
    <section class="lobby-intro">
      <div><h1>搭建你的 AI 团队</h1>
      <p>让主策拆解任务，执行者并行协作，<br>最后由你验收成果。</p>
      ${btn("quick", "快速开始" + icon("arrow",17), "", "primary")}</div>
      <img src="/workspace.svg" alt="" />
    </section>
    <div class="start-options">
      ${option("studio","plus","空白创建","自定义岗位和工作流程")}
      ${option("gallery","box","从模板开始","复用团队配置")}
      ${option("classic","users","经典房间","直接和多个成员对话")}
    </div>
    ${rooms.length ? `<section class="lobby-rooms"><div class="row"><h3>我的房间</h3>${btn("findRoom",icon("search",15)+" 搜索房间","","plain")}</div>
      ${rooms.slice(0, 4).map((r) => btn("switch", icon("hash",16)+`<strong translate="no">${esc(r.name)}</strong>
        <small>${r.count} ${uiLanguage.translate("位成员")}</small>
        <span class="room-state ${r.pending ? "pending" : r.active ? "working" : ""}">${r.pending ? "待我决定" : r.active ? "运行中" : "空闲"}</span>`+icon("arrow",16),r.id,"room-link")).join("")}</section>` : ""}
    <section class="lobby-tools"><div class="row"><h3>本机工具</h3>${btn("tools",icon("sliders",15)+" 管理连接","tools","plain")}</div>
      <div class="tools-list">${available.map((t) => `<span>${av(t.runtime)}<b translate="no">${esc(t.name)}</b></span>`).join("") || "<p>尚未检测到工具，请先连接 CLI 或 API。</p>"}</div>
    </section>
  </div>`
}
function flowWelcome() {
  if (!d.flow)
    return lobbyHome()
  const f = d.flow
  const path = f.spec.steps.slice(0, 4).map((s) => `<span translate="no">${esc(s.name)}</span>`).join(icon("arrow", 13))
  return `<div class="welcome room-intro"><div class="st-band">${active()
    .slice(0, 8)
    .map((m) => av(m.agent.runtime))
    .join(
      "",
    )}</div><h1 translate="no">${esc(d.room.name)}</h1><p>${f.spec.roles.length} 个岗位 · ${f.spec.sessions.length} 个会话 · ${f.spec.steps.length} 个步骤</p>${path ? btn("showSteps", path + (f.spec.steps.length > 4 ? "<span>…</span>" : ""), "", "step-preview", "查看工作流程") : ""}<div class="suggest">${d.clarification ? '<span class="badge">请先完成下方需求确认</span>' : btn("editStudio", icon("users", 16) + " 编辑团队", "", "st-line") + btn("launch", icon("play", 15) + " 启动流程", "", "primary")}</div></div>`
}
function flowPath(steps) {
  if (!steps.some((step) => step.dependsOn)) return "<p>" + esc(steps.map((step) => step.name).join(" → ")) + "</p>"
  return (
    '<ol class="st-deps">' +
    steps
      .map((step, i) => {
        const previous = steps.slice(0, i).findLast((x) => x.kind !== "gate")
        const parents = step.dependsOn ?? (previous ? [previous.id] : [])
        const text =
          step.kind === "gate"
            ? "等待全部前序交付并由你确认"
            : parents.length
              ? "等待 " + parents.map((id) => steps.find((x) => x.id === id).name).join("、")
              : "独立启动"
        return "<li>" + esc(step.name) + "<small>" + esc(text) + "</small></li>"
      })
      .join("") +
    "</ol>"
  )
}
function flowSide() {
  const f = d.flow,
    t = d.run
  const proposals = f.proposals.length
    ? btn("proposals", icon("spark", 16) + " 岗位建议 · " + f.proposals.length, "", "line")
    : ""
  const edit = btn("editStudio", icon("sliders", 15) + (t ? " 查看设计" : " 编辑团队"), "", "plain")
  const status = t
    ? `<div class="mode"><div><strong>${t.persistent ? esc(uiLanguage.translate("持续模式")) + " · " : ""}${state[t.state]} · ${t.usedWakes} / ${t.maxAutoWakes} 次${t.persistent ? " · " + esc(uiLanguage.translate("自动恢复")) + " " + Number(t.persistentRecoveries || 0) + "/20" : ""}</strong>${
        t.persistent && t.persistentDeadlineAt
          ? `<small>${esc(uiLanguage.translate("持续至"))} ${esc(new Date(t.persistentDeadlineAt).toLocaleString(uiLanguage.locale))}${persistentDeadlinePassed(t) ? ` · <span class="run-expired">${esc(uiLanguage.translate("已到期"))}</span>` : ""}</small>`
          : ""
      }<p translate="no">${esc(t.objective)}</p></div></div>`
    : ""
  const gate = f.waiting ? btn("gate", "查看交付并决定", "", "primary") : ""
  if (tab === "决策") return proposals + gate || empty("暂无待决定事项", "需要人工确认时，流程会在此等候。")
  if (tab === "任务")
    return `<div class="row"><h3>工作流程</h3>${edit}</div>${status}${gate}${f.spec.steps
      .map(
        (step, i) =>
          `<div class="card"><small>${i + 1} · ${step.kind === "plan" ? "执行计划" : phaseNames[step.kind]} ${t ? (f.progress[i] ? " · " + f.progress[i] : "") : ""}</small><strong>${esc(step.name)}</strong><p>${esc(step.instruction)}</p>${f.results
            .filter((x) => x.idx === i)
            .map((x) => flowResult(x, step.kind === "plan"))
            .join("")}</div>`,
      )
      .join("")}`
  return `<div class="row"><h3>团队 · ${active().length} 会话</h3>${edit}</div>${status}${gate}${proposals}${usageStrip()}
 ${active()
   .map((m) =>
     btn(
       "member",
       av(m.agent.runtime) +
         `<div><strong>${name(m.id)}</strong><small>${m.job && m.job !== m.name ? esc(m.job) + " · " : ""}${esc(m.model || tool(m.agent.runtime).name)}</small></div>${d.jobs.some((j) => j.member === m.id) ? '<i class="dot"></i>' : ""}`,
       m.id,
       "member" + (inspectorMemberId === m.id ? " active" : ""),
     ),
   )
   .join("")}
 <hr>${btn("tab", icon("arrow", 16) + " 查看 " + f.spec.steps.length + " 步流程", "任务", "line")}`
}
function flowResult(x, plan = false) {
  return `<details class="st-result"><summary>${plan ? "查看本轮执行计划 · " : ""}${name(x.member)}</summary><div class="text">${esc(x.body)}</div>${x.artifact ? btn("artifact", "查看 diff", x.artifact, "plain") : ""}</details>`
}
function flowMember(m) {
  return openMemberInspector(m.id)
}
const flowActions = [
  "gallery",
  "editStudio",
  "launch",
  "gate",
  "flowConfirm",
  "flowBack",
  "proposals",
  "adopt",
  "dismissProposal",
  "restartRun",
]
async function runFlowAction(op, id) {
  const f = d.flow
  if (op === "restartRun") {
    const run = d.run
    if (!run) return runFlowAction("launch")
    if (!persistentDeadlinePassed(run)) return act("resume")
    const isolated = !!(d?.controls?.state?.isolation && !d.controls.state.cleaned)
    const question = isolated
      ? "已到持续模式最长运行时间。将结束本轮，并先处理上一轮独立 Git 工作树后再启动新一轮。当前未完成的步骤会被取消。要继续吗？"
      : "已到持续模式最长运行时间。将结束本轮并开始新一轮，当前未完成的步骤会被取消。要继续吗？"
    if (!window.confirm(uiLanguage.translate(question))) return
    if (await act("cancel")) {
      if (isolated) {
        toast(uiLanguage.translate("已结束本轮。请先在运行设置中清理或保留上一轮工作树，再启动新一轮。"))
        return showControls()
      }
      return runFlowAction("launch")
    }
    return
  }
  if (op === "gallery") {
    closeSides()
    return studio(false, true)
  }
  if (op === "editStudio") return studio(true)
  if (op === "proposals")
    return modal(
      "岗位建议",
      f.proposals
        .map(
          (x) =>
            `<div class="card"><small>${name(x.manager)} 提议增设</small><strong>${esc(x.name)}</strong><p>${esc(x.duty)}</p><p>${esc(x.reason)}</p><footer>${btn("dismissProposal", "忽略", x.id, "muted")}${!d.room.archivedAt && !d.run ? btn("adopt", "加入画布草稿", x.id, "primary") : "本轮结束后可加入画布"}</footer></div>`,
        )
        .join(""),
    )
  if (op === "adopt")
    return studio(
      true,
      false,
      f.proposals.find((x) => x.id === id),
    )
  if (op === "dismissProposal") return act(op, { proposal: id })
  if (op === "launch") {
    const persistent = d.controls?.settings?.persistent === true
    const missing = f.spec.sessions.find(
      (s) =>
        f.spec.steps.some((t) => t.roles.includes(s.role)) &&
        !tool(f.spec.profiles.find((p) => p.id === s.profile)?.runtime)?.path,
    )
    if (missing)
      return modal(
        "请检查参与会话",
        `<p>${esc(missing.name)} 尚未绑定可用的本机工具。</p>${btn("editStudio", "去配置", "", "primary")}`,
      )
    modal(
      "启动工作流程",
      form(
        "startFlow",
        `<input type="hidden" name="revision" value="${f.revision}">${flowPath(f.spec.steps)}
 <label>本轮目标<textarea name="goal" rows="5" placeholder="说明要交付什么、允许修改的范围和验收标准" required maxlength="5000"></textarea></label>
 <p>启动后主策会先读取最新项目现状与本轮目标，自动生成本轮执行计划并给各岗位分配 TASK；执行计划不会改动主骨架。</p>
 ${launchBanner()}<div id="launch-preflight" class="preflight" role="status" aria-live="polite" hidden></div><p>预计 ${f.calls} 次会话调用，最多 ${f.parallel} 个并行。使用本机账户，可能产生费用。</p>`,
        persistent ? "确认并启动持续模式" : "开始执行",
      ),
    )
    {
      const startForm = $("#dialog form[data-op=startFlow]")
      if (startForm) attachGoalDrop(startForm, startForm.querySelector("textarea[name=goal]"))
      const pre = $("#launch-preflight")
      if (pre)
        void api("preflight")
          .then((result) => {
            const issues = (result?.checks || []).filter((item) => item.level !== "ok")
            if (!issues.length) return
            pre.hidden = false
            pre.innerHTML = issues
              .map(
                (item) =>
                  `<p class="preflight-item ${esc(item.level)}"><b>${esc(item.level === "block" ? "需先处理" : "注意")}</b> ${esc(item.title)}${item.detail ? "<small>" + esc(item.detail) + "</small>" : ""}</p>`,
              )
              .join("")
          })
          .catch(() => {})
    }
    return
  }
  if (op === "gate") {
    const step = f.spec.steps[f.idx]
    const choices = f.spec.steps
      .slice(0, f.idx)
      .map((x, i) => (x.kind === "gate" ? "" : pick(i, x.name)))
      .join("")
    let deliverables = []
    let deliverableSource = "scan"
    let deliverableNotes = null
    const loadDeliverables = async () => {
      const listed = await api("listDeliverables").catch(() => ({ items: [], source: "scan", notes: null }))
      deliverables = listed.items || []
      deliverableSource = listed.source || "scan"
      deliverableNotes = listed.notes && typeof listed.notes === "object" ? listed.notes : null
    }
    await loadDeliverables()
    const sizeText = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB")
    const reviewKey = `rooms.deliverables.${d.run.id}`
    let reviewStates = {}
    try {
      const parsed = JSON.parse(localStorage.getItem(reviewKey) || "{}")
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) reviewStates = parsed
    } catch {}
    const reviewOf = (item) => {
      const saved = reviewStates[item.path]
      if (!saved || saved.size !== item.size || saved.mtime !== item.mtime) return "unverified"
      return ["ok", "problem", "unverified"].includes(saved.state) ? saved.state : "unverified"
    }
    const setReview = (item, state) => {
      reviewStates[item.path] = { state, size: item.size, mtime: item.mtime }
      try {
        localStorage.setItem(reviewKey, JSON.stringify(reviewStates))
      } catch {}
    }
    const reviewLabels = { ok: "通过", problem: "有问题", unverified: "未验证" }
    const deliverableSection = () => {
      if (!deliverables.length) return ""
      const passed = deliverables.filter((item) => reviewOf(item) === "ok").length
      const problems = deliverables.filter((item) => reviewOf(item) === "problem")
      return `<div class="st-deliver"><div class="st-deliver-head"><strong>${esc(uiLanguage.translate("可直接验收的交付文件"))}</strong>
        <small class="st-deliver-hint">${esc(uiLanguage.translate(deliverableSource === "ai" ? "由本轮 AI 根据你的要求判定" : "按本轮目标扫描筛选"))} · ${esc(uiLanguage.translate("已通过 {0} / {1} 项").replace("{0}", passed).replace("{1}", deliverables.length))}</small>
        <button type="button" class="small plain" data-rescan="1">${esc(uiLanguage.translate("重新扫描"))}</button></div>
        ${deliverables
          .map((item, i) => {
            const state = reviewOf(item)
            return `<div class="st-run"><div><b title="${esc(item.path)}">${esc(item.path)}</b><small>${esc(item.kind.toUpperCase())} · ${esc(sizeText(item.size))} · ${esc(new Date(item.mtime).toLocaleString(uiLanguage.locale))}</small></div>
            <div class="st-run-actions"><button type="button" class="st-line" data-run="${i}">${esc(uiLanguage.translate("运行 / 打开"))}</button><button type="button" class="plain" data-reveal="${i}">${esc(uiLanguage.translate("所在文件夹"))}</button><button type="button" class="plain" data-copyrun="${i}">${esc(uiLanguage.translate("复制路径"))}</button></div>
            <div class="st-review" role="group" aria-label="${esc(uiLanguage.translate("验收状态"))}">${["ok", "problem", "unverified"]
              .map(
                (value) =>
                  `<button type="button" class="review-btn ${value}${state === value ? " active" : ""}" data-review="${value}" data-path="${esc(item.path)}" aria-pressed="${state === value}">${esc(uiLanguage.translate(reviewLabels[value]))}</button>`,
              )
              .join("")}</div></div>`
          })
          .join("")}
        ${problems.length ? `<div class="st-review-foot"><span>${esc(uiLanguage.translate("有 {0} 项标记为有问题").replace("{0}", problems.length))}</span><button type="button" class="small" id="st-rework-from-review">${esc(uiLanguage.translate("把问题项写入意见"))}</button></div>` : ""}</div>`
    }
    const notesSection = () => {
      if (!deliverableNotes) return ""
      const groups = [
        ["updated", "主要更新"],
        ["fixed", "主要修复"],
        ["changed", "主要更改"],
      ]
        .map(([key, label]) => {
          const items = Array.isArray(deliverableNotes[key]) ? deliverableNotes[key].filter((item) => typeof item === "string" && item.trim()) : []
          return items.length
            ? `<div class="st-notes-group"><strong>${esc(uiLanguage.translate(label))}</strong><ul>${items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></div>`
            : ""
        })
        .filter(Boolean)
      if (!groups.length) return ""
      return `<div class="st-notes"><div class="st-notes-head"><strong>${esc(uiLanguage.translate("本轮交付速览"))}</strong><small>${esc(uiLanguage.translate("给玩家看的简短日志"))}</small></div>${groups.join("")}</div>`
    }
    modal(
      esc(step?.name || "交付验收"),
      `<div id="st-gate" data-run="${d.run.id}" data-v="${f.version}">${qualityBanner()}<div id="st-deliver-wrap">${deliverableSection()}${notesSection()}</div><p translate="no">${esc(step?.instruction || d.run.objective)}</p>
 ${f.spec.steps
   .slice(0, f.idx)
   .map((t, i) =>
     t.kind === "gate"
       ? ""
       : `<label>${esc(t.name)}</label>${f.results
           .filter((x) => x.idx === i)
           .map(flowResult)
           .join("")}`,
   )
   .join("")}
 <label>意见<textarea id="st-feedback" rows="2" maxlength="2000" placeholder="退回时请说明修改要求"></textarea></label>
 ${choices ? `<label>退回步骤<select id="st-back"><option value="">选择步骤</option>${choices}</select></label><div id="st-rework"></div>` : ""}
 <footer>${choices ? btn("flowBack", "退回", "", "muted") : ""}${btn("flowConfirm", f.idx >= f.spec.steps.length - 1 ? "确认验收" : "确认并继续", "", "primary")}</footer></div>`,
    )
    const gate = $("#st-gate")
    const refreshDeliverables = () => {
      const wrap = $("#st-deliver-wrap")
      if (!wrap) return
      const top = $("#modal").scrollTop
      wrap.innerHTML = deliverableSection() + notesSection()
      $("#modal").scrollTop = top
    }
    gate.addEventListener("click", async (ev) => {
      const button = ev.target.closest("button")
      if (!button) return
      if (button.dataset.rescan !== undefined) {
        button.disabled = true
        button.textContent = uiLanguage.translate("正在扫描…")
        try {
          const listed = await api("listDeliverables")
          deliverables = listed.items || []
          deliverableSource = listed.source || "scan"
          deliverableNotes = listed.notes && typeof listed.notes === "object" ? listed.notes : null
        } catch (err) {
          toast(err.message)
        }
        refreshDeliverables()
        return
      }
      if (button.dataset.review) {
        const item = deliverables.find((x) => x.path === button.dataset.path)
        if (item) {
          setReview(item, button.dataset.review)
          refreshDeliverables()
        }
        return
      }
      if (button.id === "st-rework-from-review") {
        const field = $("#st-feedback")
        if (!field) return
        const existing = field.value.split(/\r?\n/).map((line) => line.trim())
        const lines = deliverables
          .filter((item) => reviewOf(item) === "problem")
          .map((item) => "- " + item.path + (uiLanguage.locale === "en" ? ": " : "：") + uiLanguage.translate("有问题"))
          .filter((line) => !existing.includes(line))
        if (!lines.length) {
          toast(uiLanguage.translate("这些问题项已在意见中"))
          return
        }
        const current = field.value.trim()
        const next = [current, ...lines].filter(Boolean).join("\n")
        const max = Number(field.maxLength) > 0 ? Number(field.maxLength) : 2000
        if (next.length > max) {
          toast(uiLanguage.translate("意见接近字数上限，请精简后再写入问题项"))
          return
        }
        field.value = next
        field.focus()
        toast(uiLanguage.translate("已把问题项写入意见，请补充修改要求"))
        return
      }
      const item =
        button.dataset.run !== undefined
          ? deliverables[Number(button.dataset.run)]
          : button.dataset.reveal !== undefined
            ? deliverables[Number(button.dataset.reveal)]
            : button.dataset.copyrun !== undefined
              ? deliverables[Number(button.dataset.copyrun)]
              : null
      if (!item) return
      if (button.dataset.run !== undefined) {
        try {
          await api("launchDeliverable", { path: item.path })
          toast("已启动：" + item.path)
        } catch (err) {
          toast(err.message)
        }
      } else if (button.dataset.reveal !== undefined) {
        try {
          await api("revealDeliverable", { path: item.path })
        } catch (err) {
          toast(err.message)
        }
      } else if (button.dataset.copyrun !== undefined) {
        try {
          await navigator.clipboard.writeText(item.full)
          toast("已复制路径：" + item.full)
        } catch {
          toast(item.full)
        }
      }
    })
    const back = $("#st-back")
    if (!back) return
    const container = $("#st-rework")
    const submit = $("#st-gate [data-do=flowBack]")
    const confirm = $("#st-gate [data-do=flowConfirm]")
    const update = () => {
      const chosen = back.value !== ""
      const idx = Number(back.value)
      const count = container.querySelectorAll("input:checked").length
      const all = container.querySelector("button")
      if (all) all.textContent = count === container.querySelectorAll("input").length ? "清空" : "全选"
      const partial = chosen && f.spec.steps[idx].kind === "work"
      submit.disabled = !chosen || (partial && !count)
      confirm.disabled = chosen
      if (!chosen) return
      const downstream = f.results.filter((x) => f.parents[x.idx].includes(idx)).length
      const current = f.results.filter((x) => x.idx === idx).length
      $("#st-impact").textContent =
        (partial ? "本步重做 " + count + " 份，保留 " + (current - count) + " 份。" : "本步全部重做。") +
        (downstream ? "后续已完成的 " + downstream + " 份交付将重新生成。" : "") +
        "回到当前验收点预计调用 " +
        ((partial ? count : current) + downstream) +
        " 次。"
    }
    back.onchange = () => {
      const idx = Number(back.value)
      const work = f.spec.steps[idx].kind === "work"
      const results = f.results.filter((x) => x.idx === idx)
      container.innerHTML =
        back.value === ""
          ? ""
          : (work
              ? '<div class="st-row"><strong>指定返工会话</strong><button type="button" class="plain">全选</button></div><div class="st-people">' +
                results
                  .map(
                    (x) =>
                      '<label><input type="checkbox" value="' +
                      esc(x.member) +
                      '" ' +
                      (results.length === 1 ? "checked" : "") +
                      ">" +
                      name(x.member) +
                      "</label>",
                  )
                  .join("") +
                "</div>"
              : "") + '<p id="st-impact"></p>'
      const all = container.querySelector("button")
      if (all)
        all.onclick = () => {
          const boxes = [...container.querySelectorAll("input")]
          const select = !boxes.every((x) => x.checked)
          for (const box of boxes) box.checked = select
          update()
        }
      update()
    }
    container.onchange = update
    update()
    return
  }
  const el = $("#st-gate")
  return act("confirmFlow", {
    run: el.dataset.run,
    version: Number(el.dataset.v),
    apply: op === "flowConfirm" && !!$("#st-apply")?.checked,
    note: el.querySelector("#st-feedback").value,
    members:
      op === "flowBack" && $("#st-rework input")
        ? [...el.querySelectorAll("#st-rework input:checked")].map((x) => x.value)
        : undefined,
    back: op === "flowBack" ? $("#st-back").value : undefined,
  })
}
