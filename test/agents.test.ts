import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  argsFor,
  configureAgents,
  detect,
  isRuntime,
  runCli,
  runtimeList,
  runtimeName,
  selectionOptions,
  Stream,
  validateAccess,
  validateSelection,
  type CliInput,
} from "../src/cli.ts"
import { Workbench } from "../src/workbench.ts"
import { tmpdir } from "./temp.ts"

const base: CliInput = {
  runtime: "codex",
  cwd: process.cwd(),
  signal: new AbortController().signal,
  prompt: "请处理",
  preview: () => {},
}

function fixture(dir: string, name: string, source: string) {
  const script = join(dir, name + ".cjs")
  writeFileSync(script, source, { mode: 0o700 })
  if (process.platform === "win32") {
    const exe = join(dir, name + ".cmd")
    writeFileSync(exe, `@echo off\r\n"${process.execPath}" "%~dp0${name}.cjs" %*\r\n`)
    return exe
  }
  return script
}

test("主流外部 Agent 预留适配：注册、参数、模型与推理强度校验", () => {
  const list = runtimeList()
  assert.deepEqual(list.slice(0, 3), ["opencode", "codex", "deepseek-harness"])
  for (const id of ["claude-code", "gemini-cli", "qwen-code", "copilot-cli", "cursor-cli", "goose"]) {
    assert.ok(isRuntime(id) && list.includes(id), id)
    assert.equal(selectionOptions(id).freeModel, true)
    assert.equal(selectionOptions(id).models.length, 0)
    assert.doesNotThrow(() => validateSelection(id, "model-name", ""))
    assert.doesNotThrow(() => validateSelection(id, "", ""))
    assert.throws(() => validateSelection(id, "-bad", ""))
    assert.throws(() => validateSelection(id, "ok", "high"))
    assert.throws(() => validateAccess(id, "read-only"), /原有权限/)
    assert.doesNotThrow(() => validateAccess(id, "native"))
  }
  assert.equal(selectionOptions("codex").freeModel, false)
  assert.equal(selectionOptions("opencode").freeModel, false)
  assert.equal(selectionOptions("deepseek-harness").freeModel, false)

  const claude = argsFor({ ...base, runtime: "claude-code", model: "sonnet" })
  assert.deepEqual(claude, [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "bypassPermissions",
    "--model",
    "sonnet",
  ])
  assert.deepEqual(argsFor({ ...base, runtime: "claude-code", session: "sess-1" }).slice(-2), ["--resume", "sess-1"])
  assert.equal(argsFor({ ...base, runtime: "claude-code", briefOnly: true })[5], "plan")
  assert.throws(() => argsFor({ ...base, runtime: "claude-code", briefOnly: true, session: "sess-1" }))

  const gemini = argsFor({ ...base, runtime: "gemini-cli", model: "gemini-2.5-pro", session: "g-1" })
  assert.ok(gemini.includes("--skip-trust") && gemini.includes("json") && gemini.includes("--approval-mode"))
  assert.equal(gemini[gemini.indexOf("--approval-mode") + 1], "yolo")
  assert.deepEqual(gemini.slice(-4), ["--model", "gemini-2.5-pro", "--resume", "g-1"])

  const qwen = argsFor({ ...base, runtime: "qwen-code", briefOnly: true })
  assert.equal(qwen[qwen.indexOf("--approval-mode") + 1], "plan")
  assert.ok(!qwen.includes("--resume"))
  assert.deepEqual(argsFor({ ...base, runtime: "qwen-code", session: "q-1" }).slice(-2), ["--resume", "q-1"])

  const copilot = argsFor({ ...base, runtime: "copilot-cli", model: "claude-sonnet-4.5", session: "c-1" })
  assert.ok(!copilot.includes("-p") && !copilot.includes("--prompt"))
  assert.ok(copilot.includes("--allow-all-tools") && copilot.includes("--allow-all-paths") && copilot.includes("--no-ask-user"))
  assert.ok(!copilot.includes("--silent"))
  assert.deepEqual(copilot.slice(-4), ["--model", "claude-sonnet-4.5", "--resume", "c-1"])
  const copilotBrief = argsFor({ ...base, runtime: "copilot-cli", briefOnly: true })
  assert.ok(copilotBrief.includes("--plan"))
  assert.ok(!copilotBrief.includes("--allow-all-tools") && !copilotBrief.includes("--allow-all-paths"))

  const cursor = argsFor({ ...base, runtime: "cursor-cli", session: "cu-1" })
  assert.ok(cursor.includes("--print") && cursor.includes("stream-json") && cursor.includes("--force"))
  assert.ok(!argsFor({ ...base, runtime: "cursor-cli", briefOnly: true }).includes("--force"))
  assert.deepEqual(cursor.slice(-2), ["--resume", "cu-1"])

  const gooseFirst = argsFor({ ...base, runtime: "goose", session: "local-abc", fresh: true, model: "claude-sonnet-4-6" })
  assert.deepEqual(gooseFirst, [
    "run",
    "--output-format",
    "json",
    "-i",
    "-",
    "-n",
    "rooms-local-abc",
    "--model",
    "claude-sonnet-4-6",
  ])
  const gooseResume = argsFor({ ...base, runtime: "goose", session: "local-abc" })
  assert.ok(gooseResume.includes("-r") && gooseResume.includes("rooms-local-abc"))
  assert.ok(!gooseResume.includes("--model"))
  assert.throws(() => argsFor({ ...base, runtime: "unknown-agent" }), /不是已接入的工具/)
})

test("外部 Agent 输出解析：Claude/Cursor 流、Gemini、Qwen、Copilot、Goose", () => {
  const claude = new Stream()
  claude.read("claude-code", JSON.stringify({ type: "system", subtype: "init", session_id: "c-1" }))
  claude.read(
    "claude-code",
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "x" }, { type: "text", text: "过程" }] } }),
  )
  assert.equal(claude.text, "过程")
  assert.equal(claude.done, false)
  claude.read(
    "claude-code",
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "c-1",
      result: "最终结果",
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
    }),
  )
  assert.equal(claude.session, "c-1")
  assert.equal(claude.text, "最终结果")
  assert.equal(claude.done, true)
  assert.deepEqual(claude.usage, { input: 130, output: 5, cached: 100 })
  const failed = new Stream()
  failed.read("claude-code", JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["超出轮数"] }))
  assert.equal(failed.done, false)
  assert.equal(failed.error, "超出轮数")

  const cursor = new Stream()
  cursor.read("cursor-cli", JSON.stringify({ type: "system", subtype: "init", session_id: "cu-1" }))
  cursor.read("cursor-cli", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "游标" }] } }))
  cursor.read("cursor-cli", JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "游标完成", session_id: "cu-1" }))
  assert.equal(cursor.session, "cu-1")
  assert.equal(cursor.text, "游标完成")
  assert.equal(cursor.done, true)

  const gemini = new Stream()
  gemini.consume(
    "gemini-cli",
    JSON.stringify({
      session_id: "g-1",
      response: "双子完成",
      stats: { models: { "gemini-2.5-pro": { tokens: { input: 50, cached: 10, candidates: 7, thoughts: 3 } } } },
    }),
  )
  assert.equal(gemini.session, "g-1")
  assert.equal(gemini.text, "双子完成")
  assert.equal(gemini.done, true)
  assert.deepEqual(gemini.usage, { input: 50, output: 10, cached: 10 })
  const geminiError = new Stream()
  geminiError.consume("gemini-cli", JSON.stringify({ error: { type: "auth", message: "登录过期" } }))
  assert.equal(geminiError.error, "登录过期")
  assert.equal(geminiError.done, false)

  const qwen = new Stream()
  qwen.consume(
    "qwen-code",
    JSON.stringify([
      { type: "system", subtype: "session_start", session_id: "q-1" },
      { type: "assistant", session_id: "q-1", message: { content: [{ type: "text", text: "中间" }] } },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "q-1",
        result: "千问完成",
        usage: { input_tokens: 8, output_tokens: 4, cache_read_input_tokens: 2 },
      },
    ]),
  )
  assert.equal(qwen.session, "q-1")
  assert.equal(qwen.text, "千问完成")
  assert.equal(qwen.done, true)
  assert.deepEqual(qwen.usage, { input: 10, output: 4, cached: 2 })

  const copilot = new Stream()
  for (const line of [
    JSON.stringify({ type: "assistant.message_delta", data: { sessionId: "cp-1", deltaContent: "副驾" } }),
    JSON.stringify({ type: "assistant.message", data: { sessionId: "cp-1", content: "副驾完成" } }),
    JSON.stringify({ type: "result", data: { sessionId: "cp-1", exitCode: 0 } }),
  ])
    copilot.read("copilot-cli", line)
  assert.equal(copilot.session, "cp-1")
  assert.equal(copilot.text, "副驾完成")
  assert.equal(copilot.done, true)
  const copilotFail = new Stream()
  copilotFail.read("copilot-cli", JSON.stringify({ type: "result", data: { sessionId: "cp-2", exitCode: 1, error: "失败原因" } }))
  assert.equal(copilotFail.done, false)
  assert.equal(copilotFail.error, "失败原因")

  const goose = new Stream()
  goose.consume(
    "goose",
    JSON.stringify({
      messages: [
        { role: "user", content: [{ type: "text", text: "问题" }] },
        { role: "assistant", content: [{ type: "thinking", thinking: "内部" }, { type: "text", text: "旧答案" }] },
        { role: "assistant", content: [{ type: "text", text: "最终答案" }] },
      ],
      metadata: { status: "completed" },
    }),
  )
  assert.equal(goose.text, "最终答案")
  assert.equal(goose.done, true)
  assert.equal(goose.session, "")

  const route = new Stream()
  route.watchDirectives = true
  route.read("claude-code", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: 'START {"goal":"x"}' }] } }))
  assert.equal(route.directive, 'START {"goal":"x"}')

  const broken = new Stream()
  broken.consume("gemini-cli", JSON.stringify({ session_id: "g-2", response: "正常" }))
  assert.equal(broken.text, "正常")
  broken.read("gemini-cli", "不是 JSON")
  assert.equal(broken.text, "正常")
})

test("runCli 接入外部 CLI：Claude 流式续接、Goose 合成会话", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"))
  const originalClaude = process.env.ROOMS_CLAUDE
  const originalGoose = process.env.ROOMS_GOOSE
  try {
    const claudeExe = fixture(
      dir,
      "claude",
      `let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (c) => (input += c))
process.stdin.on("end", () => {
  const session = "claude-session-01"
  const rows = [
    { type: "system", subtype: "init", session_id: session },
    { type: "assistant", session_id: session, message: { content: [{ type: "text", text: "思考中" }] } },
    { type: "result", subtype: "success", is_error: false, session_id: session,
      result: "Claude 完成:" + input.trim() + ":" + process.argv.slice(2).join(" "),
      usage: { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 30, cache_creation_input_tokens: 5 } },
  ]
  for (const row of rows) console.log(JSON.stringify(row))
})`,
    )
    process.env.ROOMS_CLAUDE = claudeExe
    const input: CliInput = { ...base, runtime: "claude-code", cwd: dir, model: "sonnet" }
    const first = await runCli({ ...input, prompt: "你好" })
    assert.equal(first.session, "claude-session-01")
    assert.match(first.text, /^Claude 完成:你好:/)
    assert.match(first.text, /--model sonnet/)
    assert.ok(!first.text.includes("--resume"))
    assert.deepEqual(first.usage, { input: 47, output: 3, cached: 30 })
    const second = await runCli({ ...input, prompt: "继续", session: first.session })
    assert.equal(second.session, "claude-session-01")
    assert.match(second.text, /--resume claude-session-01/)
    await assert.rejects(runCli({ ...input, prompt: "继续", session: "wrong-session-1" }), /不同的会话/)

    const gooseExe = fixture(
      dir,
      "goose",
      `let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (c) => (input += c))
process.stdin.on("end", () => {
  const args = process.argv.slice(2)
  console.log(JSON.stringify({
    messages: [
      { role: "user", content: [{ type: "text", text: input.trim() }] },
      { role: "assistant", content: [{ type: "thinking", thinking: "内部" }, { type: "text", text: JSON.stringify({ args, prompt: input.trim() }) }] },
    ],
    metadata: { status: "completed" },
  }))
})`,
    )
    process.env.ROOMS_GOOSE = gooseExe
    const goose: CliInput = { ...base, runtime: "goose", cwd: dir }
    const g1 = await runCli({ ...goose, prompt: "开始" })
    assert.ok(g1.session.startsWith("local-"))
    const p1 = JSON.parse(g1.text)
    assert.ok(p1.args.includes("-n") && p1.args.includes("rooms-" + g1.session))
    assert.ok(!p1.args.includes("-r"))
    assert.equal(p1.prompt, "开始")
    const g2 = await runCli({ ...goose, prompt: "继续", session: g1.session })
    assert.equal(g2.session, g1.session)
    const p2 = JSON.parse(g2.text)
    assert.ok(p2.args.includes("-r") && p2.args.includes("rooms-" + g1.session))
    assert.equal(p2.prompt, "继续")
  } finally {
    if (originalClaude === undefined) delete process.env.ROOMS_CLAUDE
    else process.env.ROOMS_CLAUDE = originalClaude
    if (originalGoose === undefined) delete process.env.ROOMS_GOOSE
    else process.env.ROOMS_GOOSE = originalGoose
    rmSync(dir, { recursive: true, force: true })
  }
})

test("自定义 Agent 清单：热加载、参数模板、环境变量与事件协议", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"))
  const agents = join(dir, "agents")
  mkdirSync(agents)
  try {
    const botExe = fixture(
      dir,
      "bot",
      `let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (c) => (input += c))
process.stdin.on("end", () => {
  const args = process.argv.slice(2)
  if (args.includes("--plain")) {
    console.log("PLAIN:" + input.trim() + ":" + (process.env.BOT_MODE || ""))
    return
  }
  const session = args.includes("--session") ? args[args.indexOf("--session") + 1] : "bot-session-1"
  const rows = [
    { type: "session", id: session },
    { type: "delta", text: "忽略的中间文本" },
    { type: "done", text: "你好，" + input.trim() + ":" + args.join(" "), usage: { input: 10, output: 4, cached: 2 } },
  ]
  for (const row of rows) console.log(JSON.stringify(row))
})`,
    )
    const manifest = {
      id: "my-bot",
      name: "My Bot",
      command: botExe,
      args: ["--headless", "--model", "{model}", "--effort={effort}", "--session", "{session}", "--task={prompt}"],
      models: ["bot-1"],
      efforts: ["low", "high"],
      hint: "测试用机器人",
    }
    writeFileSync(join(agents, "my-bot.json"), JSON.stringify(manifest))
    writeFileSync(join(agents, "text-bot.json"), JSON.stringify({ id: "text-bot", name: "Text Bot", command: botExe, args: ["--plain"], output: "text", env: { BOT_MODE: "plain" } }))
    writeFileSync(join(agents, "offline.json"), JSON.stringify({ id: "offline-bot", command: "rooms-missing-agent-binary" }))
    writeFileSync(join(agents, "dup.json"), JSON.stringify({ id: "codex", command: botExe }))
    writeFileSync(join(agents, "proto.json"), JSON.stringify({ id: "constructor", command: botExe }))
    writeFileSync(join(agents, "reserved.json"), JSON.stringify({ id: "api-helper", command: botExe }))
    writeFileSync(join(agents, "bad.json"), "{not json")
    configureAgents(agents)
    assert.ok(isRuntime("my-bot") && isRuntime("text-bot") && isRuntime("offline-bot"))
    assert.ok(!isRuntime("dup") && !isRuntime("bad") && !isRuntime("constructor") && !isRuntime("api-helper"))
    assert.equal(runtimeName("constructor"), "constructor")
    assert.throws(() => validateAccess("my-bot", "workspace-write"), /原有权限/)
    assert.ok(runtimeList().includes("my-bot") && runtimeList().indexOf("opencode") < runtimeList().indexOf("my-bot"))
    assert.equal(detect("my-bot"), botExe)
    assert.equal(detect("offline-bot"), undefined)
    assert.equal(runtimeName("my-bot"), "My Bot")
    assert.equal(runtimeName("offline-bot"), "offline-bot")
    const sel = selectionOptions("my-bot")
    assert.equal(sel.freeModel, true)
    assert.deepEqual(sel.models, ["bot-1"])
    assert.deepEqual(sel.efforts, ["low", "high"])
    assert.match(sel.hint, /测试用机器人/)
    assert.match(selectionOptions("offline-bot").hint, /未检测到/)
    validateSelection("my-bot", "bot-2", "high")
    assert.throws(() => validateSelection("my-bot", "bot-1", "max"), /不支持/)
    assert.throws(() => validateSelection("my-bot", "-bad", ""))

    const full = argsFor({ ...base, runtime: "my-bot", prompt: "做任务", model: "bot-1", effort: "high", session: "s-1" })
    assert.deepEqual(full, ["--headless", "--model", "bot-1", "--effort=high", "--session", "s-1", "--task=做任务"])
    const bare = argsFor({ ...base, runtime: "my-bot", prompt: "做任务", model: "", effort: "", session: "" })
    assert.deepEqual(bare, ["--headless", "--task=做任务"])

    const input: CliInput = { ...base, runtime: "my-bot", cwd: dir, prompt: "自定义输入", model: "bot-1" }
    const first = await runCli(input)
    assert.equal(first.session, "bot-session-1")
    assert.equal(first.text, "你好，自定义输入:--headless --model bot-1 --task=自定义输入")
    assert.deepEqual(first.usage, { input: 12, output: 4, cached: 2 })
    const second = await runCli({ ...input, session: first.session })
    assert.equal(second.session, first.session)
    assert.match(second.text, /--session bot-session-1/)
    const fallback = await runCli({ ...input, session: "" })
    assert.equal(fallback.session, "bot-session-1")

    const text = await runCli({ ...base, runtime: "text-bot", cwd: dir, prompt: "纯文本" })
    assert.equal(text.text, "PLAIN:纯文本:plain")
    assert.ok(text.session.startsWith("local-"))
    assert.equal((await runCli({ ...base, runtime: "text-bot", cwd: dir, prompt: "纯文本", session: "local-keep" })).session, "local-keep")
    if (process.platform === "win32") {
      const batExe = join(dir, "bat-bot.bat")
      writeFileSync(batExe, `@echo off\r\n"${process.execPath}" "%~dp0bot.cjs" --plain\r\n`)
      writeFileSync(join(agents, "bat-bot.json"), JSON.stringify({ id: "bat-bot", name: "Bat Bot", command: batExe, args: [], output: "text", env: { BOT_MODE: "bat" } }))
      configureAgents(agents)
      const bat = await runCli({ ...base, runtime: "bat-bot", cwd: dir, prompt: "批处理" })
      assert.equal(bat.text, "PLAIN:批处理:bat")
    }
  } finally {
    configureAgents("")
    rmSync(dir, { recursive: true, force: true })
  }
})

test("工作台工具列表包含全部预留 Agent 与 data/agents 自定义清单", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-wb-"))
  const project = join(dir, "project")
  mkdirSync(join(dir, "agents"), { recursive: true })
  mkdirSync(project, { recursive: true })
  const exe = fixture(
    dir,
    "wb-bot",
    `process.stdin.resume(); process.stdin.once("end", () => console.log(JSON.stringify({ type: "done", session: "wb-1", text: "ok" })))`,
  )
  writeFileSync(join(dir, "agents", "wb-bot.json"), JSON.stringify({ id: "wb-bot", name: "WB Bot", command: exe, models: ["bot-model"], hint: "工作台测试" }))
  const app = await Workbench.open(dir, project, async () => ({ text: "ok", session: "s-1" }))
  try {
    const snapshot = app.snapshot()
    const expected = ["opencode", "codex", "deepseek-harness", "claude-code", "gemini-cli", "qwen-code", "copilot-cli", "cursor-cli", "goose", "wb-bot"]
    assert.deepEqual(
      expected.filter((id) => !snapshot.tools.some((t: any) => t.runtime === id)),
      [],
    )
    const bot = snapshot.tools.find((t: any) => t.runtime === "wb-bot")
    assert.equal(bot.name, "WB Bot")
    assert.equal(bot.path, exe)
    assert.equal(bot.freeModel, true)
    assert.deepEqual(bot.models, ["bot-model"])
    assert.equal(snapshot.tools.find((t: any) => t.runtime === "claude-code").freeModel, true)
    assert.equal(snapshot.tools.find((t: any) => t.runtime === "codex").freeModel, false)

    const created = await app.action({
      op: "create",
      name: "多 Agent 房间",
      directory: project,
      team: ["codex", "claude-code", "wb-bot"],
      leader: "codex",
    })
    const members = created.detail.members
    assert.deepEqual(
      members.map((m: any) => m.agent.runtime).sort(),
      ["claude-code", "codex", "wb-bot"],
    )
    assert.equal(members.find((m: any) => m.agent.runtime === "wb-bot").name, "WB Bot")
    const added = await app.action({ op: "add", room: created.detail.room.id, runtime: "gemini-cli", name: "双子", model: "gemini-2.5-pro" })
    assert.ok(added.detail.members.some((m: any) => m.agent.runtime === "gemini-cli" && m.model === "gemini-2.5-pro"))
    await assert.rejects(
      app.action({ op: "add", room: created.detail.room.id, runtime: "not-an-agent", name: "无效" }),
      /请选择有效的工具/,
    )
    await assert.rejects(
      app.action({ op: "add", room: created.detail.room.id, runtime: "claude-code", name: "错误推理", effort: "high" }),
      /不支持这种推理强度/,
    )
  } finally {
    await app.close()
    configureAgents("")
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
