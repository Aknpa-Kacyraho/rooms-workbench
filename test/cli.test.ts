import assert from "node:assert/strict"
import { rm } from "node:fs/promises"
import { mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  restrictedAvailable,
  argsFor,
  mergeOpencodeMeta,
  opencodeMcpConfig,
  parseOpencodeModels,
  runCli,
  TurnTimeoutError,
  selectionOptions,
  Stream,
  validateSelection,
  type CliInput,
} from "../src/cli.ts"
import { tmpdir } from "./temp.ts"

const base: CliInput = {
  runtime: "codex",
  cwd: process.cwd(),
  signal: new AbortController().signal,
  prompt: "仅走标准输入",
  preview: () => {},
}

test("OpenCode 分离与内嵌变体均可续接，拒绝混淆或注入参数", () => {
  const input = { ...base, runtime: "opencode" as const, model: "deepseek/deepseek-v4-pro", session: "ses_12" }
  const args = argsFor({ ...input, effort: "max" })
  assert.deepEqual(args, argsFor({ ...input, model: input.model + "#max" }))
  assert.deepEqual(args.slice(0, 5), ["run", "--standalone", "--format", "json", "--thinking"])
  assert.deepEqual(args.slice(-4), ["--model", input.model + "#max", "--session", "ses_12"])
  assert.throws(() => argsFor({ ...input, model: input.model + "#high", effort: "max" }))
  assert.throws(() => argsFor({ ...input, model: "", effort: "max" }))
  for (const model of ["deepseek", "a/b#x#y", "a/b --auto", "a/b#x&echo", "-a/b", "a/"]) {
    assert.throws(() => validateSelection("opencode", model, ""))
  }
})

test("Codex 原生强度可用于续接，独立评议仅允许新建临时只读会话", () => {
  const input = { ...base, model: "gpt-5.4", effort: "high" }
  const args = argsFor({ ...input, session: "test-session" })
  assert.equal(args[0], "exec")
  assert.ok(args.includes("resume") && args.includes("test-session"))
  assert.ok(args.includes("mcp_servers.rooms.default_tools_approval_mode='approve'"))
  assert.ok(args.some((x) => x.startsWith("mcp_servers.rooms.env=")))
  assert.deepEqual(args.slice(-6), ["--model", "gpt-5.4", "--effort", "high", "test-session", "-"])
  assert.ok(!args.includes("--ephemeral"))
  assert.deepEqual(argsFor({ ...input, briefOnly: true }).slice(3, 6), ["--ephemeral", "--sandbox", "read-only"])
  assert.throws(() => argsFor({ ...input, briefOnly: true, session: "test-session" }))
  assert.throws(() => argsFor({ ...input, effort: "xhigh & whoami" }))
  assert.throws(() => argsFor({ ...input, model: "gpt-5.4#high" }))
})

test("主策路由只读且监控指令，输出管理指令后立即结束进程", async () => {
  const args = argsFor({ ...base, session: "thread-01", watchDirectives: true })
  assert.ok(!args.includes("--no-subagents") && args.includes("--sandbox") && args.includes("read-only"))
  assert.equal(args[0], "exec")
  assert.ok(args.includes("resume") && args.includes("thread-01"))
  assert.ok(argsFor({ ...base, watchDirectives: true }).includes("--no-subagents"))
  const stream = new Stream()
  stream.watchDirectives = true
  stream.read(
    "codex",
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", phase: "commentary", text: 'STAFF {"name":"实现"}\nSTART {"goal":"完成任务"}' },
    }),
  )
  assert.equal(stream.directive, 'STAFF {"name":"实现"}\nSTART {"goal":"完成任务"}')
  const dir = mkdtempSync(join(tmpdir(), "route-"))
  const original = process.env.ROOMS_CODEX
  const win = process.platform === "win32"
  const script = join(dir, "fixture.cjs")
  try {
    writeFileSync(
      script,
      `#!/usr/bin/env node
for (const row of [
  {type:'thread.started',thread_id:'thread-01'},
  {type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'START {"goal":"分给下属"}'}},
]) console.log(JSON.stringify(row))
setTimeout(()=>{},15000)
`,
      { mode: 0o700 },
    )
    const exe = win ? join(dir, "fixture.cmd") : script
    if (win) writeFileSync(exe, '@echo off\r\n"' + process.execPath + '" "%~dp0fixture.cjs" %*\r\n')
    process.env.ROOMS_CODEX = exe
    const started = Date.now()
    const result = await runCli({
      ...base,
      cwd: dir,
      session: "thread-01",
      prompt: "开始任务",
      watchDirectives: true,
      timeoutMs: 10000,
    })
    assert.ok(Date.now() - started < 6000)
    assert.equal(result.session, "thread-01")
    assert.equal(result.text, 'START {"goal":"分给下属"}')
  } finally {
    if (original === undefined) delete process.env.ROOMS_CODEX
    else process.env.ROOMS_CODEX = original
    await rm(dir, { recursive: true, force: true, maxRetries: 18, retryDelay: 100 })
  }
})

test("实时输出展示 OpenCode 思考与工具活动，且不污染最终正文", () => {
  const stream = new Stream()
  stream.read("opencode", JSON.stringify({ type: "step_start", sessionID: "ses_1", part: { messageID: "m1" } }))
  stream.read("opencode", JSON.stringify({ type: "reasoning", part: { messageID: "m1", text: "先检查" } }))
  stream.read("opencode", JSON.stringify({ type: "reasoning", part: { messageID: "m1", text: "文件" } }))
  assert.equal(stream.text, "")
  assert.match(stream.live(), /思考中…[\s\S]*先检查文件/)
  stream.read(
    "opencode",
    JSON.stringify({ type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command: "npm  test" } } } }),
  )
  assert.equal(stream.text, "")
  assert.match(stream.live(), /工具 bash · npm test/)
  stream.read("opencode", JSON.stringify({ type: "text", part: { messageID: "m1", text: "最终" } }))
  assert.equal(stream.text, "最终")
  assert.match(stream.live(), /最终/)
  stream.read("opencode", JSON.stringify({ type: "text", part: { messageID: "m2", text: "新回复" } }))
  assert.equal(stream.text, "新回复")
  assert.doesNotMatch(stream.live(), /先检查/)
  assert.ok(stream.live(160).length <= 160)
  const codex = new Stream()
  codex.read("codex", JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "分析中" } }))
  assert.equal(codex.text, "")
  assert.match(codex.live(), /思考中…[\s\S]*分析中/)
})

test("OpenCode 流式事件经 runCli 推送到实时预览且最终只返回正文", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-stream-"))
  const original = process.env.ROOMS_OPENCODE
  const win = process.platform === "win32"
  try {
    const script = join(dir, "fixture.cjs")
    writeFileSync(
      script,
      `#!/usr/bin/env node
const lines = [
  {type:"step_start",sessionID:"ses_fixture",part:{messageID:"m1"}},
  {type:"reasoning",sessionID:"ses_fixture",part:{messageID:"m1",text:"先检查"}},
  {type:"tool_use",sessionID:"ses_fixture",part:{tool:"bash",state:{status:"completed",input:{command:"echo ok"}}}},
  {type:"text",sessionID:"ses_fixture",part:{messageID:"m1",text:"最终回复"}},
  {type:"step_finish",sessionID:"ses_fixture",part:{messageID:"m1",reason:"stop",tokens:{input:10,output:2,cache:{read:0,write:0}}}},
]
for (const line of lines) console.log(JSON.stringify(line))
`,
      { mode: 0o700 },
    )
    const exe = win ? join(dir, "fixture.cmd") : script
    if (win) writeFileSync(exe, '@echo off\r\n"' + process.execPath + '" "%~dp0fixture.cjs" %*\r\n')
    process.env.ROOMS_OPENCODE = exe
    const previews: string[] = []
    const result = await runCli({ ...base, runtime: "opencode", cwd: dir, preview: (t) => previews.push(t) })
    assert.equal(result.session, "ses_fixture")
    assert.equal(result.text, "最终回复")
    assert.ok(previews.some((p) => /思考中…[\s\S]*先检查/.test(p)))
    assert.ok(previews.some((p) => /工具 bash · echo ok/.test(p)))
    assert.ok(previews.some((p) => /最终回复/.test(p)))
    assert.ok(!result.text.includes("先检查"))
  } finally {
    if (original === undefined) delete process.env.ROOMS_OPENCODE
    else process.env.ROOMS_OPENCODE = original
    await rm(dir, { recursive: true, force: true, maxRetries: 18, retryDelay: 100 })
  }
})

test("OpenCode 完整回复后因工具目录更新又开步骤并被中断时保留已完成回复", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-completed-"))
  const original = process.env.ROOMS_OPENCODE
  const win = process.platform === "win32"
  const done = {
    type: "step_finish",
    sessionID: "ses_fixture",
    part: { messageID: "m1", reason: "stop", tokens: { input: 10, output: 2, cache: { read: 0, write: 0 } } },
  }
  const run = async (lines: unknown[]) => {
    const script = join(dir, "fixture.cjs")
    writeFileSync(
      script,
      `#!/usr/bin/env node
for (const line of ${JSON.stringify(lines)}) console.log(JSON.stringify(line))
`,
      { mode: 0o700 },
    )
    const exe = win ? join(dir, "fixture.cmd") : script
    if (win) writeFileSync(exe, '@echo off\r\n"' + process.execPath + '" "%~dp0fixture.cjs" %*\r\n')
    process.env.ROOMS_OPENCODE = exe
    return runCli({ ...base, runtime: "opencode", cwd: dir })
  }
  try {
    const result = await run([
      { type: "step_start", sessionID: "ses_fixture", part: { messageID: "m1" } },
      { type: "text", sessionID: "ses_fixture", part: { messageID: "m1", text: '已完成交付\nFILES ["dist/a"]' } },
      done,
      { type: "step_start", sessionID: "ses_fixture", part: { messageID: "m2" } },
      { type: "text", sessionID: "ses_fixture", part: { messageID: "m2", text: "目录更新后的尾随内容" } },
      { type: "step_finish", sessionID: "ses_fixture", part: { messageID: "m2", reason: "error", tokens: { input: 3, output: 1 } } },
    ])
    assert.equal(result.session, "ses_fixture")
    assert.equal(result.text, '已完成交付\nFILES ["dist/a"]')
    await assert.rejects(
      run([
        { type: "step_start", sessionID: "ses_fixture", part: { messageID: "m1" } },
        { type: "text", sessionID: "ses_fixture", part: { messageID: "m1", text: "只有半截" } },
      ]),
      /未收到完整回复/,
    )
    await assert.rejects(
      run([
        { type: "step_start", sessionID: "ses_fixture", part: { messageID: "m1" } },
        { type: "text", sessionID: "ses_fixture", part: { messageID: "m1", text: "已完成" } },
        done,
        { type: "step_start", sessionID: "ses_fixture", part: { messageID: "m2" } },
        { type: "error", error: { message: "认证失败，请检查 API Key" } },
      ]),
      /认证失败/,
    )
  } finally {
    if (original === undefined) delete process.env.ROOMS_OPENCODE
    else process.env.ROOMS_OPENCODE = original
    await rm(dir, { recursive: true, force: true, maxRetries: 18, retryDelay: 100 })
  }
})

test("DeepSeek 登录与模型补丁独立启用，两个并发进程不共享选择", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-"))
  const original = process.env.ROOMS_DSH
  const script = join(dir, "fixture.cjs")
  const win = process.platform === "win32"
  try {
    writeFileSync(
      script,
      `#!/usr/bin/env node
const {ROOMS_DSH_MODEL:model,ROOMS_DSH_EFFORT:effort,ROOMS_DSH_PROVIDER:provider}=process.env
const args=process.argv.slice(2)
const sessionId=args.includes('--session-id')?args[args.indexOf('--session-id')+1]:'session-new'
if(sessionId==='session-timeout')setTimeout(()=>{},10000)
const patches=args.filter(x=>x.endsWith('.yml')).map(x=>require('node:path').basename(x))
process.stdin.resume().once('end',()=>console.log(JSON.stringify({type:'final',reason:{kind:'completed'},sessionId,text:JSON.stringify({model,effort,provider,patches})})))
`,
      { mode: 0o700 },
    )
    const exe = win ? join(dir, "fixture.cmd") : script
    if (win) writeFileSync(exe, '@echo off\r\n"' + process.execPath + '" "%~dp0fixture.cjs" %*\r\n')
    process.env.ROOMS_DSH = exe
    const input = { ...base, runtime: "deepseek-harness" as const, cwd: dir }
    assert.deepEqual(selectionOptions(input.runtime).efforts, ["off", "low", "high", "max"])
    assert.throws(() => argsFor({ ...input, effort: "xhigh" }))
    assert.throws(() => argsFor({ ...input, model: "provider/deepseek-flash" }))
    const [a, b, c] = await Promise.all([
      runCli({ ...input, login: true, session: "session-1", model: "deepseek-v4-pro", effort: "max" }),
      runCli({ ...input, model: "deepseek-v4-pro", effort: "off" }),
      runCli(input),
    ])
    await assert.rejects(runCli({ ...input, session: "session-timeout", timeoutMs: 200 }), TurnTimeoutError)
    assert.equal(a.session, "session-1")
    const off = ["dsh-off-github.yml", "dsh-off-playwright.yml", "dsh-off-browse.yml", "dsh-off-blender.yml", "dsh-off-comsol.yml"]
    assert.deepEqual(JSON.parse(a.text), {
      model: "deepseek-v4-pro",
      effort: "max",
      provider: "deepseek-account",
      patches: [...off, "dsh-mcp-gateway.yml", "dsh-login.yml", "dsh-model.yml"],
    })
    assert.deepEqual(JSON.parse(b.text), {
      model: "deepseek-v4-pro",
      effort: "off",
      provider: "deepseek-official",
      patches: [...off, "dsh-mcp-gateway.yml", "dsh-model.yml"],
    })
    assert.deepEqual(JSON.parse(c.text), { patches: [...off, "dsh-mcp-gateway.yml"] })
  } finally {
    if (original === undefined) delete process.env.ROOMS_DSH
    else process.env.ROOMS_DSH = original
    await rm(dir, { recursive: true, force: true, maxRetries: 18, retryDelay: 100 })
  }
})

test("用量统一为含缓存的输入与含推理的输出，Codex 续接按历史差值计算", () => {
  const stream = new Stream()
  stream.read(
    "codex",
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 50, output_tokens: 15, cached_input_tokens: 20 },
    }),
  )
  const usageTotal = { input: 50, output: 15, cached: 20 }
  const resumed = { ...base, session: "session-1" }
  assert.deepEqual(stream.amounts(base), { usage: usageTotal, usageTotal })
  assert.deepEqual(stream.amounts(resumed), { usageTotal })
  assert.deepEqual(stream.amounts({ ...resumed, previousUsage: { input: 30, output: 10, cached: 13 } }), {
    usage: { input: 20, output: 5, cached: 7 },
    usageTotal,
  })
  assert.deepEqual(stream.amounts({ ...resumed, previousUsage: { ...usageTotal, input: 100 } }), { usageTotal })
  const oc = new Stream()
  const ds = new Stream()
  for (let i = 0; i < 2; i++) {
    oc.read(
      "opencode",
      JSON.stringify({
        type: "step_finish",
        part: { tokens: { input: 13, output: 2, reasoning: 3, cache: { read: 7, write: 0 } } },
      }),
    )
    ds.read(
      "deepseek-harness",
      JSON.stringify({
        type: "status",
        phase: "step_end",
        usage: { inputTokens: 12, outputTokens: 5, cacheReadTokens: 7, cacheWriteTokens: 1 },
      }),
    )
  }
  assert.deepEqual(oc.usage, { input: 40, output: 10, cached: 14 })
  assert.deepEqual(ds.usage, oc.usage)
  ds.read("deepseek-harness", '{"type":"status","phase":"step_end"}')
  assert.equal(ds.usage, undefined)
})

test("显式沙箱不允许静默降级，续接仍提交原生限制，摘要最多为只读", () => {
  for (const access of ["read-only", "workspace-write"] as const) {
    const args = argsFor({ ...base, access, session: "thread-01" })
    assert.equal(args[args.indexOf("--sandbox") + 1], access)
    assert.ok(args.indexOf("--sandbox") < args.indexOf("resume"))
    assert.equal(args[args.indexOf("--ask-for-approval") + 1], "never")
    assert.ok(args.includes("--ignore-user-config"))
    for (const runtime of ["opencode", "deepseek-harness"] as const) {
      if (restrictedAvailable()) assert.doesNotThrow(() => argsFor({ ...base, runtime, access }))
      else assert.throws(() => argsFor({ ...base, runtime, access }), /无法强制/)
    }
    const brief = argsFor({ ...base, access, briefOnly: true })
    assert.ok(brief.includes("read-only"))
    assert.ok(!brief.includes("workspace-write"))
  }
  assert.throws(() => argsFor({ ...base, access: "other" as CliInput["access"] }), /未知工具权限/)
})

test("精简工具仅作用于指定进程，保留沙箱、登录和模型参数", () => {
  const lean = argsFor({ ...base, localOnly: true, access: "read-only" })
  assert.ok(lean.includes("--no-subagents") && lean.includes("read-only") && lean.includes("plugins"))
  assert.ok(!argsFor(base).includes("--no-subagents"))
  const dsh = { ...base, runtime: "deepseek-harness" as const, login: true, model: "deepseek-flash", effort: "low" }
  const args = argsFor({ ...dsh, localOnly: true })
  for (const id of ["login", "model"]) assert.ok(args.some((v) => v.endsWith("dsh-" + id + ".yml")))
})

test("模型目录标明来源并按模型给出推理强度分档", () => {
  const oc = selectionOptions("opencode")
  assert.ok(oc.catalog.every((item) => item.id && item.name && item.source && Array.isArray(item.efforts)))
  const go = oc.catalog.find((item) => item.id.startsWith("opencode-go/"))
  if (go) assert.equal(go.source, "OpenCode Go 计划")
  const api = oc.catalog.find((item) => item.id.startsWith("opencode/"))
  if (api) assert.equal(api.source, "OpenCode API")
  const dsh = selectionOptions("deepseek-harness")
  assert.ok(dsh.catalog.every((item) => item.id && item.name && item.source === "DeepSeek API"))
  assert.ok(dsh.catalog.every((item) => item.efforts.join(",") === dsh.efforts.join(",")))
  if (dsh.catalog.length) assert.ok(dsh.catalog.some((item) => item.id === "deepseek-flash"))
  const cx = selectionOptions("codex")
  if (cx.catalog.length) assert.ok(cx.catalog.every((item) => item.source === "Codex 账户" && item.efforts.length > 0))
})

test("OpenCode 目录解析支持多级斜杠与 @ 模型 ID", () => {
  const rows = parseOpencodeModels(
    "opencode-go/gpt-5.6-luna\nopenrouter/moonshotai/kimi-k3\nllmgateway-providers/foo/bar@v1\n坏行 without slash\n",
    {},
    {},
  )
  assert.deepEqual(
    rows.map((row) => [row.id, row.provider, row.name]),
    [
      ["opencode-go/gpt-5.6-luna", "opencode-go", "gpt-5.6-luna"],
      ["openrouter/moonshotai/kimi-k3", "openrouter", "moonshotai/kimi-k3"],
      ["llmgateway-providers/foo/bar@v1", "llmgateway-providers", "foo/bar@v1"],
    ],
  )
  assert.equal(rows[0].source, "OpenCode Go 计划")
  assert.doesNotThrow(() => validateSelection("opencode", rows[1].id, "high"))
  const local = {
    "opencode-go": {
      models: {
        "deepseek-v4.1-flash": {
          name: "DeepSeek V4.1 Flash 1017",
          reasoning_options: [{ type: "effort", values: ["low", "high"] }],
        },
      },
    },
  }
  const live = {
    "opencode-go": {
      models: {
        "deepseek-v4.1-flash": {
          name: "DeepSeek V4.1 Flash 1214",
          reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }],
        },
      },
    },
  }
  const fresh = parseOpencodeModels("opencode-go/deepseek-v4.1-flash", mergeOpencodeMeta(local, live), {})
  assert.equal(fresh[0].name, "DeepSeek V4.1 Flash 1214")
  assert.deepEqual(fresh[0].efforts, ["low", "high", "max"])
})

test("MCP 按需启用：DSH 只禁用未勾选服务，Codex 按配置覆盖 enabled，OpenCode 未勾选默认关闭", () => {
  const dsh = { ...base, runtime: "deepseek-harness" as const, mcp: ["github", "browse"] }
  const args = argsFor(dsh)
  const patches = args.filter((x) => x.endsWith(".yml")).map((x) => x.split(/[\\/]/).at(-1))
  assert.deepEqual(patches, ["dsh-off-playwright.yml", "dsh-off-blender.yml", "dsh-off-comsol.yml", "dsh-mcp-gateway.yml"])
  const none = argsFor({ ...base, runtime: "deepseek-harness" })
  assert.equal(none.filter((x) => x.endsWith(".yml")).length, 6)

  const codex = argsFor({
    ...base,
    mcp: ["godot-mcp"],
    mcpServers: ["godot-mcp", "node_repl"],
  })
  assert.ok(codex.includes("mcp_servers.godot-mcp.enabled=true"))
  assert.ok(codex.includes("mcp_servers.node_repl.enabled=false"))
  assert.ok(codex.some((x) => x.startsWith("mcp_servers.rooms.env=")))
  const refused = argsFor({ ...base, mcpServers: ["bad name"] })
  assert.equal(refused.filter((x) => /^mcp_servers\.bad/.test(x)).length, 0)
  assert.ok(refused.some((x) => x.startsWith("mcp_servers.rooms.env=")))

  const global = {
    mcp: {
      github: { type: "local", command: ["a"], enabled: true },
      comsol: { type: "local", command: ["b"], enabled: true },
      servers: { browse: { type: "local", command: ["c"], enabled: true } },
    },
  }
  const config = opencodeMcpConfig({}, global, ["github", "browse"])
  assert.equal(config.mcp.github.enabled, true)
  assert.equal("disabled" in config.mcp.github, false)
  assert.equal(config.mcp.comsol.enabled, false)
  assert.equal(config.mcp.comsol.disabled, true)
  assert.equal(config.mcp.servers.browse.enabled, true)
  assert.equal(config.mcp.servers.browse.disabled, undefined)
  assert.equal(config.mcp["godot-ai"].enabled, false)
  const plain = opencodeMcpConfig({}, global, [])
  assert.equal(plain.mcp.github.enabled, false)
  assert.equal(plain.mcp.servers.browse.enabled, false)
})
