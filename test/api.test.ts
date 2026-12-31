import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import {
  fetchApiModels,
  loadApiProviders,
  normalizeBaseUrl,
  normalizeProvider,
  publicProvider,
  saveApiProviders,
  type ApiProvider,
} from "../src/api.ts"
import {
  argsFor,
  configureApis,
  isRuntime,
  runCli,
  runtimeList,
  runtimeName,
  selectionOptions,
  validateAccess,
  validateSelection,
  type CliInput,
} from "../src/cli.ts"
import { Workbench } from "../src/workbench.ts"
import { tmpdir } from "./temp.ts"

type Recorded = { method: string; url: string; headers: any; body: any }
type Reply = { status?: number; json?: unknown; text?: string }
async function startServer(handler: (req: Recorded) => Reply | Promise<Reply>) {
  const requests: Recorded[] = []
  const server = createServer((req, res) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (chunk) => (raw += chunk))
    req.on("end", async () => {
      let body: any
      try {
        body = raw ? JSON.parse(raw) : undefined
      } catch {}
      const record = { method: req.method || "", url: req.url || "", headers: req.headers, body }
      requests.push(record)
      try {
        const reply = await handler(record)
        const status = reply.status ?? 200
        if (reply.json !== undefined) {
          res.writeHead(status, { "Content-Type": "application/json" })
          res.end(JSON.stringify(reply.json))
        } else {
          res.writeHead(status, { "Content-Type": "text/plain" })
          res.end(reply.text || "")
        }
      } catch (err) {
        res.writeHead(500, { "Content-Type": "text/plain" })
        res.end(String(err))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as { port: number }).port
  return {
    base: "http://127.0.0.1:" + port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const base: CliInput = {
  runtime: "codex",
  cwd: process.cwd(),
  signal: new AbortController().signal,
  prompt: "请处理",
  preview: () => {},
}

test("API 地址与接入配置校验：规范化地址、密钥保留与脱敏", () => {
  assert.equal(normalizeBaseUrl("https://api.openai.com/v1/"), "https://api.openai.com/v1")
  assert.equal(normalizeBaseUrl("https://api.deepseek.com/chat/completions"), "https://api.deepseek.com")
  assert.equal(normalizeBaseUrl("https://api.anthropic.com/v1/messages/"), "https://api.anthropic.com/v1")
  assert.throws(() => normalizeBaseUrl("ftp://example.com"), /http/)
  assert.throws(() => normalizeBaseUrl("https://user:pass@example.com/v1"), /账号或密钥/)
  assert.throws(() => normalizeBaseUrl("not a url"), /API 地址/)
  assert.throws(() => normalizeBaseUrl("no-scheme.example/v1"), /http/)
  const first = normalizeProvider(
    { name: "DeepSeek", protocol: "openai", baseUrl: "https://api.deepseek.com/", apiKey: "sk-secret-1234", models: ["deepseek-v4-pro", "bad name", "deepseek-v4-pro"] },
    undefined,
    new Set(),
  )
  assert.equal(first.id, "deepseek")
  assert.deepEqual(first.models, ["deepseek-v4-pro"])
  assert.equal(first.baseUrl, "https://api.deepseek.com")
  const pub = publicProvider(first)
  assert.equal(pub.runtime, "api-deepseek")
  assert.equal(pub.hasKey, true)
  assert.equal(pub.keyHint, "尾号 1234")
  assert.ok(!("apiKey" in pub) && !JSON.stringify(pub).includes("sk-secret-1234"))
  const shortKey = normalizeProvider({ name: "短密钥", protocol: "openai", baseUrl: "https://example.com/v1", apiKey: "sk1" }, undefined, new Set())
  const shortPub = publicProvider(shortKey)
  assert.equal(shortPub.keyHint, "已保存")
  assert.ok(!JSON.stringify(shortPub).includes("sk1"))
  const edited = normalizeProvider(
    { id: "deepseek", name: "DeepSeek 2", protocol: "openai", baseUrl: "https://api.deepseek.com", apiKey: "", clearKey: false },
    first,
    new Set(["deepseek"]),
  )
  assert.equal(edited.apiKey, "sk-secret-1234")
  assert.deepEqual(edited.models, ["deepseek-v4-pro"])
  const cleared = normalizeProvider(
    { id: "deepseek", name: "DeepSeek 2", protocol: "openai", baseUrl: "https://api.deepseek.com", clearKey: true },
    first,
    new Set(["deepseek"]),
  )
  assert.equal(cleared.apiKey, "")
  const chinese = normalizeProvider({ name: "本地模型", protocol: "anthropic", baseUrl: "http://127.0.0.1:11434/v1" }, undefined, new Set())
  assert.match(chinese.id, /^api-[a-f0-9]+$/)
  assert.throws(() => normalizeProvider({ name: "", protocol: "openai", baseUrl: "https://a.com" }), /名称/)
  assert.throws(() => normalizeProvider({ name: "x", protocol: "other", baseUrl: "https://a.com" }), /协议/)
})

test("从 API 获取模型列表：OpenAI 兼容与 Anthropic 分页、认证与错误信息", async () => {
  const server = await startServer((req) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      if (req.headers.authorization !== "Bearer sk-ok") return { status: 401, json: { error: { message: "Incorrect API key provided: sk-bad" } } }
      return { json: { object: "list", data: [{ id: "gpt-b" }, { id: "gpt-a" }, { id: "gpt-a" }] } }
    }
    if (req.method === "GET" && req.url.startsWith("/anthropic/models")) {
      if (req.headers["x-api-key"] !== "ak-ok" || !req.headers["anthropic-version"]) return { status: 401, json: { error: "bad" } }
      if (req.url.includes("after_id=model-2")) return { json: { data: [{ id: "claude-3", display_name: "Claude 3" }], has_more: false } }
      return { json: { data: [{ id: "claude-2" }, { id: "claude-1" }], has_more: true, last_id: "model-2" } }
    }
    return { status: 404, json: { error: "not found" } }
  })
  try {
    assert.deepEqual(await fetchApiModels({ protocol: "openai", baseUrl: server.base + "/v1", apiKey: "sk-ok" }), ["gpt-a", "gpt-b"])
    await assert.rejects(fetchApiModels({ protocol: "openai", baseUrl: server.base + "/v1", apiKey: "sk-bad" }), (err: Error) => {
      assert.match(err.message, /认证失败/)
      assert.ok(!err.message.includes("sk-bad"))
      return true
    })
    assert.deepEqual(await fetchApiModels({ protocol: "anthropic", baseUrl: server.base + "/anthropic", apiKey: "ak-ok" }), ["claude-1", "claude-2", "claude-3"])
    await assert.rejects(fetchApiModels({ protocol: "openai", baseUrl: server.base + "/missing" }), /404/)
    const seen = server.requests.map((req) => req.url)
    assert.ok(seen.includes("/v1/models") && seen.some((url) => url.includes("/anthropic/models?limit=100")))
  } finally {
    await server.close()
  }
})

test("OpenAI 兼容 API 成员：工具循环、文件写入、命令执行、密钥隔离、续接与用量", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-agent-"))
  const project = join(dir, "project")
  mkdirSync(project)
  let phase: "first" | "second" | "brief" | "fallback" | "auth" = "first"
  let lastRequests: Recorded[] = []
  const server = await startServer((req) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return { status: 404, json: { error: "not found" } }
    if (req.headers.authorization !== "Bearer sk-ok-123") return { status: 401, json: { error: { message: "Incorrect API key provided: sk-ok-123" } } }
    lastRequests.push(req)
    const body = req.body
    if (phase === "auth") return { status: 401, json: { error: { message: "invalid api key" } } }
    if (phase === "brief") {
      assert.equal(body.tools, undefined)
      assert.match(body.messages[0].content, /不要调用任何工具/)
      return { json: { choices: [{ message: { role: "assistant", content: "摘要结果" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 4 } } }
    }
    if (phase === "fallback") {
      if (Array.isArray(body.tools) && body.tools.length) return { status: 400, json: { error: { message: "tools are not supported by this model" } } }
      return { json: { choices: [{ message: { role: "assistant", content: "纯聊天回复" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } } }
    }
    if (phase === "first") {
      if (body.messages.length === 2) {
        assert.ok(Array.isArray(body.tools) && body.tools.length === 5)
        assert.equal(body.messages[0].role, "system")
        assert.equal(body.messages[1].content, "请创建文件")
        return {
          json: {
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  reasoning_content: "先写文件再验证",
                  tool_calls: [
                    { id: "call_1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "hello.txt", content: "你好 API" }) } },
                    { id: "call_2", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "node -p \"process.env.ROOMS_API_KEY || 'none'\"" }) } },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } },
          },
        }
      }
      const assistant = body.messages.find((m: any) => m.role === "assistant" && m.tool_calls)
      assert.equal(assistant.reasoning_content, "先写文件再验证")
      const tools = body.messages.filter((m: any) => m.role === "tool")
      assert.ok(tools.length === 2 || tools.length === 3)
      assert.match(tools[0].content, /已写入 hello\.txt/)
      assert.equal(tools[0].tool_call_id, "call_1")
      const commandResult = tools[1].content
      assert.match(commandResult, /\[exit 0\]/)
      assert.ok(!commandResult.includes("sk-ok-123") && !commandResult.includes("ROOMS_API_KEY"), "命令环境不应包含 API 密钥")
      assert.match(commandResult, /none/i)
      if (tools.length === 2) {
        assert.equal(body.messages[2].role, "assistant")
        assert.equal(body.messages[2].reasoning_content, "先写文件再验证")
        return {
          json: {
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "再改一处",
                  tool_calls: [
                    { id: "call_3", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "hello.txt", old_text: "你好", new_text: "Hello" }) } },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 60, completion_tokens: 10 },
          },
        }
      }
      assert.match(tools[2].content, /已修改 hello\.txt/)
      return {
        json: {
          choices: [{ message: { role: "assistant", content: "任务完成，已写入并修改 hello.txt" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 150, completion_tokens: 30 },
        },
      }
    }
    // second turn resumes the same session
    assert.equal(body.messages[1].content, "请创建文件")
    assert.ok(body.messages.some((m: any) => m.role === "assistant" && m.content === "任务完成，已写入并修改 hello.txt"))
    assert.equal(body.messages.at(-1).content, "继续完善")
    return {
      json: {
        choices: [{ message: { role: "assistant", content: "第二轮完成" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 40, completion_tokens: 6 },
      },
    }
  })
  const stateDir = join(dir, "api-sessions")
  const provider: ApiProvider = {
    id: "mock",
    name: "Mock",
    protocol: "openai",
    baseUrl: server.base + "/v1",
    apiKey: "sk-ok-123",
    models: ["mock-model"],
  }
  try {
    configureApis([provider], stateDir)
    assert.ok(isRuntime("api-mock") && runtimeList().includes("api-mock"))
    assert.equal(runtimeName("api-mock"), "Mock · API")
    const options = selectionOptions("api-mock")
    assert.deepEqual(options.models, ["mock-model"])
    assert.equal(options.freeModel, false)
    assert.match(options.hint, /chat\/completions|127\.0\.0\.1/)
    assert.doesNotThrow(() => validateSelection("api-mock", "", ""))
    assert.doesNotThrow(() => validateSelection("api-mock", "mock-model", ""))
    assert.throws(() => validateSelection("api-mock", "ok", "high"), /不支持这种推理强度/)
    assert.throws(() => validateAccess("api-mock", "read-only"), /原有权限/)
    assert.deepEqual(argsFor({ ...base, runtime: "api-mock" }).slice(-1), [join(import.meta.dirname, "..", "src", "api-agent.ts")])
    assert.equal(argsFor({ ...base, runtime: "api-mock" })[0], "--use-env-proxy")

    const input: CliInput = { ...base, runtime: "api-mock", cwd: project, prompt: "请创建文件" }
    const first = await runCli(input)
    assert.match(first.session, /^api-[a-f0-9-]+$/)
    assert.equal(first.text, "任务完成，已写入并修改 hello.txt")
    assert.equal(readFileSync(join(project, "hello.txt"), "utf8"), "Hello API")
    assert.deepEqual(first.usage, { input: 310, output: 60, cached: 10 })
    assert.ok(existsSync(join(stateDir, first.session + ".json")))
    assert.equal(phase, "first")

    phase = "second"
    lastRequests = []
    const second = await runCli({ ...input, prompt: "继续完善", session: first.session })
    assert.equal(second.session, first.session)
    assert.equal(second.text, "第二轮完成")
    assert.deepEqual(second.usage, { input: 40, output: 6, cached: 0 })
    assert.ok(lastRequests.length >= 1)

    phase = "brief"
    const brief = await runCli({ ...input, prompt: "请摘要", briefOnly: true })
    assert.equal(brief.text, "摘要结果")
    assert.notEqual(brief.session, first.session)
    assert.ok(!existsSync(join(stateDir, brief.session + ".json")))

    phase = "fallback"
    const fallback = await runCli({ ...input, prompt: "只聊天" })
    assert.match(fallback.text, /^纯聊天回复/)
    assert.match(fallback.text, /不支持工具调用/)

    phase = "auth"
    await assert.rejects(runCli({ ...input, prompt: "会失败" }), /认证失败/)
  } finally {
    configureApis([])
    await server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("Anthropic Messages API 成员：tool_use / tool_result 续接与缓存用量", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-anth-"))
  const project = join(dir, "project")
  mkdirSync(project)
  const server = await startServer((req) => {
    if (req.method !== "POST" || req.url !== "/v1/messages") return { status: 404, json: { error: "not found" } }
    if (req.headers["x-api-key"] !== "ak-ok" || !req.headers["anthropic-version"]) return { status: 401, json: { error: "bad headers" } }
    const body = req.body
    assert.equal(typeof body.system, "string")
    assert.equal(body.max_tokens > 0, true)
    assert.ok(Array.isArray(body.tools) && body.tools.some((tool: any) => tool.name === "read_file" && tool.input_schema?.type === "object"))
    if (body.messages.length === 1) {
      assert.equal(body.messages[0].role, "user")
      assert.equal(body.messages[0].content, "创建 Anthropic 文件")
      return {
        json: {
          type: "message",
          role: "assistant",
          content: [
            { type: "text", text: "先写文件" },
            { type: "tool_use", id: "toolu_1", name: "write_file", input: { path: "a.txt", content: "anthropic" } },
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 },
        },
      }
    }
    const assistant = body.messages[1]
    assert.equal(assistant.role, "assistant")
    assert.equal(assistant.content[1].type, "tool_use")
    assert.equal(assistant.content[1].id, "toolu_1")
    const last = body.messages[2]
    assert.equal(last.role, "user")
    assert.equal(last.content[0].type, "tool_result")
    assert.equal(last.content[0].tool_use_id, "toolu_1")
    assert.match(last.content[0].content, /已写入 a\.txt/)
    return {
      json: {
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "Anthropic 完成" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 20, output_tokens: 8 },
      },
    }
  })
  try {
    configureApis(
      [{ id: "anth", name: "Anthropic Test", protocol: "anthropic", baseUrl: server.base + "/v1", apiKey: "ak-ok", models: ["claude-x"] }],
      join(dir, "sessions"),
    )
    const result = await runCli({ ...base, runtime: "api-anth", cwd: project, prompt: "创建 Anthropic 文件" })
    assert.equal(result.text, "Anthropic 完成")
    assert.equal(readFileSync(join(project, "a.txt"), "utf8"), "anthropic")
    assert.deepEqual(result.usage, { input: 35, output: 13, cached: 3 })
    assert.match(result.session, /^api-/)
  } finally {
    configureApis([])
    await server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("API 成员文件工具拒绝目录联接、允许 .. 文件名，命令不继承自定义凭据环境变量", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-sec-"))
  const project = join(dir, "project")
  const outside = join(dir, "outside")
  mkdirSync(project)
  mkdirSync(outside)
  let junction = false
  try {
    symlinkSync(outside, join(project, "linkdir"), process.platform === "win32" ? "junction" : "dir")
    junction = true
  } catch {}
  const server = await startServer((req) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return { status: 404, json: { error: "not found" } }
    const body = req.body
    if (body.messages.length === 2) {
      return {
        json: {
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: "c1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "..notes.txt", content: "ok" }) } },
                  { id: "c2", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "linkdir/evil.txt", content: "bad" }) } },
                  { id: "c3", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "node -p \"process.env.GH_TOKEN || 'none'\"" }) } },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        },
      }
    }
    const tools = body.messages.filter((m: any) => m.role === "tool")
    assert.match(tools[0].content, /已写入 \.\.notes\.txt/)
    if (junction) {
      assert.match(tools[1].content, /错误：.*符号链接/)
      assert.equal(existsSync(join(outside, "evil.txt")), false)
    }
    assert.match(tools[2].content, /none/)
    assert.ok(!tools[2].content.includes("ghp_fake_secret_value"))
    return {
      json: {
        choices: [{ message: { role: "assistant", content: "安全测试完成" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 4 },
      },
    }
  })
  const original = process.env.GH_TOKEN
  try {
    process.env.GH_TOKEN = "ghp_fake_secret_value"
    configureApis([{ id: "sec", name: "Sec", protocol: "openai", baseUrl: server.base + "/v1", apiKey: "sk-sec-123456789", models: ["m"] }], join(dir, "sessions"))
    const result = await runCli({ ...base, runtime: "api-sec", cwd: project, prompt: "测试安全边界" })
    assert.equal(result.text, "安全测试完成")
    assert.equal(readFileSync(join(project, "..notes.txt"), "utf8"), "ok")
  } finally {
    if (original === undefined) delete process.env.GH_TOKEN
    else process.env.GH_TOKEN = original
    configureApis([])
    await server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("API 协议切换后自动丢弃不兼容的旧会话历史", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-switch-"))
  const project = join(dir, "project")
  mkdirSync(project)
  const server = await startServer((req) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions")
      return { json: { choices: [{ message: { role: "assistant", content: "第一轮" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } } }
    if (req.method === "POST" && req.url === "/v1/messages") {
      assert.equal(req.body.messages.length, 1, "协议改变后不应沿用旧协议的历史消息")
      assert.equal(req.body.messages[0].role, "user")
      assert.equal(req.headers["x-api-key"], "ak-new")
      return {
        json: {
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: "第二轮 Anthropic" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 6, output_tokens: 3 },
        },
      }
    }
    return { status: 404, json: { error: "not found" } }
  })
  const stateDir = join(dir, "sessions")
  try {
    configureApis([{ id: "switch", name: "Switch", protocol: "openai", baseUrl: server.base + "/v1", apiKey: "sk-old-123456789", models: ["m"] }], stateDir)
    const first = await runCli({ ...base, runtime: "api-switch", cwd: project, prompt: "第一条" })
    assert.equal(first.text, "第一轮")
    configureApis([{ id: "switch", name: "Switch", protocol: "anthropic", baseUrl: server.base + "/v1", apiKey: "ak-new", models: ["m"] }], stateDir)
    const second = await runCli({ ...base, runtime: "api-switch", cwd: project, prompt: "第二条", session: first.session })
    assert.equal(second.session, first.session)
    assert.equal(second.text, "第二轮 Anthropic")
    assert.deepEqual(second.usage, { input: 6, output: 3, cached: 0 })
  } finally {
    configureApis([])
    await server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("工作台 API 接入：获取模型、保存脱敏、成员可用、占用时阻止删除", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-wb-"))
  const project = join(dir, "project")
  mkdirSync(project)
  const server = await startServer((req) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      if (req.headers.authorization !== "Bearer sk-wb-1234") return { status: 401, json: { error: "unauthorized" } }
      return { json: { data: [{ id: "wb-model-b" }, { id: "wb-model-a" }] } }
    }
    return { status: 404, json: { error: "not found" } }
  })
  const app = await Workbench.open(join(dir, "data"), project, async () => ({ text: "ok", session: "s-1" }))
  try {
    const fetched = await app.action({ op: "apiFetchModels", protocol: "openai", baseUrl: server.base + "/v1", apiKey: "sk-wb-1234" })
    assert.deepEqual(fetched.models, ["wb-model-a", "wb-model-b"])
    await assert.rejects(
      app.action({ op: "apiFetchModels", protocol: "openai", baseUrl: server.base + "/v1", apiKey: "sk-wrong-9999" }),
      /认证失败/,
    )
    const saved = await app.action({
      op: "apiSaveProvider",
      provider: { name: "Workbench API", protocol: "openai", baseUrl: server.base + "/v1/", apiKey: "sk-wb-1234", models: fetched.models },
    })
    assert.ok(!JSON.stringify(saved).includes("sk-wb-1234"), "快照不能泄露 API Key")
    const provider = saved.api.providers.find((x: any) => x.name === "Workbench API")
    assert.ok(provider && provider.hasKey && provider.models.length === 2)
    const tool = saved.tools.find((t: any) => t.runtime === "api-" + provider.id)
    assert.equal(tool.path, "内置 API 客户端 · OpenAI 兼容")
    assert.equal(tool.freeModel, false)
    assert.deepEqual(tool.models, ["wb-model-a", "wb-model-b"])
    assert.equal(tool.api, true)
    assert.equal(validationGuard(tool), true)
    const stored = loadApiProviders(join(dir, "data"))
    assert.equal(stored[0].apiKey, "sk-wb-1234")
    assert.equal(stored[0].baseUrl, server.base + "/v1")

    const created = await app.action({
      op: "create",
      name: "API 房间",
      directory: project,
      team: [tool.runtime],
      leader: tool.runtime,
    })
    assert.equal(created.detail.members[0].agent.runtime, tool.runtime)
    assert.equal(created.detail.members[0].name, "Workbench API · API")
    await assert.rejects(app.action({ op: "apiDeleteProvider", id: provider.id }), /仍有成员或团队设计/)

    const removed = await app.action({ op: "remove", room: created.detail.room.id, member: created.detail.members[0].id })
    assert.equal(removed.detail.members.filter((m: any) => !m.leftAt).length, 0)
    const edited = await app.action({
      op: "apiSaveProvider",
      provider: { id: provider.id, name: "Workbench API 2", protocol: "openai", baseUrl: server.base + "/v1", apiKey: "", models: ["wb-model-a"] },
    })
    const editedProvider = edited.api.providers.find((x: any) => x.id === provider.id)
    assert.equal(editedProvider.name, "Workbench API 2")
    assert.equal(editedProvider.hasKey, true)
    assert.deepEqual(editedProvider.models, ["wb-model-a"])
    assert.equal(loadApiProviders(join(dir, "data"))[0].apiKey, "sk-wb-1234")
    const deleted = await app.action({ op: "apiDeleteProvider", id: provider.id })
    assert.equal(deleted.api.providers.length, 0)
    assert.ok(!deleted.tools.some((t: any) => t.runtime === tool.runtime))
    saveApiProviders(join(dir, "data"), [])
  } finally {
    await app.close()
    configureApis([])
    await server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function validationGuard(tool: any) {
  return tool.api === true && tool.restricted === false && Array.isArray(tool.mcp) && tool.mcp.length === 0
}
