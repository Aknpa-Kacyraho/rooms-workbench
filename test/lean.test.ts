import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { tmpdir } from "./temp.ts"
import { Workbench } from "../src/workbench.ts"
import type { CliInput } from "../src/cli.ts"

const seats = [-1, 0, 1, 1, 2, 2, 1, 1, 1].map((parent, i) => ({
  parent,
  name: "成员" + i,
  job: i ? "开发" + i : "主策",
  duty: "职责" + i,
  runtime: i ? "opencode" : "codex",
  model: i ? "deepseek/deepseek-flash" : "gpt-5.4",
  effort: i ? "low" : "high",
}))

test("主策一次拆分，八个独立会话，逐层汇总，隔离评议与单岗返工", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lean-"))
  const project = join(dir, "work")
  execFileSync("git", ["init", "-q", project], { windowsHide: true })
  const calls: CliInput[] = []
  const app = await Workbench.open(dir, project, async (input) => {
    const n = calls.push(input)
    const session = input.session || "session-" + n
    if (input.briefOnly)
      return { session, text: input.runtime === "codex" ? "建议验收" : "小组汇报" + n + " 验证通过。" }
    const msg = JSON.parse(input.prompt.split("\n")[1])
    const marker = input.prompt.match(/ROOMS\/dlv_\w+/)![0]
    const actions = msg.workers
      ? [
          { op: "plan", criteria: ["功能有效"] },
          ...msg.workers.map((w: { id: string; job: string }) => ({
            op: "assign",
            to: w.id,
            text: "独立工作" + w.job,
            criteria: ["通过自测"],
            scope: [w.job + ".ts"],
          })),
        ]
      : [
          {
            op: "report",
            task: msg.task,
            type: "completed",
            text: "交付" + n,
            checks: "验证通过",
            risks: "无",
            files: [msg.scope[0]],
          },
        ]
    if (msg.task) writeFileSync(join(project, msg.scope[0]), "const privateSource=" + n + "\n")
    return { session, text: "已处理\n" + marker + "\n" + JSON.stringify(actions) }
  })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const s = app.service
  const p = { op: "create", name: "多层", lean: true, leader: 0, directory: project, roster: seats }
  const before = s.listRooms().length
  await assert.rejects(app.action({ ...p, roster: seats.map((m, i) => (i === 1 ? { ...m, parent: 2 } : m)) }), /成环/)
  assert.equal(s.listRooms().length, before)
  const created = await app.action(p)
  if (!("detail" in created)) throw Error()
  const room = created.detail.room.id
  const act = (op: string, params = {}) => app.action({ room, op, ...params })
  const idle = async () => {
    for (let i = 0; i < 30 && app.jobs.size; i++) await Promise.all([...app.jobs.values()].map((j) => j.done))
    assert.equal(app.jobs.size, 0)
  }
  const card = () => s.listDecisions({ roomId: room, state: "pending" })[0]
  const chief = () => calls.filter((c) => c.runtime === "codex")
  const digests = () => calls.filter((c) => c.runtime === "opencode" && c.briefOnly)
  await act("stage", { goal: "实现八项功能" })
  await idle()
  assert.equal(chief().length, 1)
  assert.equal(chief()[0].effort, "high")
  assert.equal(
    calls.filter((c) => !c.briefOnly && c.runtime === "opencode" && !c.session && c.effort === "low").length,
    8,
  )
  assert.equal(
    digests().length,
    2,
    s
      .listMessages(room)
      .map((m) => m.text)
      .join("\n"),
  )
  assert.match(digests()[1].prompt, /小组汇报/)
  assert.ok(digests().every((c) => !c.session && !c.prompt.includes("privateSource") && c.cwd !== project))
  assert.equal(s.listArtifacts(room).length, 8)
  assert.ok(card().summary.includes("小组汇报"))
  assert.equal(card().taskIds.length, 8)
  const first = card().id
  await act("brief", { decision: first })
  await idle()
  assert.equal(chief().length, 2)
  assert.ok(chief()[1].briefOnly && !chief()[1].session && !chief()[1].prompt.includes("privateSource"))
  await assert.rejects(act("brief", { decision: first }), /已评议/)
  const worker = s.listMembers(room).find((m) => m.name === "成员8")!
  const task = s.listTasks(room).find((t) => t.assignedToMemberId === worker.id)!
  await act("resolve", { decision: first, option: "rework", task: task.id, note: "补充边界测试" })
  await idle()
  assert.equal(calls.filter((c) => c.prompt.includes("补充边界测试") && c.session).length, 1)
  assert.equal(digests().length, 3)
  assert.equal(chief().length, 2)
  assert.notEqual(card().id, first)
  await act("resolve", { decision: card().id, option: "accept" })
  await idle()
  assert.ok(s.listTasks(room).every((t) => t.state === "done"))
  assert.equal(chief().length, 2)
})

test("同目录的两个 Harness 会话各自续接，切换模型仅作用于目标，冲突时整批回滚", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "models-"))
  const project = join(dir, "project")
  const calls: CliInput[] = []
  const execute = async (input: CliInput) => {
    calls.push(input)
    return { session: input.session || "independent-" + calls.length, text: "已处理" }
  }
  let app = await Workbench.open(dir, project, execute)
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const result = await app.action({
    op: "create",
    name: "会话",
    directory: project,
    team: ["codex", "deepseek-harness"],
  })
  if (!("detail" in result)) throw Error()
  const room = result.detail.room.id
  const act = (op: string, p = {}) => app.action({ op, room, ...p })
  await act("add", {
    name: "测试",
    runtime: "deepseek-harness",
    model: "deepseek-flash",
    effort: "low",
    job: "测试",
    login: true,
  })
  const [chief, a, b] = app.service.listMembers(room)
  const send = async (target: string) => {
    await act("send", { target, text: "请回答" })
    await Promise.all([...app.jobs.values()].map((j) => j.done))
  }
  await send(a.id)
  await send(b.id)
  await act("enableLean", { member: chief.id })
  const update = { member: a.id, previousModel: "", previousEffort: "", model: "deepseek-v4-pro", effort: "high" }
  await assert.rejects(act("models", { updates: [update, { ...update, member: b.id }] }), /变化/)
  await act("models", { updates: [update] })
  await app.close()
  app = await Workbench.open(dir, project, execute)
  await send(a.id)
  await send(b.id)
  assert.deepEqual(
    calls.slice(2).map((c) => [c.session, c.model, c.effort, c.login]),
    [
      ["independent-1", "deepseek-v4-pro", "high", false],
      ["independent-2", "deepseek-flash", "low", true],
    ],
  )
  assert.equal(app.snapshot(room).detail.lean, true)
  const preserved = app.snapshot(room).detail.members.find((m) => m.id === b.id)!
  assert.equal(preserved.job, "测试")
  assert.equal(preserved.supervisor, chief.id)
})
