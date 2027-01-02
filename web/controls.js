function quickStart() {
  const available = data.tools.filter((t) => t.path)
  if (!available.length)
    return modal(
      "先连接一个工具",
      "<p>任选 Codex、OpenCode、DeepSeek Harness、Claude Code、Gemini CLI、Qwen Code、Copilot CLI、Cursor CLI 或 Goose，安装并登录对应 CLI 后刷新 Rooms；也可以在 data/agents/ 添加自定义 Agent 清单。也可以先搭建团队。</p>" +
        btn("tools", "工具与连接", "tools", "line") +
        btn("studio", "先设计团队", "", "primary"),
    )
  const picker = (k, label, rt) =>
    `<section><strong>${label}</strong><label>工具<select id="q-${k}" name="${k}">${available.map((t) => pick(t.runtime, t.name, rt)).join("")}</select></label><div id="q-${k}-model">${selectionHTML(rt)}</div></section>`
  modal(
    "快速开始",
    `<form id="q-form"><p>先用两个独立会话完成一次小任务。主策制定方案，执行者完成并自测，最后由你验收。</p>
 ${input("房间名称", "name", uiLanguage.translate("我的第一支团队"))}${input("可信项目目录", "directory", data.workspace)}
 <div class="rc-cols">${picker("lead", "01　主策", available[0].runtime)}${picker("work", "02　执行者", available.at(-1).runtime)}</div>
 <p>这一步只创建团队，不调用模型。启动前可在运行设置配置 Git 隔离、验证命令和预算。</p>
 <footer><button type="submit" class="primary">创建团队</button></footer></form>`,
  )
  for (const k of ["lead", "work"])
    $("#q-" + k).onchange = (e) => ($("#q-" + k + "-model").innerHTML = selectionHTML(e.target.value))
  $("#q-form").onsubmit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const form = e.currentTarget
    const spec = blankSpec(),
      logins = []
    for (const id of ["lead", "work"]) {
      const lead = id === "lead",
        name = uiLanguage.translate(lead ? "主策" : "执行者")
      const box = $("#q-" + id + "-model")
      spec.roles.push({
        id,
        name,
        parent: lead ? null : "lead",
        department: "",
        duty: uiLanguage.translate(lead ? "拆解目标，明确文件边界、步骤、风险与验收标准。" : "按方案实现，提交差异、实测证据和遗留问题。"),
      })
      spec.sessions.push({ id, name, role: id, profile: id })
      spec.profiles.push({
        id,
        runtime: $("#q-" + id).value,
        model: box.querySelector("[name=model]").value,
        effort: box.querySelector("[name=effort]").value,
      })
      if (box.querySelector("[name=login]")?.checked) logins.push(id)
    }
    spec.steps = autoSteps(spec)
    if (
      await act("createFlow", {
        name: form.elements.name.value,
        directory: form.elements.directory.value,
        spec,
        logins,
      })
    )
      showControls()
  }
}
function persistentLaunchNotice() {
  return uiLanguage.translate(
    "持续模式已开启：持续规划、返工与审查直到最终交付验收；可能产生大量模型调用与费用，自动决策非阻断歧义；中途人工确认点和最终验收仍需你确认；重启后不自动续跑；达到安全时长/调用上限或无进展时暂停。",
  )
}
function launchBanner() {
  const c = d.controls.settings
  const mcp = [...new Set(Object.values(c.seats || {}).flatMap((s) => s.mcp || []))]
  const gateway = uiLanguage.translate("MCP 自动按需网关")
  const direct = mcp.length
    ? esc(
        uiLanguage
          .translate("（直连：{0}）")
          .replace("{0}", mcp.join(uiLanguage.locale === "en" ? ", " : "、")),
      )
    : ""
  const reviewer = c.reviewer
    ? " · " + uiLanguage.translate("最终审查官（最多 {0} 轮）").replace("{0}", String(c.reviewRounds ?? 3))
    : ""
  const persistent = c.persistent ? persistentLaunchNotice() + "<br>" : ""
  return `<div class="rc-box">${persistent}${c.localOnly ? "精简工具 · " : ""}${gateway}${direct} · ${c.isolated ? "独立 Git 工作树" : "共享项目目录 · 并行写入可能冲突"}${reviewer}<br>${c.command ? "验收需通过 " + esc(c.command) : "未配置独立验证"} · ${c.calls ? c.calls + " 次上限" : "按流程预算"}${c.tokens ? " · " + c.tokens + " Token" : ""}</div>`
}
function verificationView(state) {
  const p = state?.preview,
    v = state?.check
  return (
    (p
      ? `<details ${p.conflicts.length ? "open" : ""}><summary>${p.conflicts.length ? "存在 " + p.conflicts.length + " 个冲突" : "合并预览 · " + p.files.length + " 个文件"}</summary>
 <pre>${esc((p.conflicts.length ? p.conflicts : p.files).join("\n"))}</pre>${p.conflicts.length ? "请在对应工作树解决冲突后重新检查，原项目尚未改动。" : ""}</details>`
      : "") +
    (v
      ? `<details ${v.ok ? "" : "open"}><summary>${v.ok ? "验证通过" : "验证失败"} · 退出码 ${v.code ?? "无"} · ${v.durationMs} ms</summary><small>${esc(v.command)} · ${esc(new Date(v.startedAt).toLocaleString(uiLanguage.locale))}</small><pre>${esc([v.reason, v.log].filter(Boolean).join("\n") || "没有输出")}</pre></details>`
      : "")
  )
}
function qualityBanner() {
  const { settings: c, state: s } = d.controls
  const final = d.flow.idx >= d.flow.spec.steps.length - 1
  if (!c.command && !c.isolated) return '<div class="rc-box">未配置独立检查，请自行核对交付和验证证据。</div>'
  const fresh = s?.version === d.flow.version && s?.run === d.run.id
  return `<div class="rc-box"><strong>${final ? "最终检查" : "阶段检查"}</strong>
 <p>${c.isolated ? "合并到独立集成目录，确认前不改原项目。" : ""}${c.command ? "将以本机账户运行可信命令 <code>" + esc(c.command) + "</code>。" : ""}</p>
 ${fresh ? verificationView(s) : ""}
 ${btn("checkProject", c.command ? "运行检查" : "生成合并预览", "", "line")}
 ${final && c.isolated && fresh && s.preview && !s.preview.conflicts.length && (!c.command || s.check?.ok) ? '<label class="choice">确认将预览改动应用到原项目，不提交<input id="st-apply" type="checkbox"></label>' : ""}</div>`
}
function recommendations() {
  const { settings, usage, state } = d.controls
  const tips = []
  if (!settings.isolated && settings.parallel > 1 && d.flow.spec.sessions.length > 2)
    tips.push("多人共享目录时建议开启 Git 隔离，或将并行数降至 1。")
  if (!settings.command && d.flow.spec.steps.some((x) => x.kind === "work"))
    tips.push("配置验收命令，让工作台独立检查执行结果。")
  if (state?.check && !state.check.ok) tips.push("最近检查未通过。可在验收页只退回相关会话，并附上失败日志。")
  if (usage?.missing) tips.push("有工具未上报用量。可改用调用次数限制控制成本。")
  return tips.length
    ? "<details><summary>本地建议 · " +
        tips.length +
        "</summary>" +
        tips.map((t) => "<p>" + t + "</p>").join("") +
        "</details>"
    : ""
}
function showControls() {
  const { settings: c, state: s, usage: u } = d.controls
  const locked = d.run ? "disabled" : ""
  const num = (k, title, x, max = 1e9, step = "1", min = 0, extra = "") =>
    `<label>${title}<input name="${k}" type="number" required min="${min}" max="${max}" step="${step}" value="${x ?? 0}" ${extra}></label>`
  const list = d.flow.seats
    .map(({ member: id }) => {
      const m = member(id),
        r = c.seats[id] || {},
        used = u?.rows.find((x) => x.member === id)
      if (!m) return ""
      const options = [...new Set([...(tool(m.agent.runtime)?.mcp || []), ...(r.mcp || [])])]
      const mcp = options.length
        ? `<p>${esc(uiLanguage.translate("可选直连 MCP · 无需勾选：rooms 按需网关已默认可用，智能体会自行发现并调用；只有希望某个 MCP 直接注入工具列表时才勾选（会随会话一起加载）"))}</p><div class="rc-cols">${options
            .map(
              (n) =>
                `<label class="choice"><input type="checkbox" name="mcp" value="${esc(n)}" ${(r.mcp || []).includes(n) ? "checked" : ""} ${locked}>${esc(n)}</label>`,
            )
            .join("")}</div>`
        : `<p>${esc(uiLanguage.translate("可选直连 MCP · 此工具没有发现可配置的 MCP；rooms 按需网关仍可用"))}</p>`
      return `<details data-seat="${esc(id)}"><summary>${name(id)} · ${esc(m.model || tool(m.agent.runtime).name)} · ${used?.calls || 0} 次</summary>
 <div class="rc-cols"><label>工具权限<select name="access" ${locked}>${pick("native", "工具原有权限", r.access)}${tool(m.agent.runtime).restricted ? pick("read-only", "只读", r.access) + pick("workspace-write", "工作区可写", r.access) : ""}</select></label>
 ${num("calls", "本轮调用上限", r.calls, 10000)}
 ${num("input", "每百万输入单价", r.input, 1e7, "any")}${num("output", "每百万输出单价", r.output, 1e7, "any")}</div>${mcp}</details>`
    })
    .join("")
  const iso = s?.isolation && !s.cleaned
  modal(
    "运行设置",
    `<form id="rc-form">${recommendations()}
 ${u ? `<div class="rc-box">${d.run ? "本轮" : "上轮"} · ${u.calls} 次调用　${u.tokens.toLocaleString()} 已知 Token（缓存输入 ${u.cached.toLocaleString()}，未命中输入 ${(u.tokens - u.cached - u.output).toLocaleString()}，输出 ${u.output.toLocaleString()}）<br>${u.unpriced || u.missing ? "费用未完整统计" : "估算费用 " + u.cost.toFixed(4)}${u.missing ? " · " + u.missing + " 次用量未知" : ""}</div>` : ""}
 ${d.run?.state === "paused" ? "<p>流程已暂停。检查工作目录和预算后点击恢复，只会调度尚未完成的交付。</p>" : ""}
 ${
   iso
     ? `<div class="rc-box"><details><summary>工作树与恢复点</summary><pre>${Object.entries(s.isolation.dirs)
         .map(([id, path]) => name(id) + "　" + esc(path))
         .join(
           "\n",
         )}\n${esc(uiLanguage.translate("集成"))}　${esc(s.isolation.integration)}\n${esc(s.applied || uiLanguage.translate("尚未应用"))}</pre></details>${!d.run ? (s.applied && !s.restored ? btn("restoreTrees", "撤回应用", "", "line") : "") + btn("cleanTrees", "清理工作树", "", "line") + btn("keepTrees", "保留并归档", "", "muted") : ""}</div>`
     : ""
 }
 ${!d.run && s?.check ? verificationView(s) : ""}
 <h3>项目目录</h3>
 <label>工作目录<input name="directory" value="${esc(d.directory)}" maxlength="2048" required ${locked}></label>
 <p>更改后此房间的会话使用新目录；当前绑定的原生会话会解除，旧会话仍保留在原工具中。运行期间不可更改。</p>
 <h3>文件与验收</h3>
 <label class="choice">为各会话建立独立 Git 工作树<input type="checkbox" name="isolated" ${c.isolated ? "checked" : ""} ${locked}></label>
 <p>需要干净的 Git 仓库根目录。下游自动同步依赖步骤已交付的代码，冲突时暂停。工作树不能限制系统访问。</p>
 <label>验收命令（选填）<input name="command" placeholder="例如 node --test" maxlength="1024" value="${esc(c.command)}" ${locked}></label>
 <p>只填写你信任的命令。验收时由你点击运行，使用本机账户，失败将阻止最终验收。</p>
 <h3>调度与预算</h3>
 <label class="choice">精简工具 · 本地代码任务<input type="checkbox" name="localOnly" ${c.localOnly ? "checked" : ""} ${locked}></label>
 <p>减少内置工具说明，保留项目指令和本地读写。未开启 Git 隔离或受限权限时，同一岗位会自动续接上一次对话，不再每轮新建。此选项不限制联网。</p>
 <p>${esc(uiLanguage.translate("外部 MCP 默认通过 rooms 按需网关提供：会话启动时只加载这一个轻量网关，智能体需要 GitHub、浏览器、Blender、COMSOL、Godot 等能力时会自己调用 mcp_list → mcp_tools → mcp_call，目标服务才启动，不会一次性加载全部，也不需要你手动勾选。下方复选框是可选的直连注入，不勾选即可。"))}</p><div class="rc-cols">
 ${num("parallel", "并行会话", c.parallel, 8, 1, 1)}${num("retries", "执行失败自动重试", c.retries, 3)}
 ${num("calls", "本轮调用上限", c.calls, 10000)}${num("tokens", "本轮 Token 预算", c.tokens)}
 ${num("cost", "本轮估算费用上限", c.cost, 1e9, "any")}${num("timeout", "单轮超时（分钟）", c.timeout ?? 120, 720, "1", 1)}
 ${num("wakeBudget", "自动唤醒预算（0 为自动）", c.wakeBudget ?? 0, 1000, "1", 0)}</div>
 <p>预算填 0 表示不另设限制。按已回报用量拦截后续调用，在途调用可能超出预算。单价请使用同一币种，不折算缓存优惠。自动重试可能重复写文件。单轮超时默认 120 分钟，可设 1 至 720 分钟，已开始的调用不受后续修改影响。</p>
 <p>自动唤醒预算控制每轮自动唤醒与步骤调用次数：填 0 时按步骤与审查轮数自动估算，最低 100 次；也可填 30 至 1000 自定义每轮上限。用完后流程会暂停，恢复时按该预算追加。设置过高可能持续产生更多模型调用与费用。</p>
  <h3>最终审查官</h3>
  <label class="choice"><input type="checkbox" name="reviewer" ${c.reviewer ? "checked" : ""} ${locked}>启用最终审查官</label>
  <p>开启后工作流（自动或自定义）会在交付验收前增加「最终审查」：独立审查官对照你的原始需求与验收标准检查最终产物，不符合就自动打回主策重新规划并返工，循环直到通过或达到轮数上限。关闭后工作流不包含此步骤。仅在下一轮开始前切换。</p>
  ${num("reviewRounds", "最多审查轮数（打回次数）", c.reviewRounds ?? 3, 12, "1", 1, locked)}
 <h3>持续模式</h3>
 <label class="choice"><input type="checkbox" name="persistent" ${c.persistent ? "checked" : ""} ${locked}>持续模式（谨慎开启）</label>
 <p>持续模式仅对下一轮启动的流程生效：解除常规自动唤醒预算与最终审查轮数上限，允许主策对非阻断性歧义自行决策并持续返工，直到最终交付验收或触发安全停止。它会持续产生模型调用与费用；流程中的人工确认点和最终验收仍需你确认；应用重启后不会自动续跑。显式 Token/费用/调用上限与工具权限仍然生效。</p>
 ${num("persistentHours", "最长持续运行（小时）", c.persistentHours ?? 24, 48, "1", 1, locked)}
 <p>持续运行时长默认 24 小时（可设 1 至 48）。持续模式另有初始 1000 次安全调用上限（手动追加后相应增加）、同一文件指纹下累计 3 次失败无进展熔断和全轮 20 次自动恢复上限；触发后暂停等待你决定，不会静默续跑。</p>
 <h3>会话权限与计价</h3><p>Codex 可选原生沙箱权限。OpenCode、Harness 可在 Windows 便携版限制文件写入，可写模式需 Git 隔离。受限会话使用独立配置目录和环境认证，不加载桌面登录。仍可读取文件及联网。</p>${list}
 <footer>${btn("dismiss", "关闭", "", "muted")}<button class="primary" type="submit">保存设置</button></footer></form>`,
  )
  const revision = d.flow.revision
  $("#rc-form").onsubmit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const fields = (box) =>
      Object.fromEntries(
        [...box.querySelectorAll("[name]")].map((x) => [x.name, x.type === "checkbox" ? x.checked : x.value]),
      )
    const form = e.currentTarget
    const settings = fields(form)
    settings.calls = form.querySelector("[name=calls]").value
    settings.seats = Object.fromEntries(
      [...form.querySelectorAll("[data-seat]")].map((box) => {
        const seat = fields(box)
        delete seat.mcp
        seat.mcp = [...box.querySelectorAll("input[name=mcp]:checked")].map((x) => x.value)
        return [box.dataset.seat, seat]
      }),
    )
    if (await act("saveControls", { settings, revision })) toast("运行设置已保存")
  }
}
async function checkProject() {
  const token = beginOp()
  if (!token) return
  const r = room,
    run = d.run.id,
    version = d.flow.version
  const started = Date.now()
  modal(
    "检查交付",
    `<p id="check-progress" role="status">${esc(uiLanguage.translate("正在检查文件与验证结果，请保留窗口。"))} <span class="gen-elapsed">0:00</span></p>
    <div class="clarify-bar busy" aria-hidden="true"><i></i></div>
    <footer><button type="button" id="check-stop" class="plain">${esc(uiLanguage.translate("停止验证"))}</button></footer>`,
  )
  const progress = $("#check-progress")
  const stop = $("#check-stop")
  const paint = () => {
    if (!progress) return
    progress.innerHTML =
      esc(uiLanguage.translate("正在检查文件与验证结果，请保留窗口。")) +
      ' <span class="gen-elapsed">' +
      esc(clarifyElapsed(started)) +
      "</span>"
  }
  let timer = setInterval(paint, 1000)
  paint()
  if (stop)
    stop.onclick = async () => {
      stop.disabled = true
      stop.textContent = uiLanguage.translate("正在停止…")
      try {
        await api("stopCheck")
      } catch (err) {
        stop.disabled = false
        stop.textContent = uiLanguage.translate("停止验证")
        toast(err.message)
      }
    }
  try {
    const next = await api("checkProject", { run, version })
    if (room === r && activeOp === token) {
      render(next)
      await runFlowAction("gate")
    }
  } catch (e) {
    if (room === r && activeOp === token) {
      await runFlowAction("gate")
      toast(e.message)
    }
  } finally {
    if (timer) clearInterval(timer)
    timer = 0
    endOp(token)
  }
}
async function treeAction(op) {
  const run = d.controls.state.run
  const confirmText = {
    restoreTrees: "仅在应用后文件没有再变化时撤回本轮改动。",
    cleanTrees: "清理已应用或干净的工作树。清理后将无法从工作台撤回，未保存的改动会保留。",
    keepTrees: "保留目录与分支，不再由工作台管理。请记录路径，后续需手动清理。",
  }[op]
  modal(
    "确认操作",
    `<p>${confirmText}</p><pre>${esc(d.controls.state.isolation.root)}</pre><footer>${btn("controls", "返回", "", "muted")}<button type="button" id="rc-confirm" class="primary">确认</button></footer>`,
  )
  $("#rc-confirm").onclick = () => act(op, { run })
}
