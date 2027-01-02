import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, existsSync, writeFileSync, readFileSync, realpathSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import type { CliInput } from "../src/cli.ts"
import type { Blueprint } from "../src/blueprint.ts"
import { Workbench } from "../src/workbench.ts"
import { tmpdir } from "./temp.ts"

async function fixture(t: TestContext, git = false, chained = false, missing = false, nested = false) {
  const root = mkdtempSync(join(tmpdir(), "controls-"))
  const project = join(root, nested ? "workspace" : "project")
  const repository = nested ? join(project, "game") : project
  const calls: CliInput[] = []
  const open = () =>
    Workbench.open(root, project, async (input) => {
      calls.push(input)
      if (chained && input.runtime === "opencode")
        assert.equal(readFileSync(join(input.cwd, "codex.txt"), "utf8"), "codex")
      const file = input.runtime + ".txt"
      if (git && !(missing && input.runtime === "opencode" && calls.filter((c) => c.runtime === "opencode").length === 1))
        writeFileSync(join(input.cwd, file), input.runtime)
      return {
        session: input.session || "sim-" + calls.length,
        text: "自报测试成功" + (missing ? "\nFILES " + JSON.stringify([file]) : ""),
        usage: { input: 7, output: 3, cached: 0 },
      }
    })
  let app = await open()
  t.after(async () => {
    await app.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  if (git) {
    if (nested) mkdirSync(repository, { recursive: true })
    const run = (...args: string[]) =>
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
        { cwd: repository, windowsHide: true, stdio: "pipe" },
      )
    run("init", "-q")
    writeFileSync(
      join(repository, "check.cjs"),
      'const fs=require("node:fs");for(const n of ["opencode","codex"])if(fs.readFileSync(n+".txt","utf8")!==n)process.exit(4);console.log("两份改动均已验证")',
    )
    run("add", "check.cjs")
    run("commit", "-qm", "base")
  }
  const spec: Blueprint = {
    roles: [{ id: "dev", name: "研发", department: "", duty: "测试", parent: null }],
    profiles: [
      { id: "cx", runtime: "codex", model: "", effort: "" },
      { id: "oc", runtime: "opencode", model: "", effort: "" },
    ],
    sessions: [
      { id: "one", name: "甲", role: "dev", profile: "cx" },
      { id: "two", name: "乙", role: "dev", profile: "oc" },
    ],
    steps: [
      { id: "work", name: "执行", roles: ["dev"], kind: "work", input: "goal", instruction: "" },
      { id: "gate", name: "验收", roles: [], kind: "gate", input: "previous", instruction: "" },
    ],
  }
  if (chained) {
    spec.roles.push({ ...spec.roles[0], id: "next", name: "联调" })
    spec.sessions[1].role = "next"
    spec.steps.splice(1, 0, { ...spec.steps[0], id: "integration", name: "联调", roles: ["next"], dependsOn: ["work"] })
  }
  const created = await app.action({ op: "createFlow", name: "控制测试", directory: project, spec })
  if (!("detail" in created)) throw Error("创建房间失败")
  const id = created.detail.room.id
  const act = (op: string, p = {}) => app.action({ op, room: id, ...p })
  const detail = () => app.snapshot(id).detail
  const cx = detail().flow!.seats.find((x) => x.sid === "one")!.member
  const oc = detail().flow!.seats.find((x) => x.sid === "two")!.member
  const save = (settings: object) => act("saveControls", { settings, revision: detail().flow!.revision })
  const gate = () => ({ run: detail().run!.id, version: detail().flow!.version })
  const drain = async () => {
    for (let n = 0; n < 20 && app.jobs.size; n++) await Promise.all([...app.jobs.values()].map((job) => job.done))
    assert.equal(app.jobs.size, 0)
  }
  const start = async () => {
    await act("startFlow", { goal: "提交交付", revision: detail().flow!.revision })
    await drain()
  }
  const reopen = async () => {
    await app.close()
    app = await open()
  }
  return { project, act, calls, detail, save, gate, start, cx, oc, reopen, drain, app: () => app }
}

test("隔离执行、合并验证、重启后确认应用、恢复原目录并保留未应用的工作树", async (t) => {
  const f = await fixture(t, true)
  const command = "node check.cjs"
  const settings = { isolated: true, command, seats: { [f.cx]: { access: "workspace-write" } } }
  await f.save(settings)
  await f.start()
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
  const dirs = f.calls.map((x) => x.cwd)
  assert.equal(new Set([...dirs, f.project]).size, 3)
  assert.equal(f.calls.find((x) => x.runtime === "codex")?.access, "workspace-write")
  for (const call of f.calls) {
    assert.ok(existsSync(join(call.cwd, call.runtime + ".txt")))
    assert.ok(!existsSync(join(f.project, call.runtime + ".txt")))
  }
  const gate = f.gate()
  await assert.rejects(f.act("confirmFlow", { ...gate, apply: true }), /检查/)
  await assert.rejects(f.act("cleanTrees", gate))
  await assert.rejects(f.save({ ...settings, command: "npm test" }))
  await f.act("checkProject", gate)
  const state = f.detail().controls.state!
  assert.equal(state.check?.code, 0)
  assert.equal(state.check.command, command)
  assert.match(state.check.log, /两份改动均已验证/)
  assert.deepEqual(state.preview?.files.sort(), ["codex.txt", "opencode.txt"])
  await f.reopen()
  await assert.rejects(f.act("confirmFlow", gate), /确认/)
  assert.ok(!existsSync(join(f.project, "codex.txt")))
  await f.act("confirmFlow", { ...gate, apply: true })
  assert.ok(!f.detail().run)
  for (const { runtime } of f.calls) assert.equal(readFileSync(join(f.project, runtime + ".txt"), "utf8"), runtime)
  await assert.rejects(f.start())
  await f.act("restoreTrees", gate)
  for (const { runtime } of f.calls) assert.ok(!existsSync(join(f.project, runtime + ".txt")))
  await assert.rejects(f.act("cleanTrees", gate), /保留/)
  for (const dir of dirs) assert.ok(existsSync(dir))
  await f.act("keepTrees", gate)
  assert.ok(f.detail().controls.state?.cleaned)
})

test("工作区目录下的唯一嵌套 Git 项目支持预检、隔离、验证与应用", async (t) => {
  const f = await fixture(t, true, false, false, true)
  await f.save({ isolated: true, command: "node check.cjs" })
  const preflight = (await f.app().action({ op: "preflight", room: f.detail().room.id })) as any
  assert.ok(!preflight.checks.some((check: any) => check.id === "git"))
  await f.start()
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
  for (const call of f.calls) {
    assert.notEqual(call.cwd, f.project)
    assert.ok(existsSync(join(call.cwd, "check.cjs")))
  }
  assert.ok(!existsSync(join(f.project, "game", "codex.txt")))
  const gate = f.gate()
  await f.act("checkProject", gate)
  assert.equal(f.detail().controls.state?.check?.code, 0)
  assert.match(f.detail().controls.state?.check?.log || "", /两份改动均已验证/)
  await assert.rejects(f.act("confirmFlow", gate), /确认/)
  await f.act("confirmFlow", { ...gate, apply: true })
  assert.ok(!f.detail().run)
  for (const { runtime } of f.calls)
    assert.equal(readFileSync(join(f.project, "game", runtime + ".txt"), "utf8"), runtime)
  assert.ok(!existsSync(join(f.project, "codex.txt")))
  await f.act("cleanTrees", gate)
  assert.ok(f.detail().controls.state?.cleaned)
})

test("工作区目录下非隔离验证命令在唯一嵌套项目根执行", async (t) => {
  const f = await fixture(t, false, false, false, true)
  const game = join(f.project, "game")
  mkdirSync(game, { recursive: true })
  writeFileSync(join(game, "package.json"), '{"name":"game"}\n')
  writeFileSync(join(game, "check.cjs"), 'console.log("嵌套项目验证通过")\n')
  await f.save({ command: "node check.cjs" })
  await f.start()
  assert.equal(f.detail().run?.state, "waiting_decision")
  await f.act("checkProject", f.gate())
  const check = f.detail().controls.state?.check
  assert.equal(check?.code, 0)
  assert.match(check?.log || "", /嵌套项目验证通过/)
})

test("工具权限不可降级，调用次数、令牌和成本预算暂停，放宽后只补缺失会话", async (t) => {
  const f = await fixture(t)
  await assert.rejects(f.save({ seats: { [f.oc]: { access: "workspace-write" } } }), /Git 隔离/)
  const settings = { parallel: 1, seats: { [f.cx]: { input: 1, output: 1 }, [f.oc]: { input: 1, output: 1 } } }
  await f.save({ ...settings, calls: 1 })
  await f.start()
  assert.equal(f.calls.length, 1)
  assert.equal(f.detail().run?.state, "paused")
  assert.equal(f.detail().controls.usage?.tokens, 10)
  await assert.rejects(f.save({ ...settings, seats: { [f.cx]: { access: "read-only" } } }))
  for (const limit of [{ tokens: 10 }, { cost: 0.00001 }, {}]) {
    await f.save({ ...settings, ...limit })
    await f.act("resume")
    await f.drain()
    assert.equal(f.calls.length, Object.keys(limit).length ? 1 : 2)
  }
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(new Set(f.calls.map((x) => x.runtime)).size, 2)
})

test("执行者自报成功不能替代失败的验证命令，重新检查后才允许验收", async (t) => {
  const f = await fixture(t)
  const path = join(f.project, "fail.cjs")
  writeFileSync(path, 'console.error("检查失败");process.exitCode=12')
  await f.save({ command: "node fail.cjs" })
  await f.start()
  const gate = f.gate()
  await f.act("checkProject", gate)
  const result = f.detail().controls.state?.check
  assert.equal(result?.code, 12)
  assert.match(result.log, /检查失败/)
  await assert.rejects(f.act("confirmFlow", gate), /验证/)
  writeFileSync(path, 'console.log("检查通过")')
  await f.act("checkProject", gate)
  writeFileSync(join(f.project, "after.txt"), "changed")
  await assert.rejects(f.act("confirmFlow", gate), /重新验证/)
  await f.act("checkProject", gate)
  await f.act("confirmFlow", gate)
  assert.ok(!f.detail().run)
  assert.equal(f.calls.length, 2)
})

test("真实工作树按 DAG 传递文件，验收前原目录不变", async (t) => {
  const f = await fixture(t, true, true)
  await f.save({ isolated: true, command: "node check.cjs" })
  await f.start()
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
  assert.ok(!existsSync(join(f.project, "codex.txt")))
  assert.ok(!existsSync(join(f.calls[0].cwd, "opencode.txt")))
  const gate = f.gate()
  await f.act("checkProject", gate)
  assert.equal(f.detail().controls.state?.check?.ok, true)
  await f.act("confirmFlow", { ...gate, apply: true })
  await f.act("cleanTrees", gate)
  assert.equal(readFileSync(join(f.project, "opencode.txt"), "utf8"), "opencode")
})

test("文件未落盘时不记完成，恢复只补缺失会话并携带反馈", async (t) => {
  // First opencode call omits its declared file; retry uses a fresh session and succeeds.
  const f = await fixture(t, true, false, true)
  await f.start()
  assert.equal(f.detail().run?.state, "paused")
  assert.equal(f.detail().flow!.results.length, 1)
  await f.act("resume")
  await f.drain()
  assert.equal(f.calls.length, 3)
  assert.equal(f.calls[2].runtime, "opencode")
  assert.match(f.calls[2].prompt, /未找到申报文件 opencode.txt/)
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(f.detail().controls.usage?.output, 9)
})

test("房间可直接归档删除并至少保留一个房间", async (t) => {
  const f = await fixture(t)
  const id = f.detail().room.id
  const result = (await f.act("deleteRoom")) as any
  assert.ok(!result.rooms.some((r: any) => r.id === id))
  assert.equal(result.rooms.length, 1)
  await assert.rejects(f.app().action({ op: "deleteRoom", room: result.rooms[0].id }), /至少保留一个房间/)
})

test("验收可运行文件扫描列出网页与可执行文件并跳过依赖目录", async (t) => {
  const f = await fixture(t)
  mkdirSync(join(f.project, "dist"), { recursive: true })
  writeFileSync(join(f.project, "dist", "index.html"), "<html></html>")
  writeFileSync(join(f.project, "run.bat"), "@echo off\r\n")
  mkdirSync(join(f.project, "node_modules", "pkg"), { recursive: true })
  writeFileSync(join(f.project, "node_modules", "pkg", "index.html"), "<html></html>")
  const result = (await f.act("listDeliverables")) as any
  const paths = result.items.map((x: any) => x.path)
  assert.ok(paths.includes("dist/index.html"))
  assert.ok(paths.includes("run.bat"))
  assert.ok(!paths.some((x: string) => x.includes("node_modules")))
  assert.ok(result.items.every((x: any) => x.full.startsWith(f.project) && x.size > 0))
})

test("验收文件按本轮目标筛选最终产物，排除工具与 SDK 并保留最新版本", async (t) => {
  const f = await fixture(t)
  mkdirSync(join(f.project, "builds", "windows"), { recursive: true })
  mkdirSync(join(f.project, "builds", "android"), { recursive: true })
  mkdirSync(join(f.project, "tools", "capture"), { recursive: true })
  mkdirSync(join(f.project, "builds", "android-sdk", "build-tools", "36.1.0"), { recursive: true })
  writeFileSync(join(f.project, "builds", "windows", "Game.exe"), Buffer.alloc(128 * 1024))
  writeFileSync(join(f.project, "builds", "Game-v1.0-Windows.zip"), Buffer.alloc(64 * 1024))
  writeFileSync(join(f.project, "builds", "Game-v0.9-Windows.zip"), Buffer.alloc(64 * 1024))
  writeFileSync(join(f.project, "builds", "android", "Game-debug.apk"), Buffer.alloc(64 * 1024))
  writeFileSync(join(f.project, "tools", "capture", "probe.cmd"), "@echo off\r\n")
  writeFileSync(join(f.project, "builds", "android-sdk", "build-tools", "36.1.0", "aapt2.exe"), Buffer.alloc(128 * 1024))
  await f.start()
  const run = f.detail().run!
  const setGoal = async (goal: string) => {
    f.app().store.run("UPDATE runs SET objective=? WHERE id=?", goal, run.id)
    return ((await f.act("listDeliverables")) as any).items.map((x: any) => x.path)
  }
  assert.deepEqual(await setGoal("实现并修复功能"), ["builds/windows/Game.exe"])
  assert.deepEqual(await setGoal("帮我打包发布"), ["builds/Game-v1.0-Windows.zip"])
  assert.deepEqual(await setGoal("打包交付一份可安装的 Android APK"), ["builds/android/Game-debug.apk"])
  assert.deepEqual(await setGoal("先规划一下"), ["builds/windows/Game.exe"])
})

test("多端目标同时列出桌面 exe 与安卓 apk，只要求 exe 时不混入 apk", async (t) => {
  const f = await fixture(t)
  mkdirSync(join(f.project, "desktop"), { recursive: true })
  mkdirSync(join(f.project, "android", "dist"), { recursive: true })
  mkdirSync(join(f.project, "android", "app", "build", "outputs", "apk", "release"), { recursive: true })
  writeFileSync(join(f.project, "desktop", "Game.exe"), Buffer.alloc(128 * 1024))
  writeFileSync(join(f.project, "android", "dist", "game-android.apk"), Buffer.alloc(64 * 1024))
  writeFileSync(join(f.project, "android", "app", "build", "outputs", "apk", "release", "app-release.apk"), Buffer.alloc(64 * 1024))
  await f.start()
  const run = f.detail().run!
  const setGoal = async (goal: string) => {
    f.app().store.run("UPDATE runs SET objective=? WHERE id=?", goal, run.id)
    return ((await f.act("listDeliverables")) as any).items.map((x: any) => x.path)
  }
  const both = await setGoal("修复载具炮手偏移，重新构建 game/dist、发布桌面端与安卓端确保三端同源")
  assert.deepEqual(new Set(both), new Set(["desktop/Game.exe", "android/dist/game-android.apk", "android/app/build/outputs/apk/release/app-release.apk"]))
  assert.deepEqual(await setGoal("只重新发布 Windows 桌面端 exe"), ["desktop/Game.exe"])
  const apkOnly = await setGoal("重新构建并发布安卓 apk")
  assert.ok(apkOnly.includes("android/dist/game-android.apk"))
  assert.ok(!apkOnly.includes("desktop/Game.exe"))
})

test("验收文件优先采用 AI 申报并过滤越界或缺失路径，无效申报回退扫描", async (t) => {
  const f = await fixture(t)
  mkdirSync(join(f.project, "docs"), { recursive: true })
  writeFileSync(join(f.project, "docs", "report.docx"), Buffer.alloc(2048))
  writeFileSync(join(f.project, "run.bat"), "@echo off\r\n")
  writeFileSync(join(f.project, "..", "outside.exe"), Buffer.alloc(1024))
  await f.start()
  const run = f.detail().run!
  const member = f.detail().flow!.seats[0].member
  const setDeclared = async (value: unknown[]) => {
    f.app().store.run(
      "INSERT OR REPLACE INTO flow_results(run,idx,member,body,artifact,deliverables) VALUES(?,?,?,?,?,?)",
      run.id,
      99,
      member,
      "AI 交付",
      null,
      JSON.stringify(value),
    )
    return (await f.act("listDeliverables")) as any
  }
  const ai = await setDeclared(["docs/report.docx", "../outside.exe", "missing.zip", "docs/report.docx"])
  assert.equal(ai.source, "ai")
  assert.deepEqual(ai.items.map((x: any) => [x.path, x.kind, x.size]), [["docs/report.docx", "docx", 2048]])
  mkdirSync(join(f.project, "子项目", "builds"), { recursive: true })
  writeFileSync(join(f.project, "子项目", "package.json"), "{}")
  writeFileSync(join(f.project, "子项目", "builds", "报告 2027.pdf"), Buffer.alloc(4096))
  const nested = await setDeclared(["builds/报告 2027.pdf", "builds/报告 2027.PDF"])
  assert.equal(nested.source, "ai")
  assert.deepEqual(nested.items.map((x: any) => [x.path, x.kind, x.size]), [["子项目/builds/报告 2027.pdf", "pdf", 4096]])
  f.app().store.run(
    "UPDATE flow_results SET notes=? WHERE run=? AND idx=99",
    JSON.stringify({ updated: ["- 新增文档归档", "长".repeat(120), "第三条"], fixed: ["修复路径校验"], changed: [] }),
    run.id,
  )
  const withNotes = (await f.act("listDeliverables")) as any
  assert.equal(withNotes.notes.updated.length, 2)
  assert.equal(withNotes.notes.updated[0], "新增文档归档")
  assert.equal(withNotes.notes.updated[1].length, 80)
  assert.deepEqual(withNotes.notes.fixed, ["修复路径校验"])
  assert.deepEqual(withNotes.notes.changed, [])
  const fallback = await setDeclared(["../outside.exe", "missing.zip"])
  assert.equal(fallback.source, "scan")
  assert.deepEqual(fallback.items.map((x: any) => x.path), ["run.bat"])
  assert.equal(fallback.notes, null)
})

test("只要求桌面端且仅有安装程序时回退列出 setup exe", async (t) => {
  const f = await fixture(t)
  mkdirSync(join(f.project, "builds"), { recursive: true })
  writeFileSync(join(f.project, "builds", "Game-Setup.exe"), Buffer.alloc(128 * 1024))
  await f.start()
  const run = f.detail().run!
  f.app().store.run("UPDATE runs SET objective=? WHERE id=?", "重新发布 Windows 桌面端", run.id)
  const paths = ((await f.act("listDeliverables")) as any).items.map((x: any) => x.path)
  assert.deepEqual(paths, ["builds/Game-Setup.exe"])
})

test("多个安装包变体占满名额时桌面目标仍保留 exe", async (t) => {
  const f = await fixture(t)
  mkdirSync(join(f.project, "desktop"), { recursive: true })
  mkdirSync(join(f.project, "android", "dist"), { recursive: true })
  writeFileSync(join(f.project, "desktop", "Game.exe"), Buffer.alloc(128 * 1024))
  for (const name of ["game-arm64.apk", "game-x86.apk", "game-debug.apk", "game-release.apk", "game-universal.apk"])
    writeFileSync(join(f.project, "android", "dist", name), Buffer.alloc(64 * 1024))
  await f.start()
  const run = f.detail().run!
  f.app().store.run("UPDATE runs SET objective=? WHERE id=?", "提交桌面端与安卓端的可验收版本", run.id)
  const paths = ((await f.act("listDeliverables")) as any).items.map((x: any) => x.path)
  assert.equal(paths.length, 4)
  assert.ok(paths.includes("desktop/Game.exe"))
  assert.ok(paths.some((x: string) => x.endsWith(".apk")))
})

test("单轮超时默认 120 分钟并可在运行设置调整", async (t) => {
  const f = await fixture(t)
  assert.equal(f.detail().controls.settings.timeout, 120)
  await f.save({ timeout: 240 })
  assert.equal(f.detail().controls.settings.timeout, 240)
  await assert.rejects(f.save({ timeout: 0 }), /1 至 720/)
})

test("运行设置可更改项目目录，同步成员路径并阻止运行中修改", async (t) => {
  const f = await fixture(t)
  const next = realpathSync(mkdtempSync(join(tmpdir(), "moved-")))
  const next2 = realpathSync(mkdtempSync(join(tmpdir(), "moved2-")))
  t.after(async () => {
    await rm(next, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    await rm(next2, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  await f.save({ directory: next })
  assert.equal(f.detail().directory, next)
  assert.ok(f.detail().members.every((m) => m.agent.directory === next))
  await f.act("setDirectory", { directory: next2 })
  assert.equal(f.detail().directory, next2)
  assert.ok(f.detail().members.every((m) => m.agent.directory === next2))
  await f.start()
  await assert.rejects(f.act("setDirectory", { directory: next }), /结束当前流程/)
  await assert.rejects(f.save({ directory: next }), /结束当前流程/)
})

test("精简工具与 Git 隔离下，同一岗位下一轮复用工作树但按交付新建会话", async (t) => {
  const f = await fixture(t, true)
  await f.save({
    isolated: true,
    localOnly: true,
    seats: { [f.cx]: { mcp: ["github"] }, [f.oc]: { mcp: [] } },
  })
  await f.start()
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(f.calls.length, 2)
  const first = f.calls.map(({ runtime, cwd }) => ({ runtime, cwd }))
  for (const call of f.calls) {
    assert.equal(call.localOnly, true)
    assert.equal(call.session, undefined)
  }
  assert.deepEqual(f.calls.find((c) => c.runtime === "codex")?.mcp, ["github"])
  assert.deepEqual(f.calls.find((c) => c.runtime === "opencode")?.mcp, [])
  const gate = f.gate()
  await f.act("checkProject", gate)
  await f.act("confirmFlow", { ...gate, apply: true })
  await f.act("cleanTrees", gate)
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
      { cwd: f.project, windowsHide: true, stdio: "pipe" },
    )
  git("add", ".")
  git("commit", "-qm", "round1")
  await f.start()
  assert.equal(f.detail().run?.state, "waiting_decision")
  assert.equal(f.calls.length, 4)
  for (const call of f.calls.slice(2)) {
    const index = first.findIndex((x) => x.runtime === call.runtime)
    assert.ok(index >= 0)
    assert.equal(call.cwd, first[index].cwd)
    assert.equal(call.session, undefined)
    assert.equal(call.localOnly, true)
  }
})

test("删除失败完整保留已归档团队和流程，重试后只移除目标房间", async (t) => {
  const f = await fixture(t)
  await f.start()
  const app = f.app()
  const id = f.detail().room.id
  const before = app.snapshot(id).rooms.find((room) => room.id === id)!
  assert.equal(before.count, 2)
  assert.equal(before.pending, 1)
  const db = app.store
  db.exec("CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT,'模拟失败'); END")
  await assert.rejects(f.act("deleteRoom"), /模拟失败/)
  assert.ok(f.detail().room.archivedAt)
  assert.equal(f.detail().flow!.seats.length, 2)
  assert.equal(db.get<{ n: number }>("SELECT COUNT(*) n FROM flow_results")!.n, 2)
  db.exec("DROP TRIGGER fail_delete")
  await f.act("deleteRoom")
  assert.equal(app.snapshot().rooms.length, 1)
  assert.equal(db.get("SELECT 1 FROM flow_results"), undefined)
  assert.deepEqual(db.all("PRAGMA foreign_key_check"), [])
  await assert.rejects(app.action({ op: "deleteRoom", room: app.snapshot().detail.room.id }), /至少保留/)
})
