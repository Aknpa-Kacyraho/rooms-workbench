import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "./temp.ts"
import { setTimeout as wait } from "node:timers/promises"
import { Workbench } from "../src/workbench.ts"
import { Stream, argsFor, type CliInput, type runCli } from "../src/cli.ts"

const team = ["opencode", "codex", "deepseek-harness"]
async function setup(execute: typeof runCli, leader = "", retryDelays?: number[]) {
  const dir = mkdtempSync(join(tmpdir(), "rooms-test-"))
  const app = retryDelays
    ? await Workbench.open(dir, join(dir, "work"), execute, retryDelays)
    : await Workbench.open(dir, join(dir, "work"), execute)
  const created = await app.action({ op: "create", name: "协作", team, leader, directory: dir })
  if (!("detail" in created)) throw Error("创建失败")
  const room = created.detail.room.id
  const act = (op: string, p = {}) => app.action({ op, room, ...p })
  const idle = async () => {
    for (let i = 0; i < 30 && app.jobs.size; i++) await Promise.all([...app.jobs.values()].map((j) => j.done))
    assert.equal(app.jobs.size, 0)
  }
  return {
    app,
    s: app.service,
    room,
    act,
    idle,
    members: app.service.listMembers(room),
    async close() {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
function reply(input: CliInput, actions: unknown[]) {
  const token = input.prompt.match(/ROOMS\/dlv_\w+/)![0]
  return { session: input.runtime + "-session", text: "已处理\n" + token + "\n" + JSON.stringify(actions) }
}
test("不同工具并行，同一会话串行续接；仅记录不进上下文，定向回复只发给所选成员", async () => {
  const calls: CliInput[] = []
  let active = 0,
    peak = 0
  const t = await setup(async (input) => {
    peak = Math.max(peak, ++active)
    calls.push(input)
    await wait(20)
    active--
    return { text: "答复", session: "native-session" }
  })
  try {
    const [first] = t.members
    await t.act("send", { text: "不要转发", target: "note" })
    await t.act("send", { text: "一", target: "all" })
    await t.act("send", { text: "二", target: first.id })
    await t.idle()
    assert.equal(peak, 3)
    assert.equal(calls.length, 4)
    assert.equal(calls[3].session, "native-session")
    assert.equal(calls[3].runtime, first.agent.runtime)
    assert.ok(calls.every((c) => !c.prompt.includes("不要转发")))
    assert.ok(t.s.listDeliveries(t.room).every((d) => d.state === "delivered"))
    assert.equal(t.s.listMessages(t.room).length, 7)
  } finally {
    await t.close()
  }
})
test("管理者规划、两个异构执行者汇报、审核、验收等待本人确认", async () => {
  const t = await setup(async (input) => {
    const info = JSON.parse(input.prompt.split("\n")[1])
    if (input.runtime !== "codex")
      return reply(input, [{ op: "report", task: info.tasks[0].id, type: "completed", text: "变更已验证" }])
    if (info.stage.state === "planning")
      return reply(input, [
        { op: "plan", criteria: ["集成验证"] },
        ...info.members
          .filter((m: any) => m.role === "worker")
          .map((m: any) => ({ op: "assign", to: m.id, text: "执行验证" })),
      ])
    const ready = info.tasks.filter((x: any) => x.state === "review")
    if (ready.length)
      return reply(
        input,
        ready.map((t: any) => ({ op: "review", task: t.id, decision: "approve", text: "检查通过" })),
      )
    if (info.tasks.every((x: any) => x.state === "done"))
      return reply(input, [
        {
          op: "check",
          revision: info.stage.revision,
          verdict: "pass",
          text: "全部通过",
          results: [{ criterionId: "c1", result: "pass", evidenceRefs: [info.tasks[0].id], explanation: "验证通过" }],
        },
      ])
    return { session: "codex-session", text: "等待成员" }
  }, "codex")
  try {
    await t.act("stage", { goal: "共同完成" })
    await t.idle()
    assert.deepEqual(
      t.s.listTasks(t.room).map((t) => t.state),
      ["done", "done"],
    )
    assert.equal(t.s.getActiveStage(t.room)?.state, "awaiting_acceptance")
    const decision = t.s.listPendingDecisions()[0]
    await t.act("resolve", { decision: decision.id, option: "accept" })
    assert.equal(t.s.listStages(t.room)[0].state, "accepted")
    assert.equal(t.app.jobs.size, 0)
  } finally {
    await t.close()
  }
})
test("拒绝成员伪造人类决策、管理操作和广播；跨工具转交可以续接", async () => {
  let target = ""
  const t = await setup(async (input) => {
    if (input.runtime === "codex") return reply(input, [{ op: "send", to: target, text: "请复核" }])
    return reply(input, [
      { op: "assign", to: target, text: "越权操作" },
      { op: "resolve" },
      { op: "send", to: "all", text: "越权广播" },
    ])
  }, "deepseek-harness")
  try {
    target = t.members[0].id
    await t.act("send", { text: "开始", target: t.members[1].id })
    await t.idle()
    assert.equal(t.s.listDeliveries(t.room).length, 2)
    assert.equal(t.s.listTasks(t.room).length, 0)
    assert.ok(t.s.listMessages(t.room).some((m) => m.senderKind === "system" && m.text.includes("中止")))
  } finally {
    await t.close()
  }
})
test("归档撤销排队投递和运行中的迟到回复，重开不自动执行", async () => {
  let done!: () => void, started!: () => void
  const began = new Promise<void>((r) => {
    started = r
  })
  const release = new Promise<void>((r) => {
    done = r
  })
  const t = await setup(async () => {
    started()
    await release
    return { session: "stale", text: "迟到" }
  })
  try {
    await t.act("send", { target: t.members[0].id, text: "启动" })
    await began
    await t.act("send", { target: t.members[0].id, text: "排队" })
    await t.act("archive")
    await t.act("restore")
    done()
    await t.idle()
    assert.equal(t.s.listMessages(t.room).length, 2)
    assert.ok(t.s.listDeliveries(t.room).every((d) => d.state === "cancelled"))
  } finally {
    done()
    await t.close()
  }
})
test("命令参数不接收提示词，过滤推理和工具输出，DeepSeek 必须收到 completed", () => {
  const input: CliInput = {
    runtime: "codex",
    prompt: "& echo 1",
    preview: () => {},
    signal: new AbortController().signal,
    cwd: process.cwd(),
  }
  assert.ok(!argsFor(input).includes(input.prompt))
  assert.throws(() => argsFor({ ...input, session: "abc&echo" }))
  const stream = new Stream()
  stream.read("codex", JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "不可见" } }))
  stream.read("opencode", JSON.stringify({ type: "tool_use", part: { text: "不可见" } }))
  assert.equal(stream.text, "")
  stream.read(
    "deepseek-harness",
    JSON.stringify({ type: "final", sessionId: "ds", text: "未完成", reason: { kind: "error" } }),
  )
  assert.equal(stream.done, false)
})
test("重启后使用已保存的原生会话，投递失败不吞掉队列后续消息", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rooms-resume-"))
  const work = join(dir, "work")
  let app = await Workbench.open(dir, work, async () => ({ text: "首次", session: "first-session" }))
  try {
    const created = await app.action({ op: "create", name: "续接", team: ["codex"], directory: work })
    if (!("detail" in created)) throw Error("创建失败")
    const room = created.detail.room.id
    const send = () => app.action({ op: "send", text: "继续", room, target: "all" })
    const settle = () => Promise.all([...app.jobs.values()].map((job) => job.done))
    await send()
    await settle()
    await app.close()
    const calls: string[] = []
    app = await Workbench.open(dir, work, async (input) => {
      calls.push(input.session!)
      if (calls.length === 1) throw Error("模拟连接失败")
      return { text: "已恢复", session: "first-session" }
    })
    await send()
    await send()
    await settle()
    assert.deepEqual(calls, ["first-session", "first-session"])
    assert.equal(app.service.listMessages(room).at(-1)?.text, "已恢复")
    assert.equal(app.service.listDeliveries(room).filter((d) => d.state === "failed").length, 1)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test("限速失败自动退避重试，期间不发送失败提示，恢复后正常回复", async () => {
  let calls = 0
  const t = await setup(
    async () => {
      calls++
      if (calls <= 2) throw Error("请求受限或额度不足，请检查模型账户")
      return { text: "已恢复", session: "retry-session" }
    },
    "",
    [10, 10, 10],
  )
  try {
    await t.act("send", { text: "继续", target: t.members[0].id })
    await t.idle()
    assert.equal(calls, 3)
    const messages = t.s.listMessages(t.room)
    assert.ok(!messages.some((m) => m.senderKind === "system" && m.text.includes("本轮失败")))
    assert.equal(messages.at(-1)?.text, "已恢复")
    assert.equal(t.s.listDeliveries(t.room)[0].state, "delivered")
  } finally {
    await t.close()
  }
})
test("限速自动重试全部失败后才报告一次，不反复提示", async () => {
  let calls = 0
  const t = await setup(
    async () => {
      calls++
      throw Error("请求受限或额度不足，请检查模型账户")
    },
    "",
    [5, 5],
  )
  try {
    await t.act("send", { text: "继续", target: t.members[0].id })
    await t.idle()
    assert.equal(calls, 3)
    const failures = t.s.listMessages(t.room).filter((m) => m.senderKind === "system" && m.text.includes("本轮失败"))
    assert.equal(failures.length, 1)
    assert.match(failures[0].text, /请求受限或额度不足/)
    assert.equal(t.s.listDeliveries(t.room)[0].state, "failed")
  } finally {
    await t.close()
  }
})
test("目录浏览接口只列出子目录并支持无效路径回退到最近存在的上级", async () => {
  const t = await setup(async (input) => ({ text: "答复", session: input.runtime }))
  try {
    mkdirSync(join(t.app.data, "dir-root", "b-child"), { recursive: true })
    mkdirSync(join(t.app.data, "dir-root", "a-child"), { recursive: true })
    writeFileSync(join(t.app.data, "dir-root", "file.txt"), "x")
    const root = join(t.app.data, "dir-root")
    const listed = (await t.app.action({ op: "browseDirectory", room: t.room, path: root })) as any
    assert.equal(listed.path, root)
    assert.deepEqual(
      listed.dirs.map((x: any) => x.name),
      ["a-child", "b-child"],
    )
    assert.equal(listed.parent, t.app.data)
    assert.ok(listed.drives.length >= 1)
    const fallback = (await t.app.action({ op: "browseDirectory", room: t.room, path: join(root, "missing", "sub") })) as any
    assert.equal(fallback.path, root)
    const relative = (await t.app.action({ op: "browseDirectory", room: t.room, path: "not-absolute" })) as any
    assert.ok(relative.path)
    assert.equal(relative.dirs.some((x: any) => x.name === "file.txt"), false)
  } finally {
    await t.close()
  }
})
test("达到工作台唤醒上限时拦截自动转交，手动消息仍可送达", async () => {
  const t = await setup(async (input) => ({ text: "答复", session: input.runtime }))
  try {
    const run = t.s.startRun(t.room, "检查额度", { maxAutoWakes: 1, maxChainWakes: 1 })
    const send = () =>
      t.s.sendMessage({
        roomId: t.room,
        senderKind: "member",
        senderMemberId: t.members[0].id,
        targets: [t.members[1].id],
        text: "需要回复",
      })
    await send()
    await t.idle()
    assert.equal((await send()).deliveries.skipped[0].reason, "automatic_limit")
    await t.act("send", { text: "人工消息", target: t.members[1].id })
    await t.idle()
    assert.equal(t.s.getRun(run.id).usedWakes, 1)
    assert.equal(t.s.listDeliveries(t.room).length, 2)
    await t.act("resume")
    assert.equal(t.s.getRun(run.id).maxAutoWakes, 101)
  } finally {
    await t.close()
  }
})
