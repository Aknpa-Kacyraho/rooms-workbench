function modelChoices(runtime, login = false) {
  const t = tool(runtime)
  const catalog =
    Array.isArray(t?.catalog) && t.catalog.length
      ? t.catalog
      : (t?.models || []).map((id) => ({ id, name: id, source: t?.name || runtime, provider: runtime, efforts: t?.efforts || [] }))
  return catalog.map((item) => ({
    ...item,
    source: runtime === "deepseek-harness" && login ? "DeepSeek 账号登录" : item.source || t?.name || runtime,
  }))
}
function modelLabel(runtime, model, login = false) {
  if (!model) return ""
  const entry = modelChoices(runtime, login).find((item) => item.id === model)
  return entry ? entry.source + " · " + (entry.name || entry.id) : model
}
function effortsFor(runtime, model, login = false, keep = "") {
  const t = tool(runtime)
  const entry = model ? modelChoices(runtime, login).find((item) => item.id === model) : null
  let list = model ? entry?.efforts || (t?.freeModel ? t?.efforts || [] : []) : t?.efforts || []
  list = [...new Set(list)]
  if (keep && !list.includes(keep)) return [...list, keep]
  return list
}
function effortOptionsHTML(efforts, value = "") {
  return (
    '<option value="">默认</option>' +
    efforts.map((v) => `<option value="${esc(v)}" ${v === value ? "selected" : ""}>${esc(v)}</option>`).join("")
  )
}
function modelOptionsHTML(runtime, model, login = false) {
  const seen = new Set()
  const groups = new Map()
  for (const item of modelChoices(runtime, login)) {
    if (!item.id || seen.has(item.id)) continue
    seen.add(item.id)
    if (!groups.has(item.source)) groups.set(item.source, [])
    groups.get(item.source).push(item)
  }
  if (model && !seen.has(model)) {
    if (!groups.has("当前配置")) groups.set("当前配置", [])
    groups.get("当前配置").push({ id: model, name: model, source: "当前配置" })
  }
  return (
    '<option value="">工具默认</option>' +
    [...groups.entries()]
      .map(
        ([source, list]) =>
          `<optgroup label="${esc(source)}">` +
          list
            .map(
              (item) =>
                `<option value="${esc(item.id)}" ${item.id === model ? "selected" : ""} title="${esc(item.id)}">${esc(source + " · " + (item.name || item.id))}</option>`,
            )
            .join("") +
          "</optgroup>",
      )
      .join("")
  )
}
function selectionHTML(runtime, model = "", effort = "", login = false, compact = false) {
  const t = tool(runtime)
  const free = !!t?.freeModel
  const modelField = free
    ? `<input name="model" data-model-input list="model-list-${esc(runtime)}" value="${esc(model)}" placeholder="留空用工具默认模型，或填写模型 ID" autocomplete="off" aria-label="${esc(t?.name || runtime)} 模型">${
        t?.models?.length
          ? `<datalist id="model-list-${esc(runtime)}">${t.models.map((id) => `<option value="${esc(id)}"></option>`).join("")}</datalist>`
          : ""
      }`
    : `<select name="model" data-model-select aria-label="${esc(t?.name || runtime)} 模型">${modelOptionsHTML(runtime, model, login)}</select>`
  return `<div class="model-options" data-runtime="${esc(runtime)}" data-compact="${compact ? "1" : "0"}">
 <label><span>模型</span>${modelField}</label>
 <label><span>推理强度</span><select name="effort" data-effort-select>${effortOptionsHTML(effortsFor(runtime, model, login, effort), effort)}</select></label>
 ${!compact && t?.hint ? `<small>${esc(t.hint)}</small>` : ""}
 ${!compact && runtime === "deepseek-harness" ? `<label class="choice">使用 Harness 已保存的登录<input name="login" type="checkbox" ${login ? "checked" : ""}></label>` : ""}
 </div>`
}
function syncModelSelection(e) {
  const target = e.target
  const box = target.closest?.(".model-options")
  if (!box) return
  const runtime = box.dataset.runtime
  const login = !!box.querySelector("[name=login]")?.checked
  if (target.matches("[data-model-select], [data-model-input]")) {
    const select = box.querySelector("[data-effort-select]")
    if (!select) return
    const previous = select.value
    const choices = effortsFor(runtime, target.value, login, "")
    const next = choices.includes(previous) ? previous : ""
    const rendered = [...select.options].slice(1).map((o) => o.value)
    if (rendered.length !== choices.length || rendered.some((v, i) => v !== choices[i]) || select.value !== next) {
      select.innerHTML = effortOptionsHTML(choices, next)
      select.value = next
      if (next !== previous) select.dispatchEvent(new Event("input", { bubbles: true }))
    }
  } else if (e.type === "change" && target.matches("[name=login]")) {
    const model = box.querySelector("[data-model-select], [data-model-input]")?.value || ""
    const effort = box.querySelector("[data-effort-select]")?.value || ""
    box.outerHTML = selectionHTML(runtime, model, effort, target.checked, box.dataset.compact === "1")
  }
}
document.addEventListener("change", syncModelSelection, true)
document.addEventListener("input", syncModelSelection, true)

function teamDialog() {
  const harness = "deepseek-harness"
  const available = data.tools.filter((t) => t.path)
  const defaultTool = available[0]?.runtime || "opencode"
  const option = (value, label, selected) =>
    `<option value="${esc(value)}" ${value === selected ? "selected" : ""}>${esc(label)}</option>`
  const toolOptions = (current) =>
    data.tools.map((t) => option(t.runtime, t.name + (t.path ? "" : "（未找到）"), current)).join("")
  const seat = (runtime, name, job, duty, parent = -1) => ({
    runtime,
    name: uiLanguage.translate(name),
    job: uiLanguage.translate(job),
    duty: uiLanguage.translate(duty),
    parent,
    model: "",
    effort: "",
    login: false,
  })
  const chiefRuntime = data.tools.find((t) => t.runtime === "codex" && t.path)?.runtime || defaultTool
  const chief = () => seat(chiefRuntime, "主策", "主策", "确定目标和验收标准，拆分任务，仅在点名时审阅简报并提出建议。")
  const blank = (runtime, n) =>
    seat(runtime, "成员 " + n, "执行", "完成指派范围内的工作，提交结果、验证证据和遗留问题。")
  const templates = {
    deepseek: {
      title: "Codex + DeepSeek Harness",
      roster: [
        chief(),
        seat(harness, "技术组长", "技术统筹", "拆解技术依赖，检查实现与测试证据，汇总组内结论和风险。", 0),
        seat(harness, "交互", "界面与体验", "实现关键操作流程，检查交互反馈和窄屏适配。", 1),
        seat(harness, "开发", "功能实现", "实现业务逻辑和数据接口，说明边界情况及影响范围。", 1),
        seat(harness, "测试", "测试验证", "复现问题，验证关键流程和回归风险，报告证据。", 1),
      ],
    },
    opencode: {
      title: "Codex + 8 个 OpenCode",
      roster: [
        chief(),
        seat("opencode", "架构", "架构与集成", "定义接口和模块边界，完成集成检查，兼顾组内结果汇总。", 0),
        seat("opencode", "产品", "需求分析", "梳理使用场景、需求边界和可核查的验收条件。", 1),
        seat("opencode", "设计", "交互设计", "设计操作路径、布局和异常状态的反馈。", 1),
        seat("opencode", "前端", "界面开发", "实现交互界面并验证不同屏幕下的使用体验。", 1),
        seat("opencode", "后端", "服务开发", "实现业务规则和接口契约，验证异常分支。", 1),
        seat("opencode", "数据", "数据管理", "设计数据结构，核对一致性、兼容性和恢复路径。", 1),
        seat("opencode", "审查", "代码评审", "检查变更的正确性、权限边界和潜在回归。", 1),
        seat("opencode", "测试", "质量验证", "覆盖关键场景和边界条件，记录验证证据。", 1),
      ],
    },
    custom: { title: "自定义团队", roster: [chief(), { ...blank(defaultTool, 1), parent: 0 }] },
    flat: {
      title: "自由讨论",
      roster: available.map((t) => seat(t.runtime, t.name, "讨论", "提出独立观点，说明依据和取舍。")),
    },
  }
  modal(
    "新建房间",
    `<form id="room-team">
    <div class="team-project">
      <label>房间名称<input id="team-name" name="name" maxlength="50" placeholder="例如：产品设计" required autofocus></label>
      <label>项目目录<input id="team-directory" name="directory" value="${esc(data.workspace)}" maxlength="2048" placeholder="可信项目的绝对路径" required></label>
    </div>
    <div class="team-controls">
      <label>团队模板<select id="team-template">${Object.entries(templates)
        .map(([id, t]) => option(id, t.title))
        .join("")}</select></label>
      <label>协作方式<select id="team-mode"><option value="lean">精简协作</option><option value="managed">传统管理</option><option value="flat">自由讨论</option></select></label>
      <label>主策<select id="team-chief"></select></label>
    </div>
    <div class="team-guide" id="team-guide"></div>
    <div class="team-grid">
      <div class="team-roster">
        <div class="row"><h3>岗位编排</h3><small id="team-count"></small></div>
        <div id="team-seats" aria-label="选择岗位"></div>
        <div class="team-batch">
          <select id="team-tool" aria-label="批量添加的工具">${toolOptions(available.find((t) => t.runtime === harness)?.runtime || defaultTool)}</select>
          <select id="team-amount" aria-label="添加数量"></select>
          <button type="button" id="team-add" class="plain">${icon("plus", 16)}添加</button>
        </div>
      </div>
      <div id="team-editor"></div>
    </div>
    <label id="team-share" class="choice"><input type="checkbox" name="shareDiff">
      <span>允许组长获取精简的代码差异片段<small>本机工具可能将这些片段发送给模型提供方。请先确认项目允许共享。</small></span>
    </label>
    <footer><small id="team-notice" role="status"></small>${btn("dismiss", "取消", "", "muted")}<button type="submit" class="primary">创建房间</button></footer>
  </form>`,
  )
  const form = $("#room-team")
  const mode = $("#team-mode")
  const leader = $("#team-chief")
  const editor = $("#team-editor")
  const share = form.querySelector("[name=shareDiff]")
  const amount = $("#team-amount")
  const isLean = () => mode.value === "lean"
  const isFlat = () => mode.value === "flat"
  let roster, chiefIndex, selected, previousMode
  function loadTemplate() {
    const id = $("#team-template").value
    roster = templates[id].roster.map((m) => ({ ...m }))
    if (id === "deepseek")
      roster
        .slice(1)
        .forEach((seat, i) => Object.assign(seat, { effort: i === 0 ? "high" : "low" }))
    mode.value = id === "flat" ? "flat" : "lean"
    previousMode = mode.value
    chiefIndex = roster.length ? 0 : -1
    if (isFlat())
      roster.forEach((m, index) => {
        if (index !== chiefIndex) m.parent = chiefIndex
      })
    selected = chiefIndex
    share.checked = false
    $("#team-tool").value = id === "deepseek" ? harness : id === "opencode" ? id : defaultTool
    renderTeam()
  }
  function display(i) {
    return roster[i].name.trim() || "成员 " + (i + 1)
  }
  function parent(i) {
    return isFlat() || i === chiefIndex ? -1 : isLean() ? roster[i].parent : chiefIndex
  }
  function ancestors(i) {
    const path = []
    while (i !== -1 && !path.includes(i)) {
      path.push(i)
      i = parent(i)
    }
    return path
  }
  function chooseChief(next) {
    if (next === chiefIndex) return
    if (chiefIndex !== -1) roster[chiefIndex].parent = next
    roster[next].parent = -1
    chiefIndex = next
  }
  function renderRoster() {
    const capacity = isFlat() ? 10 : 11
    const room = Math.max(0, capacity - roster.length)
    const indices = roster.map((_, i) => i)
    leader.disabled = isFlat() || !roster.length
    leader.innerHTML = leader.disabled
      ? option(-1, "无主策")
      : indices.map((i) => option(i, display(i), chiefIndex)).join("")
    const groups = indices.filter((i) => i !== chiefIndex && indices.some((j) => parent(j) === i))
    const list = (root, depth) =>
      indices
        .filter((i) => parent(i) === root)
        .map((i) => {
          const m = roster[i]
          const level = groups.includes(i) ? "兼组长" : !isFlat() && i === chiefIndex ? "主策" : ""
          return (
            `<button type="button" data-seat="${i}" class="team-seat depth-${Math.min(3, depth)}" aria-pressed="${i === selected}">
        ${av(m.runtime)}<span><strong>${esc(display(i))}</strong><small ${tool(m.runtime)?.path ? "" : 'class="failed"'}>${esc(m.model || tool(m.runtime)?.name)}${m.effort ? " · " + esc(m.effort) : ""}${tool(m.runtime)?.path ? "" : " · 未找到"}</small></span>
        ${level ? `<span class="badge">${level}</span>` : ""}
      </button>` + list(i, depth + 1)
          )
        })
        .join("")
    const seats = $("#team-seats")
    const scroll = seats.scrollTop
    seats.innerHTML = list(-1, 0)
    seats.scrollTop = scroll
    $("#team-count").textContent = isFlat()
      ? `${roster.length} / 10 人`
      : `${Math.max(0, roster.length - 1)} / 10 个执行岗`
    const previous = Number(amount.value) || 1
    amount.innerHTML =
      Array.from({ length: room }, (_, i) => option(i + 1, i + 1 + " 人", Math.min(previous, room))).join("") ||
      option(0, "已满")
    amount.disabled = $("#team-add").disabled = $("#team-tool").disabled = !room
    $("#team-guide").textContent = isLean()
      ? "组长也能接任务。组员交齐后，系统按汇报关系逐级汇总。只有你手动提交最终简报，主策才会审阅。"
      : isFlat()
        ? "成员平等讨论，可通知所有人或单独指定成员。"
        : "主策直接分派任务并审核结果。启动阶段后，主策可自动跟进，最后由你验收。"
    $("#team-share").hidden = !isLean() || !groups.length
    if ($("#team-share").hidden) share.checked = false
    const missing = [
      ...new Set(roster.filter((m) => !tool(m.runtime)?.path).map((m) => tool(m.runtime)?.name || m.runtime)),
    ]
    const notice = $("#team-notice")
    notice.classList.toggle("failed", missing.length > 0)
    notice.textContent = missing.length
      ? "未找到 " + missing.join("、") + "，请更换工具或检查连接。"
      : "请选择可信目录，成员按各工具的权限执行。"
  }
  function renderTeam() {
    renderRoster()
    const m = roster[selected]
    if (!m) {
      editor.innerHTML = empty("先添加岗位", "选择工具和数量，再逐个设置职责。")
      return
    }
    const canReport = isLean() && selected !== chiefIndex
    const peers = roster.filter(
      (peer, index) => peer !== m && peer.runtime === m.runtime && (isFlat() || index !== chiefIndex),
    )
    const reports = roster
      .map((_, i) => (ancestors(i).includes(selected) ? "" : option(i, display(i), m.parent)))
      .join("")
    editor.innerHTML = `<div class="row"><h3>岗位设置</h3><button type="button" id="team-remove" class="small">移除岗位</button></div>
      <div class="team-pair">
        <label>成员名<input data-field="name" maxlength="48" value="${esc(m.name)}" required></label>
        <label>岗位<input data-field="job" maxlength="40" value="${esc(m.job)}" required></label>
      </div>
      <label>职责<textarea rows="2" data-field="duty" maxlength="600" placeholder="此成员的任务范围与交付要求">${esc(m.duty)}</textarea></label>
      <div class="team-pair"><label>本机工具<select id="team-runtime">${toolOptions(m.runtime)}</select></label>
        ${canReport ? `<label>向谁汇报<select id="team-parent">${reports}</select></label>` : ""}
      </div>
      ${selectionHTML(m.runtime, m.model, m.effort, m.login)}
      ${peers.length ? `<button type="button" class="plain" id="team-apply" title="复制模型、推理强度${m.runtime === harness ? "和登录选择" : ""}，不改变岗位职责">${icon("copy", 14)}${isFlat() ? "应用到同工具的其他成员" : "应用到同工具的执行岗"}（${peers.length}）</button>` : ""}`
    if (peers.length)
      $("#team-apply").onclick = () => {
        if (m.runtime === "opencode" && m.effort && !m.model.trim())
          return toast("设置 OpenCode 推理强度时，请同时填写模型")
        for (const peer of peers) Object.assign(peer, { model: m.model.trim(), effort: m.effort, login: m.login })
        renderRoster()
        share.checked = false
        toast(`已将模型、强度${m.runtime === harness ? "和登录选择" : ""}应用到 ${peers.length} 个岗位`)
      }
    $("#team-runtime").onchange = (e) => {
      Object.assign(m, { runtime: e.target.value, model: "", effort: "", login: false })
      share.checked = false
      renderTeam()
    }
    if (canReport)
      $("#team-parent").onchange = (e) => {
        m.parent = Number(e.target.value)
        share.checked = false
        renderTeam()
      }
    $("#team-remove").onclick = () => {
      if (selected === chiefIndex && roster.length > 1) chooseChief(selected ? 0 : 1)
      const removed = roster.splice(selected, 1)[0]
      roster.forEach((seat) => {
        if (seat.parent === selected) seat.parent = removed.parent
        if (seat.parent > selected) seat.parent--
      })
      if (chiefIndex >= selected) chiefIndex--
      selected = Math.min(selected, roster.length - 1)
      share.checked = false
      renderTeam()
    }
  }
  editor.oninput = ({ target }) => {
    const field = target.dataset.field || target.name
    if (!field) return
    roster[selected][field] = field === "login" ? target.checked : target.value
    if (["name", "model", "effort"].includes(field)) renderRoster()
    if (field === "model" || field === "login") share.checked = false
  }
  $("#team-template").onchange = loadTemplate
  mode.onchange = () => {
    if (isFlat() && roster.length > 10) {
      mode.value = previousMode
      toast("自由讨论最多 10 人，请先移除一个岗位")
    }
    previousMode = mode.value
    renderTeam()
  }
  leader.onchange = () => {
    chooseChief(Number(leader.value))
    selected = chiefIndex
    share.checked = false
    renderTeam()
  }
  $("#team-seats").onclick = (e) => {
    const b = e.target.closest("[data-seat]")
    if (!b) return
    selected = Number(b.dataset.seat)
    renderTeam()
    if (matchMedia("(max-width: 700px)").matches) editor.scrollIntoView({ block: "nearest" })
  }
  $("#team-add").onclick = () => {
    selected = roster.length
    for (let i = 0; i < Number(amount.value); ++i) {
      let n = roster.length + 1
      while (roster.some((m) => m.name.trim() === "成员 " + n)) ++n
      const member = blank($("#team-tool").value, n)
      member.parent = chiefIndex
      if (!roster.length) chiefIndex = 0
      roster.push(member)
    }
    renderTeam()
    editor.querySelector("[data-field=name]").select()
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const name = $("#team-name").value.trim()
    const directory = $("#team-directory").value.trim()
    if (!name || !directory) return toast("请填写房间名称和项目目录")
    if (isLean() && roster.length < 2) return toast("精简协作需要一位主策和至少一位执行者")
    if (!roster.length) return toast("请先添加岗位")
    const members = roster.map((m, i) => ({
      ...m,
      name: m.name.trim(),
      job: m.job.trim(),
      duty: m.duty.trim(),
      model: m.model.trim(),
      parent: parent(i),
    }))
    const names = new Set()
    for (const [i, m] of members.entries()) {
      const error =
        !m.name || !m.job
          ? "成员名和岗位不能为空"
          : names.has(m.name)
            ? "成员名不能重复"
            : !tool(m.runtime)?.path
              ? "未找到本机工具，请更换工具或检查连接"
              : m.runtime === "opencode" && m.effort && !m.model
                ? "设置 OpenCode 推理强度时，请同时填写模型"
                : !isFlat() && ancestors(i).at(-1) !== chiefIndex
                  ? "请检查汇报关系"
                  : ""
      if (error) {
        selected = i
        renderTeam()
        editor.scrollIntoView({ block: "nearest" })
        return toast(error)
      }
      names.add(m.name)
    }
    await act("create", {
      name,
      directory,
      roster: members,
      lean: isLean(),
      leader: isFlat() ? -1 : chiefIndex,
      shareDiff: isLean() && share.checked,
    })
  }
  loadTemplate()
}

function sessionDialog() {
  const team = d.lean ? orderedTeam(active()) : active()
  const editable = !(d.lean && (d.stage || d.jobs.length))
  modal(
    "会话与模型",
    `<div id="sessions">
 <div class="session-guide"><p>每个岗位单独设置。保存后在下一次调用生效，原会话和历史保留。</p>
 ${editable ? btn("add", icon("plus", 16) + "新建会话", "", "muted") : "<small>本阶段结束后可增减岗位</small>"}</div>
 <form id="session-settings">
 <div class="session-title"><span>岗位 / 会话</span><span>模型</span><span>推理强度</span><span>会话操作</span></div>
 ${
   team
     .map((m) => {
       const rt = m.agent.runtime
       const running = d.jobs.some((j) => j.member === m.id)
       return `<section class="session-item" data-session="${m.id}">
 <div class="session-who">${av(rt)}<div><strong>${name(m.id)}${m.job && m.name !== m.job ? " · " + esc(m.job) : ""} ${m.id === rChief() ? icon("crown", 14) : ""}</strong>
 <small>${esc(tool(rt).name)} · ${running ? "工作中" : m.session ? "已绑定" : "新会话"}</small></div></div>
 <fieldset ${running ? "disabled" : ""}>${selectionHTML(rt, m.model, m.effort, m.login, true)}</fieldset>
 <div class="session-ops">
 ${btn("configure", icon("sliders", 16), m.id, "small", "编辑岗位与模型")}
 ${editable ? btn("duplicate", icon("copy", 16), m.id, "small", "复制岗位，新建独立会话") : ""}
 ${editable && !(d.lean && m.id === rChief()) ? btn("remove", icon("close", 16), m.id, "small", "移除此会话") : ""}</div>
 </section>`
     })
     .join("") || empty("暂时没有会话", "新建会话时可以指定岗位、职责、模型和推理强度。")
 }
 <footer><small id="session-count"></small>${btn("dismiss", "关闭", "", "muted")}<button type="submit" class="primary" disabled>保存修改</button></footer></form></div>`,
  )
  const panel = $("#session-settings")
  const rows = [...panel.querySelectorAll(".session-item")]
  const changes = () =>
    rows.flatMap((r, i) => {
      const m = team[i],
        model = r.querySelector("[name=model]").value.trim(),
        effort = r.querySelector("[name=effort]").value
      const changed = m.model !== model || m.effort !== effort
      r.classList.toggle("changed", changed)
      return changed ? [{ member: m.id, model, effort, previousModel: m.model, previousEffort: m.effort }] : []
    })
  const sync = () => {
    const n = changes().length
    panel.querySelector("button[type=submit]").disabled = !n
    $("#session-count").textContent = n
      ? "已调整 " + n + " 个会话"
      : "共 " + team.length + " 个会话 · 默认沿用工具配置"
  }
  panel.oninput = panel.onchange = sync
  $("#sessions").addEventListener("click", (e) => {
    if (e.target.closest("[data-do]:not([data-do=dismiss])") && changes().length) {
      e.stopPropagation()
      toast("请先保存当前模型修改，或关闭窗口放弃修改。")
    }
  })
  panel.onsubmit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const updates = changes()
    if (updates.length && (await act("models", { updates }))) toast("已更新 " + updates.length + " 个会话")
  }
  sync()
}

function newSession(m) {
  const t = m ? tool(m.agent.runtime) : data.tools.find((t) => t.path)
  if (!t?.path) return toast("请先检查本机工具")
  const previous = m?.name || ""
  let label = ""
  if (m) {
    for (let n = 2; !label; n++) {
      const next = previous.slice(0, 42) + " " + n
      if (!active().some((a) => a.name === next)) label = next
    }
  }
  modal(
    m ? "复制岗位并新建会话" : "新建会话",
    form(
      "add",
      `<div class="team-pair"><label>会话名<input name="name" value="${esc(label)}" maxlength="48" required placeholder="例如 前端一组"></label>
 <label>运行工具<select name="runtime">${runtimeOptions()}</select></label></div>
 <div id="model">${selectionHTML(t.runtime, m?.model, m?.effort, m?.login)}</div>
 ${positionEditor(m ? { ...m, id: null } : {})}
 <details class="session-source"><summary>工作目录与会话绑定</summary>
 ${input("工作目录", "directory", m?.agent.directory || d.directory)}
 ${input("原生会话 ID（可选）", "session", "", "留空创建独立会话", false)}
 <p>仅绑定可信目录下的空闲会话，绑定后会沿用原有上下文。</p></details>
 <p>默认创建独立会话，首次发送时才调用模型。${m ? "只复制配置，不复制历史消息。" : ""}</p>`,
      "加入房间",
    ),
  )
  $("[name=runtime]").value = t.runtime
}
