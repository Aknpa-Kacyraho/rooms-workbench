import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import type { Blueprint } from "../src/blueprint.ts"
import { TurnTimeoutError, type CliInput } from "../src/cli.ts"
import { buildGeneratedFlow } from "../src/workflow-ai.ts"
import { FINAL_QA_INSTRUCTION, INTEGRATE_INSTRUCTION, LEGACY_INTEGRATE_INSTRUCTIONS, REVIEWER_INSTRUCTION, ensureStaffingSteps, extractStart, extractWorkspace, refreshAutoInstructions } from "../src/flow.ts"
import { wakeTopUp } from "../src/controls.ts"
import { isTransientPersistentError, persistentWorldStamp } from "../src/persistent.ts"
import { Workbench } from "../src/workbench.ts"
import { saveApiProviders } from "../src/api.ts"
import { tmpdir } from "./temp.ts"

function team(count: number): Blueprint {
  return {
    roles: [
      { id: "lead", name: "策划", department: "产品", duty: "规划目标", parent: null },
      { id: "dev", name: "研发", department: "工程", duty: "实现功能", parent: "lead" },
    ],
    profiles: [
      { id: "ds", runtime: "deepseek-harness", model: "deepseek-v4-pro", effort: "max" },
      { id: "cx", runtime: "codex", model: "gpt-5.4", effort: "high" },
      { id: "oc", runtime: "opencode", model: "deepseek/deepseek-flash", effort: "low" },
    ],
    sessions: [
      ...Array.from({ length: count }, (_, i) => ({ id: "dev" + i, name: "开发" + i, role: "dev", profile: "cx" })),
      { id: "owner", name: "规划人", role: "lead", profile: "ds" },
    ],
    steps: [
      { id: "plan", name: "规划", roles: ["lead"], instruction: "说明边界", input: "goal", kind: "plan" },
      { id: "work", name: "实现", roles: ["dev"], instruction: "实现并自测", input: "previous", kind: "work" },
      { id: "gate", name: "评审", roles: [], instruction: "确认可继续", input: "previous", kind: "gate" },
      { id: "sum", name: "总结", roles: ["lead"], instruction: "归纳验证证据", input: "all", kind: "summary" },
    ],
  }
}

type Call = {
  session: string
  input: CliInput
  context: { 分工纠正?: string; 会话: string; 环节: string; 岗位: string; 人工意见?: string; 材料: { 摘要: string }[] }
}

async function setup(
  t: TestContext,
  spec: Blueprint,
  respond: (c: Call) => Promise<string>,
  options: { persistentDelayMs?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "flow-"))
  const project = join(dir, "work")
  const calls: Call[] = []
  const open = () =>
    Workbench.open(
      dir,
      project,
      async (input) => {
        const session = input.session ?? "native-" + calls.length
        let context: Call["context"] = {} as Call["context"]
        try {
          context = JSON.parse(input.prompt.split("\n").at(-1)!)
        } catch {}
        const call = { input, session, context }
        calls.push(call)
        return { session, text: await respond(call) }
      },
      undefined,
      options,
    )
  let app = await open()
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const created = await app.action({ op: "createFlow", name: "自定义", directory: project, spec, logins: ["owner"] })
  if (!("detail" in created)) throw Error("没有返回房间")
  const room = created.detail.room.id
  const act = (op: string, payload = {}) => app.action({ op, room, ...payload })
  const flow = () => app.snapshot(room).detail.flow!
  const run = () => app.service.getActiveRun(room)
  const review = () => ({ run: run()!.id, version: flow().version })
  const idle = async () => {
    for (let i = 0; i < 200 && app.jobs.size; i++) await Promise.all([...app.jobs.values()].map((j) => j.done))
    assert.equal(app.jobs.size, 0)
  }
  const start = (goal = "交付测试项目") => act("startFlow", { revision: flow().revision, goal })
  const reopen = async () => {
    await app.close()
    app = await open()
  }
  return { calls, act, flow, run, review, idle, start, reopen, get app() { return app }, dir, project }
}

test("自定义规划与五个执行会话分批并行，退回只重做指定环节，过期审核不能重复提交", async (t) => {
  let active = 0,
    peak = 0
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = await setup(t, team(5), async ({ context }) => {
    if (context.环节 !== "实现") return context.环节 + "已完成"
    peak = Math.max(peak, ++active)
    if (active === 4) release()
    await Promise.race([ready, delay(2000, undefined, { ref: false })])
    active--
    return context.会话 + (context.人工意见 ? "修订版" : "初版") + "\nFILES []"
  })
  await f.start()
  await f.idle()
  assert.equal(peak, 4)
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.flow().idx, 2)
  assert.equal(f.calls.length, 6)
  const leader = f.calls[0].input
  assert.deepEqual(
    [leader.runtime, leader.model, leader.effort, leader.login],
    ["deepseek-harness", "deepseek-v4-pro", "max", true],
  )
  const sessions = new Map(f.calls.slice(1).map(({ context, session }) => [context.会话, session]))
  assert.equal(sessions.size, 5)
  assert.equal(new Set(sessions.values()).size, 5)
  for (const { context } of f.calls.slice(1))
    assert.deepEqual(
      context.材料.map((m) => m.摘要),
      ["规划已完成"],
    )
  const gate = f.review()
  await assert.rejects(f.start())
  await assert.rejects(f.act("saveFlow", { revision: f.flow().revision, spec: team(1) }))
  await assert.rejects(f.act("send", { target: "all", text: "不要唤醒" }))
  await f.act("send", { target: "note", text: "仅记录" })
  assert.deepEqual(f.review(), gate)
  await assert.rejects(f.act("confirmFlow", { ...gate, back: 1 }))
  await f.act("confirmFlow", { ...gate, back: 1, note: "补充证据" })
  await f.idle()
  await assert.rejects(f.act("confirmFlow", gate))
  assert.equal(f.calls.length, 11)
  for (const { input, context } of f.calls.slice(6)) {
    assert.equal(context.人工意见, "补充证据")
    assert.equal(input.session, undefined)
  }
  const updated = f.review()
  await f.reopen()
  assert.deepEqual(f.review(), updated)
  await f.act("confirmFlow", updated)
  await f.idle()
  const summary = f.calls.at(-1)!
  assert.equal(summary.context.环节, "总结")
  assert.equal(summary.input.briefOnly, true)
  assert.equal(summary.input.session, undefined)
  const inputs = summary.context.材料.map((m) => m.摘要)
  assert.equal(inputs.length, 6)
  assert.equal(inputs.filter((s) => s.endsWith("修订版")).length, 5)
  assert.equal(f.run()?.state, "waiting_decision")
  await f.act("confirmFlow", f.review())
  assert.equal(f.run(), undefined)
})

test("执行失败暂停并只重试缺失交付；后续 BLOCKED 记录为交付并继续", async (t) => {
  const spec = team(2)
  spec.steps = [spec.steps[1]]
  let attempts = 0
  const f = await setup(t, spec, async ({ context }) => {
    if (context.会话 === "开发0") return "已自测"
    if (++attempts === 1) throw Error("模拟断线")
    return "BLOCKED 缺少依赖"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.deepEqual(
    f.flow().results.map((r) => r.body),
    ["已自测"],
  )
  await f.act("resume")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.deepEqual(
    f.flow().results.map((r) => r.body),
    ["已自测", "BLOCKED 缺少依赖"],
  )
  assert.equal(f.calls.filter((c) => c.context.会话 === "开发0").length, 1)
  assert.equal(attempts, 2)
})

test("流程交付每次新建原生会话，不因同工具改岗或续轮复用旧会话", async (t) => {
  const spec = team(1)
  spec.sessions.pop()
  spec.steps = [spec.steps[1]]
  const f = await setup(t, spec, async () => "已交付")
  const finish = async () => {
    await f.start()
    await f.idle()
    await f.act("confirmFlow", f.review())
  }
  await finish()
  const revision = f.flow().revision
  spec.sessions[0].role = "lead"
  spec.steps[0].roles = ["lead"]
  spec.profiles[1].effort = "low"
  await f.act("saveFlow", { revision, spec })
  await assert.rejects(f.act("saveFlow", { revision, spec }))
  await f.reopen()
  await finish()
  spec.sessions[0].profile = "oc"
  await f.act("saveFlow", { revision: f.flow().revision, spec })
  await finish()
  assert.deepEqual(
    f.calls.map(({ input, context }) => [input.runtime, input.session, context.岗位, input.effort]),
    [
      ["codex", undefined, "研发", "high"],
      ["codex", undefined, "策划", "low"],
      ["opencode", undefined, "策划", "low"],
    ],
  )
})

test("执行中关闭后不自动重放，显式恢复跳过已完成的规划", async (t) => {
  let started!: () => void
  const entered = new Promise<void>((resolve) => {
    started = resolve
  })
  let interrupted = false
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (context.环节 === "实现" && !interrupted) {
      started()
      await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve(), { once: true }))
      interrupted = true
      return "不应回写"
    }
    return "正常交付"
  })
  await f.start()
  await Promise.race([entered, delay(5000, undefined, { ref: false }).then(() => assert.fail("未进入执行环节"))])
  await f.reopen()
  await f.idle()
  assert.ok(interrupted)
  assert.equal(f.run()?.state, "paused")
  assert.deepEqual(
    f.flow().results.map((r) => r.idx),
    [0],
  )
  assert.equal(f.calls.length, 2)
  await f.act("resume")
  await f.idle()
  assert.deepEqual(
    f.calls.map((c) => c.context.环节),
    ["规划", "实现", "实现"],
  )
  assert.equal(f.run()?.state, "waiting_decision")
})

test("主策规划里的 STAFF 自动创建岗位和会话，并为缺失的新会话补上 TASK", async (t) => {
  const f = await setup(t, team(2), async ({ context }) =>
    context.环节 === "规划"
      ? [
          "共享接口约定",
          'TASK {"to":"开发0","text":"负责模块甲"}',
          'TASK {"to":"开发1","text":"负责模块乙"}',
          'STAFF {"name":"检查员","duty":"独立验证","reason":"缺少回归岗位"}',
        ].join("\n")
      : "已验证",
  )
  await f.start()
  await f.idle()
  assert.equal(f.calls.length, 4)
  assert.equal(f.flow().proposals.length, 0)
  const spec = f.flow().spec
  assert.ok(spec.roles.some((r) => r.name === "检查员" && r.parent === "lead"))
  const seat = spec.sessions.find((s) => s.name === "检查员")!
  assert.ok(seat && spec.profiles.some((p) => p.id === seat.profile && p.runtime === "deepseek-harness"))
  const checker = f.calls.find((c) => c.context.会话 === "检查员")!
  assert.match(checker.context.材料[0].摘要, /共享接口约定/)
  assert.match(checker.context.材料[0].摘要, /独立验证/)
  assert.ok(!checker.context.材料[0].摘要.includes("负责模块甲"))
  const dev0 = f.calls.find((c) => c.context.会话 === "开发0")!
  assert.equal(dev0.context.材料[0].摘要, "共享接口约定\n负责模块甲")
  await f.reopen()
  assert.ok(f.flow().spec.roles.some((r) => r.name === "检查员"))
  assert.equal(f.flow().proposals.length, 0)
})

test("空闲时主策可通过对话一次新增多个岗位，并可更改项目目录", async (t) => {
  const next = realpathSync(mkdtempSync(join(tmpdir(), "flow-moved-")))
  t.after(() => rm(next, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (context.环节) return "已交付"
    if (input.prompt.includes("更换工作目录")) return '已切换项目目录\nWORKSPACE {"directory":' + JSON.stringify(next) + "}"
    if (input.prompt.includes("优化工作流程"))
      return (
        "已优化\nWORKFLOW " +
        JSON.stringify({
          steps: [
            { name: "新规划", kind: "plan", roles: ["策划"], instruction: "拆解目标" },
            { name: "新执行", kind: "work", roles: ["研发", "Worker 1"], instruction: "完成实现", input: "previous" },
            { name: "新验收", kind: "gate", roles: [], instruction: "人工确认" },
          ],
        })
      )
    return '已安排好\nSTAFF {"name":"Worker","duty":"独立开发与自测","reason":"用户要求 4 个执行者","count":4}'
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "我要 4 个执行者" })
  await f.idle()
  assert.match(f.calls[0].input.prompt, /必须输出 START 启动流程/)
  const spec = f.flow().spec
  assert.deepEqual(
    spec.sessions
      .filter((s) => s.name.startsWith("Worker "))
      .map((s) => s.name)
      .sort(),
    ["Worker 1", "Worker 2", "Worker 3", "Worker 4"],
  )
  assert.equal(spec.profiles.filter((p) => p.runtime === "deepseek-harness").length >= 5, true)
  const afterStaff = (await f.act("state")) as any
  assert.ok(afterStaff.detail.messages.some((m: any) => m.text.includes("已自动新增岗位并绑定会话")))
  const before = f.calls.length
  await f.act("send", { target: owner, text: "请更换工作目录" })
  await f.idle()
  assert.ok(f.calls.length > before)
  const snap = (await f.act("state")) as any
  assert.equal(snap.detail.directory, next)
  assert.ok(snap.detail.members.every((m: any) => m.agent.directory === next))
  await f.act("send", { target: owner, text: "请优化工作流程" })
  await f.idle()
  const updated = f.flow().spec
  assert.deepEqual(
    updated.steps.map((s) => [s.name, s.kind]),
    [
      ["新规划", "plan"],
      ["新执行", "work"],
      ["新验收", "gate"],
    ],
  )
  const workerRole = updated.roles.find((r) => r.name === "Worker 1")!
  assert.ok(updated.steps[1].roles.includes(workerRole.id))
  const final = (await f.act("state")) as any
  assert.ok(final.detail.messages.some((m: any) => m.text.includes("已更新工作流程")))
  await f.act("renameMember", { member: owner, name: "总策划" })
  assert.ok(f.flow().spec.sessions.some((s) => s.id === "owner" && s.name === "总策划"))
  const renamed = (await f.act("state")) as any
  assert.ok(renamed.detail.members.some((m: any) => m.id === owner && m.name === "总策划"))
})

test("主策对话 START 指令包含未转义 Windows 路径时仍能解析并启动流程", async (t) => {
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("开始任务"))
      return '好的\nSTART {"goal":"以附件 D:\\Works\\Rcodex\\Rooms\\dist\\Rooms\\data\\uploads\\x-HANDOFF.md 为最新交接依据"}'
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实施"}'
    return context.环节 + "完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "开始任务" })
  await f.idle()
  assert.equal(f.run()?.objective, "以附件 D:\\Works\\Rcodex\\Rooms\\dist\\Rooms\\data\\uploads\\x-HANDOFF.md 为最新交接依据")
  const snap = (await f.act("state")) as any
  assert.ok(!snap.detail.messages.some((m: any) => m.text.includes('START {"goal"')))
})

test("START 与 WORKSPACE 指令容错解析未转义 Windows 路径和多行 goal", () => {
  const start = extractStart(
    '前言\nSTART {"goal":"读取 D:\\Works\\Rcodex\\Rooms\\dist\\Rooms\\data\\uploads\\x-HANDOFF.md 并继续"}',
  )
  assert.equal(start.error, undefined)
  assert.equal(start.goal, "读取 D:\\Works\\Rcodex\\Rooms\\dist\\Rooms\\data\\uploads\\x-HANDOFF.md 并继续")
  assert.equal(start.text, "前言")
  const multiline = extractStart('START {"goal":"第一行\n第二行 D:\\Works\\proj"}')
  assert.equal(multiline.goal, "第一行\n第二行 D:\\Works\\proj")
  const workspace = extractWorkspace('说明\nWORKSPACE {"directory":"D:\\Works\\Rcodex\\Rooms\\game"}')
  assert.equal(workspace.directory, "D:\\Works\\Rcodex\\Rooms\\game")
  assert.equal(workspace.text, "说明")
  const invalid = extractStart('看这里\nSTART {"goal":}')
  assert.match(invalid.error || "", /START 指令格式无效/)
  assert.equal(invalid.text, "看这里")
})

test("主策对话中的无效 START 指令会明确提示启动失败而不是静默忽略", async (t) => {
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("尝试启动")) return '好的\nSTART {"goal":}'
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实施"}'
    return context.环节 + "完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "尝试启动" })
  await f.idle()
  assert.equal(f.run(), undefined)
  const snap = (await f.act("state")) as any
  assert.ok(snap.detail.messages.some((m: any) => m.text.includes("START 指令格式无效")))
  assert.ok(!snap.detail.messages.some((m: any) => m.text.includes('START {"goal"')))
})

test("只有主策的自动流程在增岗后补齐执行步骤，对话 START 启动流程并派工给下属", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  const f = await setup(t, spec, async ({ input, context }) => {
    if (input.prompt.includes("开始干活"))
      return (
        "好的\n" +
        'STAFF {"name":"新同事","duty":"协助开发","reason":"需要人手"}\n' +
        'START {"goal":"请分工完成实现"}'
      )
    if (context.环节 === "制定方案")
      return (
        "共享约定\n" +
        'TASK {"to":"开发0","text":"负责主体实现"}\n' +
        'TASK {"to":"新同事","text":"负责辅助实现"}'
      )
    return "已完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "开始干活" })
  await f.idle()
  const state = f.flow()
  assert.deepEqual(
    state.spec.steps.map((s) => [s.name, s.kind]),
    [
      ["制定方案", "plan"],
      ["分工执行", "work"],
      ["集成构建", "work"],
      ["最终复验", "work"],
      ["交付验收", "gate"],
    ],
  )
  const worker = state.spec.roles.find((r) => r.name === "新同事")!
  assert.ok(state.spec.steps[1].roles.includes(worker.id))
  assert.equal(f.run()?.state, "waiting_decision")
  const workCalls = f.calls.filter((c) => c.context.环节 === "分工执行")
  assert.deepEqual(workCalls.map((c) => c.context.会话).sort(), ["开发0", "新同事"])
  assert.equal(workCalls.find((c) => c.context.会话 === "新同事")!.context.材料[0].摘要, "共享约定\n负责辅助实现")
  const integrate = f.calls.find((c) => c.context.环节 === "集成构建")!
  const finalQa = f.calls.find((c) => c.context.环节 === "最终复验")!
  assert.equal(integrate.context.会话, "规划人")
  assert.match(integrate.context.指令, /最终可运行入口/)
  assert.match(finalQa.context.指令, /与上一轮验收对象不同时必须完整重跑/)
  assert.ok(f.calls.indexOf(integrate) > Math.max(...workCalls.map((c) => f.calls.indexOf(c))))
  assert.ok(f.calls.indexOf(finalQa) > f.calls.indexOf(integrate))
})

test("集成构建由 AI 判断并申报可直接验收的交付文件，文档任务可打包归档", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  const f = await setup(t, spec, async ({ input, context }) => {
    if (context.环节 === "制定方案") return '共享约定\nTASK {"to":"开发0","text":"整理文档并交付"}'
    if (context.环节 === "分工执行") return "文档已整理"
    if (context.环节 === "集成构建") {
      mkdirSync(join(input.cwd, "builds"), { recursive: true })
      writeFileSync(join(input.cwd, "builds", "交付-文档整理.zip"), Buffer.alloc(1024, 1))
      return '已把整理后的文档打包为交付归档\nDELIVERABLES ["builds/交付-文档整理.zip"]\nRELEASE_NOTES {"updated":["新增文档打包交付"],"fixed":["修复交付清单漏列桌面端"],"changed":["整理项目文档"]}\nFILES ["builds/交付-文档整理.zip"]'
    }
    return context.环节 + "完成"
  })
  await f.start("整理项目文档并交付")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  const integrate = f.calls.find((c) => c.context.环节 === "集成构建")!
  assert.match(integrate.context.指令, /DELIVERABLES/)
  assert.match(integrate.context.指令, /RELEASE_NOTES/)
  assert.match(integrate.context.指令, /文档整理/)
  const listed = (await f.act("listDeliverables")) as any
  assert.equal(listed.source, "ai")
  assert.deepEqual(listed.items.map((x: any) => [x.path, x.kind]), [["builds/交付-文档整理.zip", "zip"]])
  assert.equal(listed.items[0].size, 1024)
  assert.deepEqual(listed.notes, {
    updated: ["新增文档打包交付"],
    fixed: ["修复交付清单漏列桌面端"],
    changed: ["整理项目文档"],
  })
  const result = f.flow().results.find((r: any) => r.idx === 2)!
  assert.ok(!String(result.body).includes("DELIVERABLES"))
  assert.ok(!String(result.body).includes("RELEASE_NOTES"))
  assert.match(String(result.body), /打包为交付归档/)
})

test("自动流程规划中增岗会重建工作流，新岗位并入执行并保留集成构建与最终复验", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "制定方案")
      return (
        'STAFF {"name":"测试员","duty":"独立测试与质量审计","reason":"需要独立复验"}\n' +
        'TASK {"to":"开发0","text":"负责实现"}'
      )
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.deepEqual(
    f.flow().spec.steps.map((s) => [s.name, s.kind]),
    [
      ["制定方案", "plan"],
      ["分工执行", "work"],
      ["集成构建", "work"],
      ["最终复验", "work"],
      ["交付验收", "gate"],
    ],
  )
  const specAfter = f.flow().spec
  const qaSeat = specAfter.sessions.find((s) => s.name === "测试员")!
  assert.ok(!specAfter.steps[1].roles.includes(qaSeat.role))
  assert.ok(specAfter.steps[3].roles.includes(qaSeat.role))
  assert.deepEqual(f.calls.filter((c) => c.context.环节 === "分工执行").map((c) => c.context.会话), ["开发0"])
  const integrateCall = f.calls.find((c) => c.context.环节 === "集成构建")!
  assert.equal(integrateCall.context.会话, "规划人")
  assert.match(integrateCall.context.指令, /git add \+ commit/)
  const qaCall = f.calls.find((c) => c.context.环节 === "最终复验")!
  assert.equal(qaCall.context.会话, "测试员")
  assert.match(qaCall.context.指令, /报告控制在 800 字内/)
  assert.deepEqual(qaCall.context.材料.map((m) => m.环节), ["制定方案", "集成构建"])
})
test("最终审查官可开关，不通过自动打回主策循环直到通过", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  let rounds = 0
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "制定方案")
      return '共享约定\nTASK {"to":"开发0","text":"实现玩法"}\nTASK {"to":"审查官","text":"复核"}'
    if (context.环节 === "最终审查") {
      if (++rounds === 1)
        return '审查结论：未满足用户要求\nVERDICT {"pass":false,"summary":"缺少核心玩法","issues":["只有一个静态页面"],"instructions":"补上核心玩法并验证"}'
      return '审查结论：通过\nVERDICT {"pass":true,"summary":"符合用户要求","issues":[],"instructions":""}'
    }
    return context.环节 + "完成"
  })
  const before = f.flow()
  assert.ok(!before.spec.steps.some((s) => s.id === "auto-review"))
  await f.act("saveControls", { settings: { reviewer: true, reviewRounds: 2 }, revision: before.revision })
  const enabled = f.flow()
  assert.deepEqual(
    enabled.spec.steps.map((s) => s.name),
    ["制定方案", "分工执行", "集成构建", "最终复验", "最终审查", "交付验收"],
  )
  assert.ok(enabled.spec.roles.some((r) => r.name === "审查官"))
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(rounds, 2)
  const planCalls = f.calls.filter((c) => c.context.环节 === "制定方案")
  assert.equal(planCalls.length, 2)
  assert.match(planCalls[1].context.人工意见 ?? "", /补上核心玩法并验证/)
  const reviewCalls = f.calls.filter((c) => c.context.环节 === "最终审查")
  assert.equal(reviewCalls.length, 2)
  assert.equal(reviewCalls[0].context.会话, "审查官")
  assert.equal(f.calls.some((c) => c.context.环节 === "交付验收"), false)
  await f.act("confirmFlow", f.review())
  await f.idle()
  assert.equal(f.run(), undefined)
  const revision = f.flow().revision
  await f.act("saveControls", { settings: { reviewer: false, reviewRounds: 2 }, revision })
  const disabled = f.flow()
  assert.ok(!disabled.spec.steps.some((s) => s.id === "auto-review"))
  assert.deepEqual(
    disabled.spec.steps.map((s) => s.name),
    ["制定方案", "分工执行", "集成构建", "最终复验", "交付验收"],
  )
})
test("自定义工作流开启最终审查官也会插入最终审查并支持打回，关闭后移除", async (t) => {
  let reviews = 0
  const custom = team(1)
  custom.steps = custom.steps.slice(0, 3)
  const f = await setup(t, custom, async ({ context }) => {
    if (context.环节 === "规划") return '共享约定\nTASK {"to":"开发0","text":"实现玩法"}'
    if (context.环节 === "最终审查") {
      reviews++
      if (reviews === 1)
        return '审查结论：未满足用户要求\n```json\nVERDICT {"pass":false,"summary":"玩法不足","issues":["缺少交互"],"instructions":"补充交互并验证"}\n```'
      return '```VERDICT {"pass":"true","summary":"通过","issues":[],"instructions":""}```'
    }
    return context.环节 + "完成"
  })
  await f.act("saveControls", { settings: { reviewer: true, reviewRounds: 2 }, revision: f.flow().revision })
  const enabled = f.flow()
  const names = enabled.spec.steps.map((s) => s.name)
  assert.equal(names.filter((n) => n === "最终审查").length, 1)
  assert.ok(names.indexOf("最终审查") > names.indexOf("实现"))
  assert.ok(names.indexOf("最终审查") < names.indexOf("评审"))
  const reviewStep = enabled.spec.steps.find((s) => s.name === "最终审查")!
  assert.ok(reviewStep.dependsOn!.includes("work"))
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(reviews, 2)
  const planCalls = f.calls.filter((c) => c.context.环节 === "规划")
  assert.equal(planCalls.length, 2)
  assert.match(planCalls[1].context.人工意见 ?? "", /补充交互并验证/)
  const reviewCall = f.calls.find((c) => c.context.环节 === "最终审查")!
  assert.ok(reviewCall.context.材料.some((m) => m.环节 === "规划"))
  assert.ok(reviewCall.context.材料.some((m) => m.环节 === "实现"))
  await f.act("confirmFlow", f.review())
  await f.idle()
  assert.equal(f.run(), undefined)
  await f.act("saveControls", { settings: { reviewer: false, reviewRounds: 2 }, revision: f.flow().revision })
  assert.ok(!f.flow().spec.steps.some((s) => s.id === "auto-review"))
})
test("最终审查达到轮数上限后进入人工验收", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  let reviews = 0
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "制定方案") return '共享约定\nTASK {"to":"开发0","text":"实现玩法"}'
    if (context.环节 === "最终审查") {
      reviews++
      return 'VERDICT {"pass":false,"summary":"仍不符合","issues":["玩法缺失"],"instructions":"继续补玩法"}'
    }
    return context.环节 + "完成"
  })
  await f.act("saveControls", { settings: { reviewer: true, reviewRounds: 1 }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(reviews, 2)
  const plans = f.calls.filter((c) => c.context.环节 === "制定方案")
  assert.equal(plans.length, 2)
  assert.match(plans[1].context.人工意见 ?? "", /继续补玩法/)
})
test("中层汇总仅使用本组的工作结果，其他组的内容不进入摘要会话", async (t) => {
  const spec = team(3)
  spec.roles.push({ id: "other", name: "其他组", department: "", duty: "", parent: null })
  spec.sessions[2].role = "other"
  spec.steps = [
    { ...spec.steps[1], roles: ["dev", "other", "lead"] },
    { ...spec.steps[3], id: "auto-summary-1", input: "all" },
  ]
  const f = await setup(t, spec, async (c) => c.context.会话 + "的结果")
  await f.start()
  await f.idle()
  const last = f.calls.at(-1)!
  assert.equal(last.input.briefOnly, true)
  assert.deepEqual(last.context.材料.map((m) => m.摘要).sort(), ["开发0的结果", "开发1的结果", "规划人的结果"].sort())
})

test("不完整分工在派工前暂停，恢复后仅投递各自任务", async (t) => {
  let attempt = 0
  const f = await setup(t, team(2), async ({ context }) => {
    if (context.环节 !== "规划") return "已验证"
    const tasks = ['TASK {"to":"开发0","text":"甲"}']
    if (++attempt === 2) tasks.push("TASK {")
    if (attempt === 3) tasks.push('TASK {"to":"不存在","text":"乙"}')
    if (attempt === 4) tasks.push('TASK {"to":"开发1","text":"乙"}')
    return tasks.join("\n")
  })
  await f.start()
  for (let i = 1; i <= 3; i++) {
    await f.idle()
    assert.equal(f.run()?.state, "paused")
    assert.equal(f.calls.length, i)
    await f.act("resume")
  }
  await f.idle()
  assert.match(f.calls[1].context.分工纠正 ?? "", /缺少分工 开发1/)
  assert.match(f.calls[2].context.分工纠正 ?? "", /格式不完整/)
  assert.match(f.calls[3].context.分工纠正 ?? "", /未知会话 不存在/)
  assert.equal(f.calls[4].context.分工纠正, undefined)
  assert.equal(f.run()?.state, "waiting_decision")
  assert.deepEqual(
    f.calls
      .slice(4)
      .map((c) => c.context.材料[0].摘要)
      .sort(),
    ["乙", "甲"],
  )
})

test("执行步骤说明本地提交可选，提交失败不应阻塞交付", async (t) => {
  const f = await setup(t, team(1), async ({ context, input }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现并自测"}'
    if (context.环节 === "实现") assert.match(input.prompt, /不要把提交失败当作任务阻塞或输出 BLOCKED/)
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
})
test("并行度 8 时 9 个执行会话全部派工，不被单链唤醒预算截断", async (t) => {
  const f = await setup(t, team(9), async ({ context }) => {
    if (context.环节 === "规划")
      return Array.from({ length: 9 }, (_, i) => `TASK ${JSON.stringify({ to: "开发" + i, text: "任务" + i })}`).join("\n")
    return context.环节 + "完成"
  })
  await f.act("saveControls", { settings: { parallel: 8 }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 10)
  assert.deepEqual(
    f.calls.slice(1).map((x) => x.context.会话).sort(),
    ["开发0", "开发1", "开发2", "开发3", "开发4", "开发5", "开发6", "开发7", "开发8"].sort(),
  )
})
test("规划把岗位名写成唯一会话的别名时自动校正，不再误暂停", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"研发","text":"实现并自测"}'
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].context.会话, "开发0")
  assert.equal(f.calls[1].context.材料[0].摘要, "实现并自测")
})
test("八人交付只退回一人，保留七份成果，纠正意见不传给下游", async (t) => {
  const f = await setup(t, team(8), async ({ context }) => context.会话 + (context.人工意见 ? "修订" : "原稿"))
  await f.start()
  await f.idle()
  const gate = f.review()
  const before = f.flow().results
  const original = before.find((x) => x.body === "开发3原稿")!
  const request = { ...gate, back: 1, note: "补上边界验证" }
  for (const members of [[], [before[0].member], [original.member, original.member], ["unknown"]])
    await assert.rejects(f.act("confirmFlow", { ...request, members }))
  assert.deepEqual(f.flow().results, before)
  await f.act("confirmFlow", { ...request, members: [original.member] })
  await f.idle()
  assert.equal(f.calls.length, 10)
  const last = f.calls.at(-1)!.context
  assert.equal(last.会话, "开发3")
  assert.equal(last.人工意见, request.note)
  assert.equal(Reflect.get(last, "本人上次交付"), original.body)
  assert.deepEqual(
    f.flow().results.filter((x) => x.member !== original.member),
    before.filter((x) => x.member !== original.member),
  )
  await f.reopen()
  await f.act("confirmFlow", f.review())
  await f.idle()
  const summary = f.calls.at(-1)!.context
  assert.equal(summary.人工意见, undefined)
  assert.equal(summary.材料.filter((x) => x.摘要.endsWith("修订")).length, 1)
  assert.equal(summary.材料.filter((x) => x.摘要.startsWith("开发")).length, 8)
})

test("独立分支并行，后继不等待旁支，材料和退回沿依赖传播", async (t) => {
  const spec = team(2)
  spec.roles.push({ ...spec.roles[1], id: "api", name: "接口" })
  spec.sessions[1].role = "api"
  const work = spec.steps[1]
  spec.steps = [
    { ...work, id: "slow", name: "慢分支" },
    { ...work, id: "quick", name: "快分支", roles: ["api"], dependsOn: [] },
    { ...work, id: "next", name: "快分支后继", roles: ["lead"], dependsOn: ["quick"], input: "all" },
    { ...spec.steps[3], id: "join", name: "合流", dependsOn: ["slow", "next"], input: "previous", roles: ["lead"] },
    spec.steps[2],
  ]
  let release!: () => void
  const block = new Promise<void>((r) => {
    release = r
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    release()
  }, 5000)
  t.after(() => clearTimeout(timer))
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "慢分支") await block
    if (context.环节 === "快分支后继") release()
    return context.环节
  })
  await f.start()
  await f.idle()
  clearTimeout(timer)
  assert.equal(timedOut, false)
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 4)
  assert.deepEqual(
    f.calls[2].context.材料.map((m) => m.摘要),
    ["快分支"],
  )
  assert.deepEqual(
    f.calls[3].context.材料.map((m) => m.摘要),
    ["慢分支", "快分支后继"],
  )
  await f.act("confirmFlow", { ...f.review(), back: 1, note: "修订快分支" })
  await f.idle()
  assert.deepEqual(
    f.calls.slice(4).map((x) => x.context.环节),
    ["快分支", "快分支后继", "合流"],
  )
  assert.equal(f.flow().results.length, 4)
})

test("精简工具按交付隔离会话并传递按需 MCP", async (t) => {
  const spec = team(1)
  spec.steps = [spec.steps[1]]
  const f = await setup(t, spec, async () => "已交付")
  const seat = f.flow().seats.find((x) => x.sid === "dev0")!.member
  await f.act("saveControls", {
    settings: { localOnly: true, seats: { [seat]: { mcp: ["github"] } } },
    revision: f.flow().revision,
  })
  const saved = (await f.act("state")) as any
  assert.deepEqual(saved.detail.controls.settings.seats[seat].mcp, ["github"])
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].input.session, undefined)
  assert.equal(f.calls[0].input.localOnly, true)
  assert.deepEqual(f.calls[0].input.mcp, ["github"])
  await f.act("confirmFlow", f.review())
  assert.equal(f.run(), undefined)
  await f.start()
  await f.idle()
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].input.session, undefined)
  assert.equal(f.calls[1].input.localOnly, true)
  assert.deepEqual(f.calls[1].input.mcp, ["github"])
})

test("流程交付隔离会话，主策独立聊天仍续接原会话且不被流程写回污染", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    return "完成"
  })
  await f.start()
  await f.idle()
  assert.ok(f.calls.length >= 2)
  assert.ok(f.calls.every((call) => call.input.session === undefined))
  while (f.run()) {
    await f.act("confirmFlow", f.review())
    await f.idle()
  }
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  const flowCalls = f.calls.length
  await f.act("send", { target: owner, text: "你好" })
  await f.idle()
  await f.act("send", { target: owner, text: "再聊" })
  await f.idle()
  assert.equal(f.calls.length, flowCalls + 2)
  assert.equal(f.calls[flowCalls].input.session, undefined)
  assert.equal(f.calls[flowCalls + 1].input.session, "native-" + flowCalls)
})

test("因单轮超时暂停的流程在重启后自动恢复并只重试未完成会话", async (t) => {
  let fail = true
  const spec = team(2)
  spec.steps = [spec.steps[1]]
  const f = await setup(t, spec, async ({ context }) => {
    if (context.会话 === "开发1" && fail) {
      fail = false
      throw new TurnTimeoutError(30)
    }
    return "已完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, 2)
  await f.reopen()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 3)
  assert.deepEqual(
    f.calls.slice(2).map((c) => c.context.会话),
    ["开发1"],
  )
  assert.equal(f.flow().results.length, 2)
  const snap = (await f.act("state")) as any
  assert.ok(snap.detail.messages.some((m: any) => m.text.includes("自动恢复流程")))
})

for (const manual of [false, true]) {
  test(manual ? "超时后手动停止，重启不再唤醒" : "同文案的普通错误不会触发重启恢复", async (t) => {
    const spec = team(1)
    spec.steps = [spec.steps[1]]
    const f = await setup(t, spec, async () => {
      if (manual) throw new TurnTimeoutError(30)
      throw Error("单轮超过 30 分钟，已停止")
    })
    await f.start()
    await f.idle()
    assert.equal(f.run()?.state, "paused")
    if (manual) await f.act("stop")
    await f.reopen()
    await f.idle()
    assert.equal(f.run()?.state, "paused")
    assert.equal(f.calls.length, 1)
  })
}

test("主骨架与执行计划分离：每轮由主策生成计划与 TASK，不改动主骨架", async (t) => {
  const base = { ...team(2), steps: [] }
  const skeleton = buildGeneratedFlow(
    base,
    [
      { id: "wf_1111111111111111", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "旧的定制指令", input: "goal" },
      { id: "wf_2222222222222222", name: "并行实施", kind: "work", roles: ["dev"], instruction: "按本轮执行计划实施", input: "all", dependsOn: ["wf_1111111111111111"] },
    ],
    "lead",
  )
  const spec = { ...base, steps: skeleton }
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "制定方案")
      return '共用约定：先读最新项目，再并行完成。\nTASK {"to":"开发0","text":"负责 A"}\nTASK {"to":"开发1","text":"负责 B"}'
    if (context.环节 === "并行实施") return "已完成对应任务"
    if (context.环节 === "集成构建") return "已完成集成构建"
    if (context.环节 === "最终复验") return "复验通过"
    return "完成"
  })
  const before = JSON.stringify(f.flow().spec.steps)
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.flow().idx, 4)
  assert.equal(f.calls.length, 5)
  assert.equal(f.calls[0].context.环节, "制定方案")
  assert.equal(f.calls[0].context.后续步骤?.[0]?.名称, "并行实施")
  assert.deepEqual(f.calls[0].context.后续步骤?.[0]?.会话, ["开发0", "开发1"])
  assert.match(f.calls[0].context.后续步骤?.[0]?.说明 || "", /按本轮执行计划/)
  const workCalls = f.calls.filter((call) => call.context.环节 === "并行实施")
  assert.equal(workCalls.length, 2)
  assert.ok(f.calls.at(-1)!.context.材料.some((m) => m.摘要.includes("共用约定：先读最新项目")))
  const planTexts = new Map(workCalls.map((call) => [call.context.会话, call.context.材料[0]?.摘要 || ""]))
  assert.match(planTexts.get("开发0") || "", /负责 A/)
  assert.match(planTexts.get("开发1") || "", /负责 B/)
  assert.ok(!/负责 B/.test(planTexts.get("开发0") || ""), "执行岗位只应收到分给自己的计划任务")
  assert.equal(JSON.stringify(f.flow().spec.steps), before, "本轮执行计划不得改动持久主骨架")
})

test("执行岗位报告 BLOCKED 时记录为交付并继续后续步骤，不暂停整个流程", async (t) => {
  const base = { ...team(2), steps: [] }
  const skeleton = buildGeneratedFlow(
    base,
    [
      { id: "wf_1111111111111111", name: "执行计划", kind: "plan", roles: ["lead"], instruction: "计划", input: "goal" },
      { id: "wf_2222222222222222", name: "并行实施", kind: "work", roles: ["dev"], instruction: "实施", input: "all", dependsOn: ["wf_1111111111111111"] },
    ],
    "lead",
  )
  const f = await setup(t, { ...base, steps: skeleton }, async ({ context }) => {
    if (context.环节 === "执行计划")
      return '共用约定：并行执行。\nTASK {"to":"开发0","text":"负责 A"}\nTASK {"to":"开发1","text":"负责 B"}'
    if (context.环节 === "并行实施")
      return context.会话 === "开发0" ? "BLOCKED：缺少外部权限，A 暂时无法完成" : "已完成 B"
    if (context.环节 === "集成构建") return "已完成集成"
    if (context.环节 === "最终复验") return "复验完成"
    return "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision", "单个岗位遇阻不应暂停整个流程")
  assert.equal(f.flow().idx, 4)
  assert.equal(f.calls.length, 5)
  const stepResults = f.flow().results.filter((x) => x.idx === 1)
  assert.equal(stepResults.length, 2)
  assert.ok(stepResults.some((x) => /^BLOCKED/.test(x.body)))
  assert.ok(stepResults.some((x) => x.body === "已完成 B"))
})

test("主策执行计划报告 BLOCKED 时仍暂停，避免无计划派工", async (t) => {
  const base = { ...team(2), steps: [] }
  const skeleton = buildGeneratedFlow(
    base,
    [
      { id: "wf_1111111111111111", name: "执行计划", kind: "plan", roles: ["lead"], instruction: "计划", input: "goal" },
      { id: "wf_2222222222222222", name: "并行实施", kind: "work", roles: ["dev"], instruction: "实施", input: "all", dependsOn: ["wf_1111111111111111"] },
    ],
    "lead",
  )
  const f = await setup(t, { ...base, steps: skeleton }, async () => "BLOCKED：无法读取项目，无法制定执行计划")
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, 1)
  assert.ok(!f.flow().results.length)
})

test("岗位技能在重开后按岗位注入，主策分工只看到其他岗位的技能名称", async (t) => {
  const spec = team(2)
  spec.roles[0].skills = ["design"]
  spec.roles[1].skills = ["playtest", "three"]
  spec.roles[1].skillNotes = "检查手柄热插拔"
  const f = await setup(t, spec, async () => "完成")
  await f.reopen()
  await f.start()
  await f.idle()
  const plan = f.calls.find((c) => c.context.环节 === "规划")!.input.prompt
  assert.match(plan, /试玩验收/)
  assert.match(plan, /核心循环/)
  assert.doesNotMatch(plan, /手柄热插拔|renderer\.info/)
  const workers = f.calls.filter((c) => c.context.环节 === "实现")
  assert.equal(workers.length, 2)
  for (const { input } of workers) {
    assert.match(input.prompt, /手柄热插拔/)
    assert.match(input.prompt, /renderer\.info/)
    assert.doesNotMatch(input.prompt, /核心循环/)
  }
})

test("主策按同岗会话分配技能，去重并过滤未知技能，固定技能保留，长共用说明不挤掉任务", async (t) => {
  const spec = team(2)
  spec.roles[1].skills = ["assets"]
  const f = await setup(t, spec, async ({ context }) => context.环节 === "规划" ? [
    "协议".repeat(4600),
    'TASK {"to":" 开发0 ","text":"实现碰撞","skills":["feel","feel","bad","audio"]}',
    'TASK {"to":"开发1","text":"制作地图","skills":["关卡设计"]}',
  ].join("\n") : "完成")
  await f.start()
  await f.idle()
  assert.match(f.calls[0].input.prompt, /可选技能/)
  const workers = f.calls.filter((c) => c.context.环节 === "实现").sort((a,b) => a.context.会话.localeCompare(b.context.会话))
  assert.equal(workers.length, 2)
  const contexts = workers.map((c) => JSON.parse(c.input.prompt.split("\n").at(-1)!))
  assert.deepEqual(Object.keys(contexts[0].岗位技能), ["操作手感", "游戏音频", "资产管线"])
  assert.deepEqual(Object.keys(contexts[1].岗位技能), ["关卡设计", "资产管线"])
  assert.match(contexts[0].材料[0].摘要, /实现碰撞/)
  assert.doesNotMatch(contexts[0].材料[0].摘要, /制作地图/)
  assert.deepEqual(f.flow().spec.roles[1].skills, ["assets"])
})

test("旧模型省略技能时按游戏任务匹配，显式空列表与常规工程不触发", async () => {
  const { taskSkills } = await import("../src/game-skills.ts")
  assert.deepEqual(taskSkills(undefined, "", "调整Unity3D预制体"), ["unity"])
  for (const engine of ["UE", "UE4", "UE5.4", "Unreal Engine", "虚幻引擎"])
    assert.deepEqual(taskSkills(undefined, "", engine + "蓝图"), ["unreal"])
  assert.deepEqual(taskSkills(undefined, "", "Godot 场景"), ["godot"])
  assert.deepEqual(taskSkills(undefined, "", "Three.js 后处理"), ["three"])
  assert.deepEqual(taskSkills(undefined, "Godot 恐怖游戏", "修复场景穿模"), ["godot"])
  assert.deepEqual(taskSkills(undefined, "Unity 3D 逃跑游戏", "优化场景灯光"), ["unity"])
  assert.deepEqual(taskSkills(undefined, "UE5 恐怖游戏", "完善蓝图交互"), ["unreal"])
  assert.deepEqual(taskSkills(undefined, "Godot 恐怖游戏", "调整音效"), ["godot", "audio"])
  assert.deepEqual(taskSkills(undefined, "Godot 恐怖游戏", "复验"), ["godot", "playtest"])
  assert.deepEqual(taskSkills([], "", "Unity 场景"), [])
  assert.deepEqual(taskSkills([], "Godot 恐怖游戏", "修复场景穿模"), [])
  assert.deepEqual(taskSkills(undefined, "Community", "性能优化"), [])
  assert.deepEqual(taskSkills(undefined, "恐怖游戏", "音效"), ["audio"])
  assert.deepEqual(taskSkills([], "恐怖游戏", "音效"), [])
  assert.deepEqual(taskSkills(undefined, "报表", "性能优化"), [])
  assert.deepEqual(taskSkills(["art","art","audio","level","design"], "", ""), ["art","audio","level"])
  assert.deepEqual(taskSkills(undefined, "", "修复触屏摇杆 scripts/ui/touch_controls.gd 后运行 project.godot 自测"), ["godot", "feel"])
  assert.deepEqual(taskSkills(undefined, "修复 .tscn 场景加载", "检查节点"), ["godot"])
  assert.deepEqual(taskSkills(undefined, "", "调整 Enemy.prefab 的组件"), ["unity"])
  assert.deepEqual(taskSkills(undefined, "", "调整 Assets/Prefabs/Enemy.prefab 贴图"), ["unity", "assets"])
  assert.deepEqual(taskSkills(undefined, "", "更新 Config/DefaultGame.ini 与 .uproject"), ["unreal"])
  assert.deepEqual(taskSkills(undefined, "游戏程序岗 负责玩法逻辑", "复验"), ["playtest"])
  assert.deepEqual(taskSkills([], "", "修改 scripts/ui/touch_controls.gd"), [])
})

test("Unity、虚幻引擎、Godot 技能在主策选择与执行提示词中实际生效", async (t) => {
  const spec = team(3)
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "规划")
      return [
        'TASK {"to":"开发0","text":"调整预制体引用","skills":["unity"]}',
        'TASK {"to":"开发1","text":"修复蓝图交互","skills":["unreal"]}',
        'TASK {"to":"开发2","text":"修正场景信号","skills":["godot"]}',
      ].join("\n")
    return "完成"
  })
  await f.start()
  await f.idle()
  const plan = JSON.parse(f.calls[0].input.prompt.split("\n").at(-1)!)
  assert.equal(plan.可选技能.unity, "Unity 场景与预制体")
  assert.equal(plan.可选技能.unreal, "虚幻引擎（UE）蓝图与 C++")
  assert.equal(plan.可选技能.godot, "Godot 场景")
  const workers = f.calls.filter((c) => c.context.环节 === "实现").sort((a, b) => a.context.会话.localeCompare(b.context.会话))
  assert.equal(workers.length, 3)
  const prompts = workers.map((c) => c.input.prompt)
  for (const prompt of prompts) assert.match(prompt, /岗位技能仅供本步方法参考/)
  assert.match(JSON.stringify(JSON.parse(prompts[0].split("\n").at(-1)!).岗位技能), /\.meta 文件/)
  assert.match(JSON.stringify(JSON.parse(prompts[1].split("\n").at(-1)!).岗位技能), /Actor/)
  assert.match(JSON.stringify(JSON.parse(prompts[2].split("\n").at(-1)!).岗位技能), /节点所有权/)
})

test("主策省略技能时，Godot 等引擎技能按本轮目标补选并注入执行提示词", async (t) => {
  const spec = team(1)
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"修正场景穿模"}'
    return "完成"
  })
  await f.start("Godot 恐怖游戏修复")
  await f.idle()
  const worker = f.calls.find((c) => c.context.环节 === "实现")!
  const context = JSON.parse(worker.input.prompt.split("\n").at(-1)!)
  assert.match(JSON.stringify(context.岗位技能), /Godot 场景/)
  assert.match(JSON.stringify(context.岗位技能), /节点所有权/)
})

test("流程提示词禁止用系统级鼠标/键盘/窗口自动化验收，允许未验证跳过", async (t) => {
  const f = await setup(t, team(2), async ({ context }) => {
    if (context.环节 === "规划")
      return 'TASK {"to":"开发0","text":"负责 A"}\nTASK {"to":"开发1","text":"负责 B"}'
    return "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.calls.length, 3)
  for (const call of f.calls)
    assert.match(call.input.prompt, /不要使用系统级鼠标、键盘或窗口自动化操作真实桌面/)
  assert.match(FINAL_QA_INSTRUCTION, /不要使用系统级鼠标、键盘或窗口自动化操作真实桌面/)
  assert.match(FINAL_QA_INSTRUCTION, /标为未验证并跳过/)
  assert.match(REVIEWER_INSTRUCTION, /不要使用系统级鼠标、键盘或窗口自动化操作真实桌面/)
  assert.match(REVIEWER_INSTRUCTION, /标为未验证并跳过/)
})

test("TASK 文本内含未转义双引号时仍能解析并完成派工", async (t) => {
  const f = await setup(t, team(2), async ({ context }) => {
    if (context.环节 === "规划")
      return [
        "共用约定：修改既有实现。",
        'TASK {"to":"开发0","text":"修改 DOOR_SPECS["dorm.bathroom.door"] 与 values.get("x", 0) 逻辑"}',
        'TASK {"to":"开发1","text":"补充回归测试"}',
      ].join("\n")
    if (context.环节 === "实现") return context.会话 + "完成\nFILES []"
    return "完成"
  })
  await f.start()
  await f.idle()
  assert.match(f.calls[0].input.prompt, /先为每个下游执行会话逐行输出 TASK/)
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.flow().idx, 2)
  assert.equal(f.calls.length, 3)
  const dev0 = f.calls.find((c) => c.context.环节 === "实现" && c.context.会话 === "开发0")!
  const dev1 = f.calls.find((c) => c.context.环节 === "实现" && c.context.会话 === "开发1")!
  assert.match(dev0.context.材料[0].摘要, /DOOR_SPECS\["dorm\.bathroom\.door"\]/)
  assert.match(dev0.context.材料[0].摘要, /values\.get\("x", 0\)/)
  assert.doesNotMatch(dev1.context.材料[0].摘要, /DOOR_SPECS/)
})

test("TASK 行被截断时暂停并指出格式与缺失会话，恢复后重新规划", async (t) => {
  let attempt = 0
  const f = await setup(t, team(2), async ({ context }) => {
    if (context.环节 === "规划") {
      attempt++
      return attempt === 1
        ? '共用约定\nTASK {"to":"开发0","text":"负责 A"}\nTASK {"to":"开发1","text":"负责 B'
        : '共用约定\nTASK {"to":"开发0","text":"负责 A"}\nTASK {"to":"开发1","text":"负责 B"}'
    }
    if (context.环节 === "实现") return context.会话 + "完成\nFILES []"
    return "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, 1)
  await f.act("resume")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 4)
  const correction = f.calls[1].context.分工纠正 ?? ""
  assert.match(correction, /^TASK 格式不完整/)
  assert.match(correction, /缺少分工 开发1/)
  assert.doesNotMatch(correction, /缺少分工 开发0/)
})

test("空闲主策先提问澄清，逐题保存答案，复述确认后启动流程", async (t) => {
  const ask = JSON.stringify({
    questions: [
      { id: "q1", question: "这次优化主要针对哪一端？", why: "决定测试与布局范围", options: [{ label: "移动端", detail: "手机触控与竖屏" }, { label: "桌面端", detail: "键鼠与宽屏" }] },
      { id: "q2", question: "是否允许改变现有交互方式？", options: ["允许调整", "保持现有交互"] },
    ],
  })
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("用户刚回答了需求澄清问题"))
      return 'RESTATE {"goal":"优化移动端触控和竖屏布局，保留现有交互","points":[{"label":"目标","text":"优化移动端体验"},{"label":"验收标准","text":"触控操作不冲突"}],"aiDecisions":["具体断点"]}'
    if (!context.环节)
      return "我想先确认两个关键点，再安排执行。\nASK " + ask
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"完成移动端优化"}'
    return "已完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "帮我优化一下体验" })
  await f.idle()
  assert.equal(f.run(), undefined)
  let snap = (await f.act("state")) as any
  const clarify = snap.detail.clarification
  assert.equal(clarify.status, "ask")
  assert.equal(clarify.source, "chat")
  assert.equal(clarify.questions.length, 2)
  assert.equal(clarify.questions[1].options[1].label, "保持现有交互")
  assert.ok(snap.detail.messages.some((m: any) => m.text.includes("已生成需求澄清问题")))
  await assert.rejects(f.act("send", { target: owner, text: "直接开始吧" }), /需求澄清/)
  await assert.rejects(f.start(), /需求澄清/)

  await f.act("saveClarification", {
    id: clarify.id,
    current: 1,
    answers: [{ id: "q1", choice: "custom", text: "优先手机端触控，不改变桌面键鼠" }],
  })
  await f.act("submitClarification", {
    id: clarify.id,
    answers: [
      { id: "q1", choice: "custom", text: "优先手机端触控，不改变桌面键鼠" },
      { id: "q2", choice: "option", option: 1 },
    ],
  })
  await f.idle()
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "confirm")
  assert.match(snap.detail.clarification.summary.goal, /移动端/)
  assert.equal(snap.detail.clarification.answers[0].choice, "custom")
  assert.equal(snap.detail.clarification.answers[1].text, "保持现有交互")
  assert.equal(f.run(), undefined)
  await assert.rejects(
    f.act("approveClarification", { id: clarify.id, goal: " " }),
    /内容为空|超过长度/,
  )
  await f.act("approveClarification", { id: clarify.id, goal: "按确认稿优化移动端触控与竖屏布局" })
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.run()?.objective, "按确认稿优化移动端触控与竖屏布局")
  const plan = f.calls.find((c) => c.context.环节 === "规划")!
  assert.match(plan.input.prompt, /按确认稿优化移动端触控与竖屏布局/)
  assert.match(plan.input.prompt, /用户已审核确认本轮需求复述/)
  assert.equal(f.calls.filter((c) => c.context.环节 === "规划").length, 1)
  await assert.rejects(f.act("approveClarification", { id: clarify.id }), /需求复述|需求澄清/)
})

test("直接启动流程时主策规划可先输出 ASK，确认后继续同一轮规划", async (t) => {
  const ask = JSON.stringify({
    questions: [
      {
        id: "scope",
        question: "本轮允许改动现有玩法规则吗？",
        options: [{ label: "只改表现层" }, { label: "可以改玩法" }],
      },
    ],
  })
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("用户刚回答了需求澄清问题"))
      return 'RESTATE {"goal":"只优化表现层，不改变现有玩法规则","points":[{"label":"范围","text":"只改表现层"}]}'
    if (context.环节 === "规划") {
      if (!String(context.人工意见 || "").includes("用户已审核确认")) return "我先确认一个范围问题。\nASK " + ask
      return 'TASK {"to":"开发0","text":"按已确认需求实现并自测"}'
    }
    return "已完成"
  })
  await f.start("优化游戏氛围")
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  let snap = (await f.act("state")) as any
  const clarify = snap.detail.clarification
  assert.equal(clarify.source, "plan")
  assert.equal(clarify.status, "ask")
  assert.equal(clarify.questions.length, 1)
  assert.equal(f.flow().results.length, 0)
  assert.equal(f.calls.filter((c) => c.context.环节 === "规划").length, 1)
  await f.act("submitClarification", {
    id: clarify.id,
    answers: [{ id: "scope", choice: "option", option: 0 }],
  })
  await f.idle()
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "confirm")
  assert.equal(f.run()?.state, "paused")
  await f.act("approveClarification", { id: clarify.id, goal: "只优化表现层，不改变现有玩法规则" })
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.run()?.objective, "只优化表现层，不改变现有玩法规则")
  const plans = f.calls.filter((c) => c.context.环节 === "规划")
  assert.equal(plans.length, 2)
  assert.match(String(plans[1].context.人工意见 || ""), /用户已审核确认/)
  assert.match(plans[1].input.prompt, /只优化表现层/)
  assert.equal(f.flow().results.some((x) => x.idx === 0), true)
})

test("需求澄清在重开后保留答案，可返回修改或取消且不会启动流程", async (t) => {
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("用户刚回答了需求澄清问题"))
      return 'RESTATE {"goal":"只调整界面样式","points":[{"label":"范围","text":"只改视觉，不改玩法"}]}'
    if (!context.环节)
      return '我想先确认范围。\nASK ' + JSON.stringify({ questions: [{ id: "scope", question: "改动范围？", options: [{ label: "只改视觉" }, { label: "含玩法逻辑" }] }] })
    return "已完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "微调一下" })
  await f.idle()
  let snap = (await f.act("state")) as any
  const id = snap.detail.clarification.id
  await f.act("saveClarification", {
    id,
    current: 0,
    answers: [{ id: "scope", choice: "custom", text: "只改视觉，不改玩法" }],
  })
  await f.reopen()
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "ask")
  assert.equal(snap.detail.clarification.answers[0].choice, "custom")
  assert.equal(snap.detail.clarification.answers[0].text, "只改视觉，不改玩法")
  await f.act("submitClarification", {
    id,
    answers: [{ id: "scope", choice: "option", option: 0 }],
  })
  await f.idle()
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "confirm")
  await f.act("reviseClarification", { id })
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "ask")
  assert.equal(snap.detail.clarification.summary, null)
  await f.act("cancelClarification", { id })
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification, null)
  assert.equal(f.run(), undefined)
})

test("需求复述输出无效时进入失败状态并可重试，不自动确认", async (t) => {
  let summaries = 0
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("用户刚回答了需求澄清问题")) {
      summaries++
      return summaries === 1
        ? "我无法完成需求复述"
        : 'RESTATE {"goal":"只修手机端触控问题","points":[{"label":"范围","text":"只修触控"}]}'
    }
    if (!context.环节)
      return 'ASK ' + JSON.stringify({ questions: [{ id: "scope", question: "范围？", options: [{ label: "只修触控" }, { label: "整体重做" }] }] })
    return "已完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "帮我修一下触控" })
  await f.idle()
  let snap = (await f.act("state")) as any
  const id = snap.detail.clarification.id
  await f.act("submitClarification", { id, answers: [{ id: "scope", choice: "option", option: 0 }] })
  await f.idle()
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "summary_failed")
  assert.match(snap.detail.clarification.error, /需求复述/)
  assert.equal(f.run(), undefined)
  await f.act("retryClarification", { id })
  await f.idle()
  snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification.status, "confirm")
  assert.equal(summaries, 2)
  assert.equal(f.run(), undefined)
  await f.act("cancelClarification", { id })
})

test("运行中主策的排队聊天不会创建聊天澄清或循环重发规划", async (t) => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let chatCalls = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (!context.环节) {
      chatCalls++
      if (chatCalls === 1) {
        await gate
        return '准备开始\nSTART {"goal":"完成主任务"}'
      }
      return 'ASK ' + JSON.stringify({ questions: [{ id: "q1", question: "范围？", options: ["A", "B"] }] })
    }
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现主任务"}'
    return "已完成"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "第一条：开始做" })
  for (let i = 0; i < 50 && chatCalls === 0; i++) await delay(10)
  await f.act("send", { target: owner, text: "第二条：排队补充" })
  release()
  await f.idle()
  const snap = (await f.act("state")) as any
  assert.equal(snap.detail.clarification, null)
  assert.equal(snap.detail.run?.state, "waiting_decision")
  assert.equal(f.calls.filter((c) => c.context.环节 === "规划").length, 1)
})

test("规划澄清确认后保留此前返工意见并清除旧计划修订", async (t) => {
  let planCount = 0
  const f = await setup(t, team(1), async ({ input, context }) => {
    if (input.prompt.includes("用户刚回答了需求澄清问题"))
      return 'RESTATE {"goal":"按新范围修复问题","points":[{"label":"目标","text":"按新范围修复"}]}'
    if (context.环节 === "规划") {
      planCount++
      if (planCount === 1) return 'TASK {"to":"开发0","text":"先实现一版"}'
      if (!String(context.人工意见 || "").includes("用户已审核确认"))
        return 'ASK ' + JSON.stringify({ questions: [{ id: "q1", question: "范围？", options: ["只修表面", "彻底修复"] }] })
      return 'TASK {"to":"开发0","text":"按确认稿彻底修复"}'
    }
    return "已完成"
  })
  await f.start("先做一版")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  await f.act("confirmFlow", { ...f.review(), back: 0, note: "必须解决闪退问题X" })
  await f.idle()
  let snap = (await f.act("state")) as any
  const clarify = snap.detail.clarification
  assert.equal(clarify.status, "ask")
  await f.act("submitClarification", { id: clarify.id, answers: [{ id: "q1", choice: "option", option: 1 }] })
  await f.idle()
  await f.act("approveClarification", { id: clarify.id, goal: "彻底修复闪退与边界问题" })
  await f.idle()
  const plans = f.calls.filter((c) => c.context.环节 === "规划")
  assert.equal(plans.length, 3)
  const note = String(plans.at(-1)!.context.人工意见 || "")
  assert.match(note, /必须解决闪退问题X/)
  assert.match(note, /用户已审核确认本轮需求复述/)
  assert.match(note, /彻底修复闪退与边界问题/)
})

test("启动前检查识别已配置的 API 接入而不误报工具缺失", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flow-api-"))
  const project = join(dir, "work")
  mkdirSync(project, { recursive: true })
  saveApiProviders(dir, [
    { id: "local", name: "Local", protocol: "openai", baseUrl: "http://127.0.0.1:9/v1", apiKey: "", models: ["demo-model"] },
  ])
  const spec = team(1)
  spec.profiles = [{ id: "api", runtime: "api-local", model: "demo-model", effort: "" }]
  spec.sessions = spec.sessions.map((seat) => ({ ...seat, profile: "api" }))
  const app = await Workbench.open(dir, project, async () => ({ session: "s", text: "ok" }))
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const created = await app.action({ op: "createFlow", name: "API 团队", directory: project, spec })
  const room = created.detail.room.id
  const preflight = await app.action({ op: "preflight", room })
  const tools = preflight.checks.find((item: any) => item.id === "tools")
  assert.equal(tools.level, "ok")
})

test("STAFF 按岗位名复用已有岗位，为未绑定会话的岗位补齐会话，并提示无效工具配置", async (t) => {
  const spec = team(1)
  spec.roles.push({ id: "checker", name: "检查员", department: "", duty: "独立核对结果", parent: "lead" })
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "规划")
      return [
        'STAFF {"name":"检查员","duty":"新的核对职责","reason":"缺少核对","runtime":"missing-tool"}',
        'STAFF {"name":"研发","duty":"复用职责","reason":"不要重复建岗"}',
        'TASK {"to":"开发0","text":"负责实现"}',
        'TASK {"to":"检查员","text":"负责核对"}',
      ].join("\n")
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  const after = f.flow().spec
  assert.equal(after.roles.filter((role) => role.name === "检查员").length, 1)
  assert.equal(after.roles.filter((role) => role.name === "研发").length, 1)
  assert.equal(after.roles.find((role) => role.name === "检查员")?.duty, "独立核对结果")
  const checkerSession = after.sessions.find((seat) => seat.name === "检查员")!
  assert.ok(checkerSession?.profile)
  assert.equal(after.profiles.find((profile) => profile.id === checkerSession.profile)?.runtime, "deepseek-harness")
  assert.ok(after.steps.find((step) => step.name === "实现")!.roles.includes("checker"))
  const checkerCall = f.calls.find((call) => call.context.会话 === "检查员")!
  assert.match(checkerCall.context.材料[0].摘要, /负责核对/)
  const snap = (await f.act("state")) as any
  assert.ok(snap.detail.messages.some((m: any) => m.text.includes("增岗提示：") && m.text.includes("已沿用主策配置")))
})

test("Manager 主骨架中 STAFF 新增的 QA 岗位只进入最终复验", async (t) => {
  const base = { ...team(1), steps: [] }
  const skeleton = buildGeneratedFlow(
    base,
    [
      { id: "wf_1111111111111111", name: "执行计划", kind: "plan", roles: ["lead"], instruction: "计划", input: "goal" },
      { id: "wf_2222222222222222", name: "并行实施", kind: "work", roles: ["dev"], instruction: "实施", input: "all", dependsOn: ["wf_1111111111111111"] },
    ],
    "lead",
  )
  const f = await setup(t, { ...base, steps: skeleton }, async ({ context }) => {
    if (context.环节 === "执行计划")
      return 'TASK {"to":"开发0","text":"实现功能"}\nSTAFF {"name":"质检员","duty":"独立测试与质量审计","reason":"需要独立复验"}'
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  const spec = f.flow().spec
  const qaRole = spec.roles.find((role) => role.name === "质检员")!
  assert.ok(qaRole)
  assert.ok(!spec.steps.find((step) => step.name === "并行实施")!.roles.includes(qaRole.id))
  assert.deepEqual(spec.steps.find((step) => step.name === "最终复验")!.roles, [qaRole.id])
  const calls = f.calls.map((call) => call.context.环节 + "/" + call.context.会话)
  assert.ok(!calls.includes("并行实施/质检员"))
  assert.ok(calls.includes("最终复验/质检员"))
  assert.ok(!f.calls.some((call) => call.context.环节 === "最终复验" && call.context.会话 === "规划人"))
})

test("自动编排的规划步骤缺少 TASK 时暂停并提示缺失会话", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  let plans = 0
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "制定方案")
      return ++plans === 1
        ? "共用约定：先实现。"
        : '共用约定：先实现。\nTASK {"to":"开发0","text":"实现并自测"}'
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, 1)
  await f.act("resume")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.match(f.calls[1].context.分工纠正 ?? "", /缺少分工 开发0/)
})

test("重复批量 STAFF 会顺延编号而不是叠加后缀", async (t) => {
  const f = await setup(t, team(1), async ({ input }) => {
    if (input.prompt.includes("新增岗位")) return 'STAFF {"name":"Worker","duty":"辅助开发","reason":"补人手","count":2}'
    return "已处理"
  })
  const owner = f.flow().seats.find((x) => x.sid === "owner")!.member
  await f.act("send", { target: owner, text: "我要新增岗位" })
  await f.idle()
  await f.act("send", { target: owner, text: "再来两个新增岗位" })
  await f.idle()
  const names = f.flow().spec.sessions.map((seat) => seat.name).filter((name) => name.startsWith("Worker"))
  assert.deepEqual(names.sort(), ["Worker 1", "Worker 2", "Worker 3", "Worker 4"])
  assert.equal(f.flow().spec.roles.filter((role) => role.name.startsWith("Worker")).length, 4)
})

test("自动编排中 STAFF 新增审查官但未开启最终审查官时会提示暂不参与", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 === "制定方案")
      return 'TASK {"to":"开发0","text":"实现功能"}\nSTAFF {"name":"审查官","duty":"独立审查官：对照需求检查最终产物","reason":"需要独立审查"}'
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  const after = f.flow().spec
  assert.ok(after.roles.some((role) => role.name === "审查官"))
  assert.ok(!after.steps.some((step) => step.id === "auto-review"))
  assert.ok(!f.calls.some((call) => call.context.会话 === "审查官"))
  const snap = (await f.act("state")) as any
  assert.ok(snap.detail.messages.some((m: any) => m.text.includes("审查官") && m.text.includes("启用最终审查官")))
})

test("自动唤醒预算默认 100，可由运行设置自定义并校验范围，恢复追加同额预算", async (t) => {
  assert.equal(wakeTopUp({ wakeBudget: 0 }), 100)
  assert.equal(wakeTopUp({ wakeBudget: 50 }), 50)
  assert.equal(wakeTopUp({ wakeBudget: 150 }), 150)
  const f = await setup(t, team(1), async ({ context }) => (context.环节 === "规划" ? 'TASK {"to":"开发0","text":"实现"}' : "完成"))
  await assert.rejects(
    f.act("saveControls", { settings: { wakeBudget: 10 }, revision: f.flow().revision }),
    /自动唤醒预算/,
  )
  await assert.rejects(
    f.act("saveControls", { settings: { wakeBudget: 1001 }, revision: f.flow().revision }),
    /自动唤醒预算/,
  )
  await f.start()
  await f.idle()
  assert.equal(f.run()?.maxAutoWakes, 100)
  await f.act("confirmFlow", f.review())
  await f.idle()
  await f.act("confirmFlow", f.review())
  await f.idle()
  assert.equal(f.run(), undefined)
  await f.act("saveControls", { settings: { wakeBudget: 150 }, revision: f.flow().revision })
  const saved = (await f.act("state")) as any
  assert.equal(saved.detail.controls.settings.wakeBudget, 150)
  await f.start()
  await f.idle()
  assert.equal(f.run()?.maxAutoWakes, 150)
})

test("单主策且无执行下属的自动编排保持精简，只有开启审查官时才增加系统步骤", () => {
  const spec = team(0)
  spec.roles.push({ id: "rev", name: "审查官", department: "", duty: "独立审查官：对照用户需求检查最终产物", parent: "lead" })
  spec.sessions.push({ id: "rev0", name: "审查官", role: "rev", profile: "cx" })
  spec.steps = [{ id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" }]
  assert.equal(ensureStaffingSteps(spec, false), true)
  assert.deepEqual(spec.steps.map((step) => step.name), ["制定方案", "交付验收"])
  assert.equal(ensureStaffingSteps(spec, true), true)
  assert.deepEqual(spec.steps.map((step) => step.name), ["制定方案", "集成构建", "最终复验", "最终审查", "交付验收"])
})

test("自动编排把顶层 QA 岗位与执行岗位分开并避免重复更新", () => {
  const spec = team(1)
  spec.roles.push({ id: "qa-root", name: "质量验收", department: "", duty: "质量验收与回归测试", parent: null })
  spec.sessions.push({ id: "qa0", name: "质量验收", role: "qa-root", profile: "cx" })
  spec.steps = [{ id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" }]
  assert.equal(ensureStaffingSteps(spec, false), true)
  assert.deepEqual(spec.steps.find((step) => step.kind === "plan")?.roles, ["lead"])
  assert.deepEqual(spec.steps.find((step) => step.name === "最终复验")?.roles, ["qa-root"])
  assert.ok(!spec.steps.find((step) => step.name === "分工执行")!.roles.includes("qa-root"))
  assert.equal(ensureStaffingSteps(spec, false), false)
})

test("简单模式只由一位成员直接修复并自检汇报，不启动流程；流程进行中拒绝简单模式", async (t) => {
  const f = await setup(t, team(1), async ({ context, input }) => {
    if (input.prompt.includes("简单模式")) return "已修复设置页按钮错位，并运行相关界面测试通过。"
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    return context.环节 + "完成"
  })
  const owner = f.flow().seats.find((seat) => seat.sid === "owner")!.member
  await assert.rejects(f.act("send", { target: "all", text: "修一下", simple: true }), /简单模式请选择一位成员/)
  await f.act("send", { target: owner, text: "修复设置页按钮错位", simple: true })
  await f.idle()
  assert.equal(f.calls.length, 1)
  const prompt = f.calls[0].input.prompt
  assert.match(prompt, /简单模式/)
  assert.match(prompt, /只做完成用户要求必需的最小改动/)
  assert.match(prompt, /简单自检/)
  assert.match(prompt, /不要输出 START、STAFF、WORKFLOW、TASK/)
  assert.doesNotMatch(prompt, /你是本团队的主策/)
  assert.doesNotMatch(prompt, /你必须输出 START/)
  assert.equal(f.calls[0].input.cwd, f.project)
  assert.equal(f.run() ?? null, null)
  const reply = f.app.store.get<{ text: string }>(
    "SELECT text FROM messages WHERE sender_member_id=? ORDER BY rowid DESC LIMIT 1",
    owner,
  )
  assert.match(reply?.text || "", /已修复设置页按钮错位/)
  assert.equal(f.flow().results.length, 0)
  await f.start()
  await f.idle()
  assert.ok(f.run())
  await assert.rejects(f.act("send", { target: owner, text: "再修一下", simple: true }), /流程或阶段正在进行/)
})

test("旧房间保存的自动集成步骤升级为带 DELIVERABLES 协议的指令，自定义指令不被覆盖", () => {
  const legacy = [...LEGACY_INTEGRATE_INSTRUCTIONS]
  assert.equal(legacy.length, 4)
  assert.ok(legacy.every((instruction) => instruction !== INTEGRATE_INSTRUCTION))
  for (const instruction of legacy) {
    const spec = team(1)
    spec.steps = [
      { id: "wf_custom", name: "并行实施", kind: "work", roles: ["dev"], instruction: "自定义步骤", input: "previous" },
      { id: "auto-integrate", name: "集成构建", kind: "work", roles: ["lead"], instruction, input: "previous" },
      { id: "auto-final-qa", name: "最终复验", kind: "work", roles: ["lead"], instruction: FINAL_QA_INSTRUCTION, input: "all" },
      { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
    ]
    assert.equal(refreshAutoInstructions(spec), true)
    assert.equal(spec.steps[0].instruction, "自定义步骤")
    assert.equal(spec.steps[1].instruction, INTEGRATE_INSTRUCTION)
    assert.match(INTEGRATE_INSTRUCTION, /DELIVERABLES/)
    assert.equal(refreshAutoInstructions(spec), false)
    spec.steps[1].instruction = instruction + "\n用户补充的集成要求"
    assert.equal(refreshAutoInstructions(spec), false)
    assert.equal(spec.steps[1].instruction, instruction + "\n用户补充的集成要求")
  }
})

test("旧数据库缺少 deliverables 列与旧自动集成指令时打开自动迁移", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flow-migrate-"))
  const project = join(dir, "project")
  mkdirSync(project, { recursive: true })
  let app = await Workbench.open(dir, project, async () => ({ session: "s", text: "ok" }))
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const spec = team(1)
  spec.steps = [
    { id: "plan", name: "规划", roles: ["lead"], kind: "plan", instruction: "", input: "goal" },
    { id: "work", name: "实现", roles: ["dev"], kind: "work", instruction: "实现", input: "previous" },
    { id: "auto-integrate", name: "集成构建", kind: "work", roles: ["lead"], instruction: [...LEGACY_INTEGRATE_INSTRUCTIONS][2], input: "previous" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  const created = await app.action({ op: "createFlow", name: "迁移测试", directory: project, spec, logins: ["owner"] })
  if (!("detail" in created)) throw Error("创建房间失败")
  const room = created.detail.room.id
  app.store.exec("ALTER TABLE flow_results DROP COLUMN deliverables")
  app.store.exec("ALTER TABLE flow_results DROP COLUMN notes")
  await app.close()
  app = await Workbench.open(dir, project, async () => ({ session: "s", text: "ok" }))
  const columns = app.store.all<{ name?: string }>("PRAGMA table_info(flow_results)").map((column) => column.name)
  assert.ok(columns.includes("deliverables"))
  assert.ok(columns.includes("notes"))
  const migrated = app.snapshot(room).detail.flow!.spec.steps
  assert.equal(migrated.find((step) => step.id === "auto-integrate")?.instruction, INTEGRATE_INSTRUCTION)
  assert.equal(migrated.find((step) => step.id === "work")?.instruction, "实现")
  const listed = (await app.action({ op: "listDeliverables", room })) as any
  assert.equal(listed.source, "scan")
  assert.deepEqual(listed.items, [])
  assert.equal(listed.notes, null)
})

test("DELIVERABLES 与 FILES 逆序和 CRLF 可解析，嵌套项目内带中文空格路径按工作区解析", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "plan", name: "规划", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "work", name: "整理", kind: "work", roles: ["dev"], instruction: "整理文档", input: "previous" },
    { id: "gate", name: "交付验收", kind: "gate", roles: [], instruction: "确认", input: "previous" },
  ]
  const f = await setup(t, spec, async ({ input, context }) => {
    if (context.环节 === "规划") return '共享约定\nTASK {"to":"开发0","text":"整理文档"}'
    mkdirSync(join(input.cwd, "game", "builds"), { recursive: true })
    writeFileSync(join(input.cwd, "game", "package.json"), "{}")
    writeFileSync(join(input.cwd, "game", "builds", "交付 报告.zip"), Buffer.alloc(1536))
    return '整理完成\r\nFILES ["game/builds/交付 报告.zip"]\r\nDELIVERABLES ["builds/交付 报告.zip"]\r\nRELEASE_NOTES {"updated":["- 文档统一归档"],"fixed":[],"changed":[" 交付文件整理为 ZIP ","超出条","第三条"]}'
  })
  await f.start("整理文档并交付")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  const listed = (await f.act("listDeliverables")) as any
  assert.equal(listed.source, "ai")
  assert.deepEqual(listed.items.map((x: any) => [x.path, x.kind, x.size]), [["game/builds/交付 报告.zip", "zip", 1536]])
  assert.deepEqual(listed.notes, { updated: ["文档统一归档"], fixed: [], changed: ["交付文件整理为 ZIP", "超出条"] })
  const result = f.flow().results.find((r: any) => r.idx === 1)!
  assert.match(String(result.body), /^整理完成/)
  assert.ok(!String(result.body).includes("DELIVERABLES"))
  assert.ok(!String(result.body).includes("RELEASE_NOTES"))
})

test("持续模式无进展指纹读取项目目录与隔离工作树状态，并按房间正确匹配", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flow-stamp-"))
  const project = join(dir, "project")
  const worktree = join(dir, "worktree")
  mkdirSync(project, { recursive: true })
  mkdirSync(worktree, { recursive: true })
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const db = {
    dataDir: dir,
    get(sql: string, ...args: unknown[]) {
      if (sql.includes("FROM projects")) return args[0] === "room_a" ? { directory: project } : undefined
      if (sql.includes("FROM control_runs"))
        return args[0] === "room_a"
          ? { state: JSON.stringify({ isolation: { dirs: { m1: worktree }, integration: worktree } }) }
          : undefined
      return undefined
    },
  }
  writeFileSync(join(project, "app.txt"), "a")
  const first = await persistentWorldStamp(db as any, "room_a")
  assert.notEqual(first, await persistentWorldStamp(db as any, "room_other"))
  writeFileSync(join(project, "app.txt"), "ab")
  const second = await persistentWorldStamp(db as any, "room_a")
  assert.notEqual(second, first)
  writeFileSync(join(worktree, "worker.txt"), "w")
  const third = await persistentWorldStamp(db as any, "room_a")
  assert.notEqual(third, second)
  writeFileSync(join(worktree, "worker.txt"), "ww")
  const fourth = await persistentWorldStamp(db as any, "room_a")
  assert.notEqual(fourth, third)
  const unavailable = {
    dataDir: dir,
    get(sql: string) {
      if (sql.includes("FROM projects")) return { directory: join(dir, "missing") }
      return undefined
    },
  }
  assert.equal(await persistentWorldStamp(unavailable as any, "room_a"), null)
})

test("持续模式错误分类识别归一化后的限流、服务不可用与永久错误", () => {
  for (const message of [
    "请求受限或额度不足，请检查模型账户",
    "模型服务暂时不可用（HTTP 503）",
    "连接模型服务失败，请检查网络及服务地址",
    "请求模型超时，请稍后重试",
    "请求受限或额度不足（429）",
  ])
    assert.equal(isTransientPersistentError(message), true, message)
  for (const message of [
    "认证失败，请检查此工具的登录状态或模型配置",
    "额度耗尽，请检查账户余额",
    "模型不存在",
    "接口或模型不存在（404）",
    "磁盘空间不足",
    "额度耗尽或余额不足，请检查模型账户",
    "没有收到有效交付",
  ])
    assert.equal(isTransientPersistentError(message), false, message)
})

test("持续模式固化运行策略、安全上限与时长并阻止运行中切换", async (t) => {
  const f = await setup(t, team(1), async ({ context }) =>
    context.环节 === "规划" ? 'TASK {"to":"开发0","text":"实现"}' : "完成",
  )
  await assert.rejects(
    f.act("saveControls", { settings: { persistentHours: 0 }, revision: f.flow().revision }),
    /持续运行时长/,
  )
  await assert.rejects(
    f.act("saveControls", { settings: { persistentHours: 49 }, revision: f.flow().revision }),
    /持续运行时长/,
  )
  await f.act("saveControls", { settings: { persistent: true, persistentHours: 12 }, revision: f.flow().revision })
  const saved = (await f.act("state")) as any
  assert.equal(saved.detail.controls.settings.persistent, true)
  assert.equal(saved.detail.controls.settings.persistentHours, 12)
  const before = Date.now()
  await f.start()
  await f.idle()
  const run = f.run()!
  assert.equal(run.persistent, true)
  assert.equal(run.maxAutoWakes, 1000)
  assert.equal(run.maxChainWakes, 1000)
  assert.ok(run.persistentDeadlineAt >= before + 12 * 3600000 && run.persistentDeadlineAt <= Date.now() + 12 * 3600000)
  assert.equal(f.run()?.state, "waiting_decision")
  const snap = (await f.act("state")) as any
  assert.ok(snap.detail.messages.some((m: any) => m.text.includes("持续模式已启动")))
  await assert.rejects(
    f.act("saveControls", { settings: { persistent: false, persistentHours: 12 }, revision: f.flow().revision }),
    /下一轮开始前切换持续模式/,
  )
  await assert.rejects(
    f.act("saveControls", { settings: { persistent: true, persistentHours: 24 }, revision: f.flow().revision }),
    /运行期间不能修改持续运行时长/,
  )
})

test("持续模式达到安全运行时间或安全调用上限后暂停等待决定", async (t) => {
  let f!: Awaited<ReturnType<typeof setup>>
  f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") {
      const row = f.app.store.get<{ id: string }>("SELECT id FROM runs ORDER BY rowid DESC LIMIT 1")!
      f.app.store.run("UPDATE runs SET persistent_deadline_at=? WHERE id=?", Date.now() - 1000, row.id)
      return 'TASK {"to":"开发0","text":"实现"}'
    }
    return "完成"
  })
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, 1)
  let state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.title || "", /最长运行时间/)

  let p!: Awaited<ReturnType<typeof setup>>
  p = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") {
      const row = p.app.store.get<{ id: string }>("SELECT id FROM runs ORDER BY rowid DESC LIMIT 1")!
      p.app.store.run("UPDATE runs SET max_auto_wakes=1 WHERE id=?", row.id)
      return 'TASK {"to":"开发0","text":"实现"}'
    }
    return "完成"
  })
  await p.act("saveControls", { settings: { persistent: true }, revision: p.flow().revision })
  await p.start()
  await p.idle()
  assert.equal(p.run()?.state, "paused")
  assert.equal(p.calls.length, 1)
  state = (await p.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.title || "", /安全调用上限/)
})

test("持续模式取消审查轮数上限，有文件进展时持续返工直到通过", async (t) => {
  let project = ""
  let rounds = 0
  let writes = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现功能"}'
    if (context.环节 === "实现") {
      writeFileSync(join(project, "progress.txt"), "x".repeat(++writes))
      return "已实现"
    }
    if (context.环节 === "最终审查") {
      rounds++
      return rounds <= 4
        ? 'VERDICT {"pass":false,"summary":"还需完善","issues":["界面缺失"],"instructions":"继续修复"}'
        : 'VERDICT {"pass":true,"summary":"通过","issues":[],"instructions":""}'
    }
    return context.环节 + "完成"
  })
  project = f.project
  await f.act("saveControls", {
    settings: { reviewer: true, reviewRounds: 1, persistent: true },
    revision: f.flow().revision,
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(rounds, 5)
  assert.equal(writes, 5)
})

test("持续模式审查连续无进展会熔断并暂停", async (t) => {
  let reviews = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现功能"}'
    if (context.环节 === "实现") return "已实现"
    if (context.环节 === "最终审查") {
      reviews++
      return 'VERDICT {"pass":false,"summary":"仍不符合","issues":["问题未解决"],"instructions":"继续修复"}'
    }
    return context.环节 + "完成"
  })
  await f.act("saveControls", {
    settings: { reviewer: true, reviewRounds: 1, persistent: true },
    revision: f.flow().revision,
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(reviews, 3)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_stalled")
  assert.match(state.detail.pause?.title || "", /连续无进展/)
})

test("持续模式自动纠正普通 ASK 并继续规划", async (t) => {
  let plans = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") {
      plans++
      return plans === 1
        ? 'ASK {"questions":[{"id":"q1","question":"选择样式？","why":"不确定","options":[{"label":"A","detail":"a"},{"label":"B","detail":"b"}]}]}'
        : 'TASK {"to":"开发0","text":"实现"}'
    }
    return context.环节 + "完成"
  })
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(plans, 2)
  const state = (await f.act("state")) as any
  assert.ok(!state.detail.clarification)
  assert.match(f.calls[1].context.分工纠正 || "", /持续模式禁止/)
  assert.ok(state.detail.messages.some((m: any) => m.text.includes("持续模式自动处理")))
})

test("持续模式申报文件缺失会自动要求原岗位修正并重试", async (t) => {
  let attempts = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      attempts++
      if (attempts === 1) return '说明\nFILES ["missing.txt"]'
      writeFileSync(join(f.project, "missing.txt"), "done")
      return '已创建文件\nFILES ["missing.txt"]'
    }
    return context.环节 + "完成"
  })
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(attempts, 2)
  const second = f.calls.filter((call) => call.context.环节 === "实现")[1]
  assert.match(second.context.人工意见 || "", /未找到申报文件/)
})

test("持续模式对瞬时错误自动退避重试，永久错误立即暂停", async (t) => {
  let work = 0
  const f = await setup(
    t,
    team(1),
    async ({ context }) => {
      if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
      if (context.环节 === "实现") {
        work++
        if (work === 1) throw Error("网络连接中断 timeout，平台额度临时受限")
        return "完成"
      }
      return context.环节 + "完成"
    },
    { persistentDelayMs: 20 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  const end = Date.now() + 5000
  while (Date.now() < end && f.run()?.state !== "waiting_decision") await delay(20)
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(work, 2)
  const state = (await f.act("state")) as any
  assert.ok(state.detail.messages.some((m: any) => m.text.includes("自动恢复")))

  let calls = 0
  const p = await setup(
    t,
    team(1),
    async ({ context }) => {
      if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
      if (context.环节 === "实现") {
        calls++
        throw Error("API Key 无效，认证失败")
      }
      return context.环节 + "完成"
    },
    { persistentDelayMs: 20 },
  )
  await p.act("saveControls", { settings: { persistent: true }, revision: p.flow().revision })
  await p.start()
  await p.idle()
  await delay(100)
  assert.equal(p.run()?.state, "paused")
  assert.equal(calls, 1)
  const pstate = (await p.act("state")) as any
  assert.equal(pstate.detail.pause?.kind, "call_failed")
  assert.equal(p.calls.length, 2)
})

test("持续模式重启后不会因 timeout_recovery 自动续跑", async (t) => {
  const f = await setup(t, team(1), async ({ context }) =>
    context.环节 === "规划" ? 'TASK {"to":"开发0","text":"实现"}' : "完成",
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  const run = f.run()!
  const before = f.calls.length
  f.app.store.run("UPDATE runs SET state='paused' WHERE id=?", run.id)
  f.app.store.run("INSERT OR REPLACE INTO timeout_recovery(run) VALUES(?)", run.id)
  await f.reopen()
  await delay(50)
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, before)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "restart")
  assert.ok(state.detail.messages.some((m: any) => m.text.includes("持续模式在应用重启后已暂停")))

  const g = await setup(t, team(1), async ({ context }) =>
    context.环节 === "规划" ? 'TASK {"to":"开发0","text":"实现"}' : "完成",
  )
  await g.act("saveControls", { settings: { persistent: true }, revision: g.flow().revision })
  await g.start()
  await g.idle()
  const stale = g.run()!
  const calls = g.calls.length
  g.app.store.run("UPDATE runs SET state='running' WHERE id=?", stale.id)
  await g.reopen()
  await delay(50)
  assert.equal(g.run()?.state, "paused")
  assert.equal(g.calls.length, calls)
  const gstate = (await g.act("state")) as any
  assert.equal(gstate.detail.pause?.kind, "restart")
  assert.match(gstate.detail.pause?.detail || "", /持续模式不会在重启后自动续跑/)
  assert.ok(gstate.detail.messages.some((m: any) => m.text.includes("持续模式在应用重启后已暂停")))
})

test("持续模式暂停后迟到的执行结果不会写入流程，恢复后会重新执行", async (t) => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let attempts = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      attempts++
      if (attempts === 1) {
        await gate
        return "迟到交付"
      }
      return "第二次交付"
    }
    return context.环节 + "完成"
  })
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  for (let i = 0; i < 200 && !f.calls.some((call) => call.context.环节 === "实现"); i++) await delay(10)
  await f.act("pause")
  release()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.deepEqual(f.flow().results.map((row) => row.idx), [0])
  await f.act("resume")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(attempts, 2)
  assert.equal(f.flow().results.find((row) => row.idx === 1)?.body, "第二次交付")
})

test("持续模式仍受显式调用上限约束且不会自动恢复", async (t) => {
  const f = await setup(
    t,
    team(1),
    async ({ context }) => (context.环节 === "规划" ? 'TASK {"to":"开发0","text":"实现"}' : "完成"),
    { persistentDelayMs: 20 },
  )
  await f.act("saveControls", { settings: { persistent: true, calls: 1 }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  await delay(80)
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.calls.length, 1)
  let state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "budget")
  await f.act("saveControls", { settings: { persistent: true, calls: 10 }, revision: f.flow().revision })
  await f.act("resume")
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
})

test("持续模式第 21 次自动恢复前暂停且恢复计数保持 20", async (t) => {
  let plans = 0
  let project = ""
  const f = await setup(
    t,
    team(1),
    async ({ context }) => {
      if (context.环节 === "规划") {
        plans++
        writeFileSync(join(project, "tick.txt"), "x".repeat(plans))
        return 'ASK {"questions":[{"id":"q1","question":"选择样式？","why":"不确定","options":[{"label":"A","detail":"a"},{"label":"B","detail":"b"}]}]}'
      }
      return "完成"
    },
    { persistentDelayMs: 20 },
  )
  project = f.project
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(plans, 21)
  assert.equal(f.run()?.persistentRecoveries, 20)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.detail || "", /20/)
})

test("持续模式手动暂停会取消待执行的瞬时错误恢复定时器", async (t) => {
  let work = 0
  const f = await setup(
    t,
    team(1),
    async ({ context }) => {
      if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
      if (context.环节 === "实现") {
        work++
        throw Error("网络连接中断 timeout")
      }
      return context.环节 + "完成"
    },
    { persistentDelayMs: 150 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  await f.act("pause")
  await delay(250)
  assert.equal(work, 1)
  assert.equal(f.run()?.state, "paused")
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "manual")
})

test("持续模式取消后会取消待执行的瞬时错误恢复定时器", async (t) => {
  let work = 0
  const f = await setup(
    t,
    team(1),
    async ({ context }) => {
      if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
      if (context.环节 === "实现") {
        work++
        throw Error("网络连接中断 timeout")
      }
      return context.环节 + "完成"
    },
    { persistentDelayMs: 120 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  await f.act("cancel")
  await delay(250)
  assert.equal(work, 1)
  assert.equal(f.app.store.get<{ state: string }>("SELECT state FROM runs ORDER BY rowid DESC LIMIT 1")?.state, "cancelled")
})

test("持续模式交替错误类型且文件无变化时同样触发无进展熔断", async (t) => {
  let plans = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 !== "规划") return "完成"
    plans++
    if (plans === 1 || plans === 3)
      return 'ASK {"questions":[{"id":"q1","question":"选择样式？","why":"不确定","options":[{"label":"A","detail":"a"},{"label":"B","detail":"b"}]}]}'
    return 'TASK {"to":"开发0"}'
  })
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(plans, 3)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_stalled")
})

test("持续模式在没有 Git 基线的项目里仍会纠正缺失的申报文件", async (t) => {
  let attempts = 0
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      attempts++
      if (attempts === 1) return '文件还没写\nFILES ["missing.txt"]'
      writeFileSync(join(f.project, "missing.txt"), "done")
      return '已创建文件\nFILES ["missing.txt"]'
    }
    return context.环节 + "完成"
  })
  mkdirSync(f.project, { recursive: true })
  writeFileSync(join(f.project, ".git"), "gitdir: nowhere\n")
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(attempts, 2)
  const second = f.calls.filter((call) => call.context.环节 === "实现")[1]
  assert.match(second.context.人工意见 || "", /未找到申报文件/)
})

test("申报已存在的证据目录不误判缺失，目录不计入文件差异但仍正常进入验收", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      const before = join(f.project, "docs", "evidence", "map-visual", "before")
      const after = join(f.project, "docs", "evidence", "map-visual", "after")
      mkdirSync(before, { recursive: true })
      mkdirSync(after, { recursive: true })
      writeFileSync(join(before, "map-before.png"), Buffer.alloc(24, 1))
      writeFileSync(join(after, "map-after.png"), Buffer.alloc(24, 2))
      return '完成\nFILES ["docs/evidence/map-visual/before", "docs/evidence/map-visual/after"]'
    }
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.flow().idx, 2)
  assert.equal(((await f.act("state")) as any).detail.pause ?? null, null)
  const result = f.flow().results.find((row) => row.idx === 1)!
  assert.match(String(result.body), /已记录目录申报 2 项/)
})

test("目录申报与缺失文件同时出现时仍暂停并指出缺失文件，存在的目录不再误报", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      mkdirSync(join(f.project, "docs", "evidence", "before"), { recursive: true })
      writeFileSync(join(f.project, "docs", "evidence", "before", "a.png"), Buffer.alloc(8))
      return '完成\nFILES ["docs/evidence/before", "docs/evidence/before/missing.json"]'
    }
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  const state = (await f.act("state")) as any
  assert.equal(state.detail.run?.state, "paused")
  assert.equal(state.detail.pause?.kind, "missing_files")
  assert.match(state.detail.pause?.detail || "", /docs\/evidence\/before\/missing\.json/)
  assert.doesNotMatch(state.detail.pause?.detail || "", /docs\/evidence\/before(?:、|$)/)
})

test("工作区内嵌套项目根下的申报文件按嵌套根解析而不误判缺失", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      const nested = join(f.project, "Dormitory1406")
      mkdirSync(join(nested, "docs", "reports"), { recursive: true })
      mkdirSync(join(nested, "tools", "audit"), { recursive: true })
      writeFileSync(join(nested, "project.godot"), "config_version=5\n")
      writeFileSync(join(nested, "docs", "reports", "round-v14-baseline.md"), "baseline")
      writeFileSync(join(nested, "tools", "audit", "bathroom_wall_affine_audit.gd"), "extends SceneTree\n")
      return '完成\nFILES ["docs/reports/round-v14-baseline.md", "tools/audit/bathroom_wall_affine_audit.gd"]'
    }
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.flow().idx, 2)
  assert.equal(((await f.act("state")) as any).detail.pause ?? null, null)
})

test("嵌套目录缺少项目根标记时同名申报文件仍判缺失", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      mkdirSync(join(f.project, "plain", "docs", "reports"), { recursive: true })
      writeFileSync(join(f.project, "plain", "docs", "reports", "round-v14-baseline.md"), "baseline")
      return '完成\nFILES ["docs/reports/round-v14-baseline.md"]'
    }
    return context.环节 + "完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "missing_files")
  assert.match(state.detail.pause?.detail || "", /round-v14-baseline\.md/)
})

test("工作区内的嵌套 Git 项目根参与申报文件的差异基线采集", async (t) => {
  const f = await setup(t, team(1), async ({ context }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    if (context.环节 === "实现") {
      writeFileSync(join(f.project, "Dormitory1406", "tracked.txt"), "changed\n")
      return '完成改动\nFILES ["tracked.txt"]'
    }
    return context.环节 + "完成"
  })
  const repo = join(f.project, "Dormitory1406")
  mkdirSync(repo, { recursive: true })
  writeFileSync(join(repo, "tracked.txt"), "base\n")
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repo, windowsHide: true, stdio: "pipe" },
    )
  git("init", "-q")
  git("add", "tracked.txt")
  git("commit", "-qm", "base")
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.equal(f.flow().idx, 2)
  const result = f.flow().results.find((r: any) => r.idx === 1 && r.body.includes("完成改动"))
  assert.ok(result?.artifact)
  const member = f.flow().seats.find((x) => x.sid === "dev0")!.member
  const artifact = f.app.service.readArtifact({ artifactId: result!.artifact, memberId: member })
  assert.match(artifact.text, /-base\n\+changed/)
})

test("非持续模式超时自动恢复后再次触发预算暂停时保留新暂停原因", async (t) => {
  const spec = team(1)
  spec.steps = [spec.steps[1]]
  let fail = true
  const f = await setup(t, spec, async () => {
    if (fail) {
      fail = false
      throw new TurnTimeoutError(30)
    }
    return "已完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  f.app.store.run("UPDATE runs SET max_auto_wakes=used_wakes WHERE id=?", f.run()!.id)
  await f.reopen()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "wake_budget")
  assert.equal(state.detail.messages.some((m: any) => m.text.includes("自动恢复流程")), false)
})

test("普通模式并行超时后迟到的普通失败不会删除超时自动恢复标记", async (t) => {
  let timedOut = false
  let failed = false
  const spec = team(2)
  spec.steps = [spec.steps[1]]
  const f = await setup(t, spec, async ({ context }) => {
    if (context.环节 !== "实现") return "完成"
    if (context.会话 === "开发1" && !timedOut) {
      timedOut = true
      throw new TurnTimeoutError(30)
    }
    if (context.会话 === "开发0" && !failed) {
      failed = true
      await delay(60)
      throw Error("认证失败，请检查此工具的登录状态或模型配置")
    }
    return "已完成"
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.ok(f.app.store.get("SELECT 1 FROM timeout_recovery WHERE run=?", f.run()!.id))
  await f.reopen()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  assert.ok(f.flow().results.some((row) => row.idx === 0 && row.body.includes("已完成")))
})

test("持续模式并行瞬时失败后遇到永久失败会取消自动恢复并保持暂停", async (t) => {
  const spec = team(2)
  spec.steps = [spec.steps[1]]
  let calls = 0
  const f = await setup(
    t,
    spec,
    async ({ context }) => {
      if (context.环节 !== "实现") return "完成"
      calls++
      if (context.会话 === "开发0") throw Error("网络连接中断 timeout")
      await delay(30)
      throw Error("认证失败，请检查此工具的登录状态或模型配置")
    },
    { persistentDelayMs: 80 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "call_failed")
  assert.match(state.detail.pause?.detail || "", /认证失败/)
  assert.equal(f.run()?.persistentRecoveries, 0)
  const before = calls
  await delay(150)
  assert.equal(f.run()?.state, "paused")
  assert.equal(calls, before)
  const messages = (await f.act("state") as any).detail.messages
  assert.ok(messages.some((m: any) => m.text.includes("不会自动恢复")))
})

test("持续模式截止时间定时器会取消在途调用并暂停", async (t) => {
  let entered!: () => void
  const running = new Promise<void>((resolve) => (entered = resolve))
  let aborted = false
  const f = await setup(t, team(1), async ({ context, input }) => {
    if (context.环节 === "规划") return 'TASK {"to":"开发0","text":"实现"}'
    entered()
    await new Promise<void>((resolve) => {
      if (input.signal?.aborted) return resolve()
      input.signal?.addEventListener(
        "abort",
        () => {
          aborted = true
          resolve()
        },
        { once: true },
      )
    })
    throw Error("aborted")
  })
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await running
  const run = f.run()!
  const roomId = f.app.service.listRooms()[0].id
  f.app.store.run("UPDATE runs SET persistent_deadline_at=? WHERE id=?", Date.now() + 80, run.id)
  ;(f.app as any).armPersistentDeadline(roomId)
  const end = Date.now() + 3000
  while (Date.now() < end && f.run()?.state !== "paused") await delay(20)
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(aborted, true)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.title || "", /最长运行时间/)
  assert.match(state.detail.pause?.detail || "", /取消在途调用|正在进行的调用已取消/)
  assert.equal(f.calls.length, 2)
})

test("持续模式无进展熔断后遗留的超时恢复标记不会在重启时覆盖暂停原因", async (t) => {
  const spec = team(1)
  spec.steps = [spec.steps[1]]
  const f = await setup(
    t,
    spec,
    async () => {
      throw new TurnTimeoutError(30)
    },
    { persistentDelayMs: 20 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  for (let i = 0; i < 300; i++) {
    const kind = ((await f.act("state")) as any).detail.pause?.kind
    if (kind === "persistent_stalled") break
    await delay(20)
  }
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(f.app.store.get("SELECT 1 FROM timeout_recovery WHERE run=?", f.run()!.id), undefined)
  let state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_stalled")
  await f.reopen()
  await f.idle()
  state = (await f.act("state")) as any
  assert.equal(f.run()?.state, "paused")
  assert.equal(state.detail.pause?.kind, "persistent_stalled")
  assert.notEqual(state.detail.pause?.title, "应用重启后已暂停")
})

test("持续模式并行任务在暂停后到达截止时间仍会取消在途调用并暂停", async (t) => {
  let aborted = false
  let entered!: () => void
  const running = new Promise<void>((resolve) => (entered = resolve))
  const spec = team(2)
  spec.steps = [spec.steps[1]]
  const f = await setup(
    t,
    spec,
    async ({ context, input }) => {
      if (context.会话 === "开发0") throw Error("网络连接中断 timeout")
      entered()
      await new Promise<void>((resolve) => {
        if (input.signal?.aborted) return resolve()
        input.signal?.addEventListener(
          "abort",
          () => {
            aborted = true
            resolve()
          },
          { once: true },
        )
      })
      throw Error("aborted")
    },
    { persistentDelayMs: 5000 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await running
  for (let i = 0; i < 100 && f.run()?.state !== "paused"; i++) await delay(10)
  assert.equal(f.run()?.state, "paused")
  const run = f.run()!
  const roomId = f.app.service.listRooms()[0].id
  f.app.store.run("UPDATE runs SET persistent_deadline_at=? WHERE id=?", Date.now() + 60, run.id)
  ;(f.app as any).armPersistentDeadline(roomId)
  const end = Date.now() + 3000
  while (Date.now() < end && !aborted) await delay(20)
  await f.idle()
  assert.equal(aborted, true)
  const state = (await f.act("state")) as any
  assert.equal(f.run()?.state, "paused")
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.title || "", /最长运行时间/)
  assert.equal(f.run()?.persistentRecoveries, 0)
})

test("持续模式在人工确认门等待到期时会暂停并要求重新开始", async (t) => {
  const spec = team(1)
  spec.steps = [spec.steps[1], spec.steps[2]]
  const f = await setup(t, spec, async () => "已完成")
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "waiting_decision")
  const run = f.run()!
  const roomId = f.app.service.listRooms()[0].id
  f.app.store.run("UPDATE runs SET persistent_deadline_at=? WHERE id=?", Date.now() + 60, run.id)
  ;(f.app as any).armPersistentDeadline(roomId)
  const end = Date.now() + 3000
  while (Date.now() < end && f.run()?.state !== "paused") await delay(20)
  assert.equal(f.run()?.state, "paused")
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.title || "", /最长运行时间/)
})

test("最终审查官空回复按审查回退处理并计入持续模式无进展熔断", async (t) => {
  const spec = team(1)
  spec.steps = [
    { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    { id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" },
  ]
  let reviews = 0
  const f = await setup(
    t,
    spec,
    async ({ context }) => {
      if (context.环节 === "制定方案") return '共享约定\nTASK {"to":"开发0","text":"实现玩法"}'
      if (context.环节 === "最终审查") {
        reviews++
        return ""
      }
      return context.环节 + "完成"
    },
    { persistentDelayMs: 20 },
  )
  await f.act("saveControls", { settings: { reviewer: true, reviewRounds: 1, persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(reviews, 3)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_stalled")
  assert.doesNotMatch(state.detail.pause?.detail || "", /回写房间/)
})

test("瞬时可重试错误的暂停分类不会被成员名中的永久关键词污染", async (t) => {
  const spec = team(1)
  spec.sessions[0].name = "认证助手"
  spec.steps = [spec.steps[1]]
  const f = await setup(
    t,
    spec,
    async () => {
      throw Error("网络连接中断 timeout")
    },
    { persistentDelayMs: 5000 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  await f.reopen()
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "restart")
  assert.ok(state.detail.messages.some((m: any) => m.text.includes("持续模式在应用重启后已暂停")))
})

test("非持续模式迟到的缺失文件回复不会覆盖已有的超时暂停", async (t) => {
  const spec = team(2)
  spec.steps = [spec.steps[1]]
  const f = await setup(t, spec, async ({ context }) => {
    if (context.会话 === "开发0") {
      await delay(60)
      return '说明\nFILES ["missing.txt"]'
    }
    throw new TurnTimeoutError(30)
  })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "timeout")
  assert.ok(f.app.store.get("SELECT 1 FROM timeout_recovery WHERE run=?", f.run()!.id))
})

test("持续模式文件指纹不可读时跳过无进展熔断并仍受自动恢复上限约束", async (t) => {
  let plans = 0
  const f = await setup(
    t,
    team(1),
    async ({ context }) => {
      if (context.环节 !== "规划") return "完成"
      plans++
      if (plans === 1) rmSync(f.project, { recursive: true, force: true })
      return 'ASK {"questions":[{"id":"q1","question":"选择样式？","why":"不确定","options":[{"label":"A","detail":"a"},{"label":"B","detail":"b"}]}]}'
    },
    { persistentDelayMs: 5 },
  )
  await f.act("saveControls", { settings: { persistent: true }, revision: f.flow().revision })
  await f.start()
  await f.idle()
  assert.equal(f.run()?.state, "paused")
  assert.equal(plans, 21)
  assert.equal(f.run()?.persistentRecoveries, 20)
  const state = (await f.act("state")) as any
  assert.equal(state.detail.pause?.kind, "persistent_limit")
  assert.match(state.detail.pause?.detail || "", /20/)
})

test("旧版超时恢复触发器在重新打开数据库后升级为新语义", async (t) => {
  const f = await setup(t, team(1), async ({ context }) =>
    context.环节 === "规划" ? 'TASK {"to":"开发0","text":"实现"}' : "完成",
  )
  f.app.store.exec(`
    DROP TRIGGER IF EXISTS clear_timeout_recovery;
    CREATE TRIGGER clear_timeout_recovery AFTER UPDATE OF state ON runs
    BEGIN DELETE FROM timeout_recovery WHERE run=NEW.id; END;
  `)
  await f.reopen()
  const sql = f.app.store.get<{ sql: string }>(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='clear_timeout_recovery'",
  )?.sql
  assert.match(sql || "", /WHEN\s+OLD\.state\s*=\s*'paused'\s+AND\s+NEW\.state\s*<>\s*'paused'/i)
})
