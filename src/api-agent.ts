import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { ApiProtocol } from "./api.ts"

type UsageDelta = { input: number; output: number; cached: number; written: number }
type ApiFailure = Error & { status?: number; body?: string; toolUnsupported?: boolean }
type ToolCall = { id: string; name: string; rawArgs: string; input: any }
type Config = { protocol: ApiProtocol; baseUrl: string; apiKey: string; model: string; timeoutMs: number }

const cwd = resolve(process.cwd())
const emit = (event: Record<string, unknown>) => {
  process.stdout.write(JSON.stringify(event) + "\n")
}
const clamp = (value: number, min: number, max: number, fallback: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
function sleep(ms: number) {
  return new Promise((done) => setTimeout(done, ms))
}
function truncate(text: string, max: number) {
  if (text.length <= max) return text
  return text.slice(0, max - 40) + "\n…（已截断，原长 " + text.length + " 字符）"
}
function redact(text: string, secret: string) {
  return secret && secret.length >= 4 ? text.split(secret).join("***") : text
}

const toolDefs = [
  {
    name: "read_file",
    description: "读取当前项目目录内的文本文件，返回带行号的内容。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对项目目录的文件路径，也可使用目录内的绝对路径" },
        offset: { type: "integer", description: "起始行号，从 1 开始，默认 1" },
        limit: { type: "integer", description: "读取行数，默认 200，最大 500" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "在项目目录内创建或完整覆盖文本文件（UTF-8），会自动创建父目录。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对项目目录的文件路径" },
        content: { type: "string", description: "要写入的完整文本内容" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit_file",
    description: "在项目目录内的文本文件中，把一段精确匹配的原文替换为新文本。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对项目目录的文件路径" },
        old_text: { type: "string", description: "要查找的原文，需与文件内容完全一致" },
        new_text: { type: "string", description: "替换后的文本" },
        replace_all: { type: "boolean", description: "为 true 时替换全部匹配项，默认 false" },
      },
      required: ["path", "old_text", "new_text"],
    },
  },
  {
    name: "list_files",
    description: "列出当前项目目录下的文件和文件夹，跳过 .git、node_modules 等大目录。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对项目目录的子目录，默认项目根目录" },
        depth: { type: "integer", description: "递归层数，1–3，默认 2" },
      },
    },
  },
  {
    name: "run_command",
    description: "在当前项目目录执行一条 shell 命令并返回退出码与输出。适用于运行测试、构建、搜索、Git 等。",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "要执行的完整命令" },
        timeout_sec: { type: "integer", description: "超时秒数，1–300，默认 120" },
      },
      required: ["command"],
    },
  },
] as const

const outside = (rel: string) => rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)
function insidePath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw Error("缺少文件路径 path")
  if (raw.length > 1024 || raw.includes("\0")) throw Error("路径格式不正确")
  const root = resolve(cwd)
  const target = isAbsolute(raw) ? resolve(raw) : resolve(root, raw)
  const rel = relative(root, target)
  if (outside(rel)) throw Error("路径超出当前项目目录：" + raw)
  const parts = rel ? rel.split(sep).filter(Boolean) : []
  let current = root
  for (const part of parts) {
    current = join(current, part)
    let info
    try {
      info = lstatSync(current)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") break
      throw Error("无法验证路径，已拒绝访问：" + raw)
    }
    if (info.isSymbolicLink()) throw Error("路径包含符号链接或目录联接，已拒绝访问：" + raw)
  }
  return target
}
function readFileTool(args: any) {
  const file = insidePath(args.path)
  const info = statSync(file, { throwIfNoEntry: false })
  if (!info?.isFile()) throw Error("文件不存在：" + args.path)
  if (info.size > 4 * 1024 * 1024) throw Error("文件超过 4MB，请用 run_command 分块查看")
  const lines = readFileSync(file, "utf8").split(/\r?\n/)
  const offset = clamp(Number(args.offset ?? 1), 1, Math.max(1, lines.length), 1)
  const limit = clamp(Number(args.limit ?? 200), 1, 500, 200)
  const end = Math.min(lines.length, offset - 1 + limit)
  let out = lines
    .slice(offset - 1, end)
    .map((line, index) => offset + index + ": " + (line.length > 2000 ? line.slice(0, 2000) + "…" : line))
    .join("\n")
  if (end < lines.length) out += "\n…（共 " + lines.length + " 行，已显示到第 " + end + " 行）"
  return truncate(out, 30000)
}
function writeFileTool(args: any) {
  const file = insidePath(args.path)
  if (typeof args.content !== "string") throw Error("缺少文件内容 content")
  const bytes = Buffer.byteLength(args.content)
  if (bytes > 2 * 1024 * 1024) throw Error("写入内容超过 2MB")
  if (statSync(file, { throwIfNoEntry: false })?.isDirectory()) throw Error("目标路径是目录：" + args.path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, args.content, "utf8")
  return "已写入 " + (relative(cwd, file) || ".") + "（" + bytes + " 字节）"
}
function editFileTool(args: any) {
  const file = insidePath(args.path)
  if (typeof args.old_text !== "string" || !args.old_text) throw Error("缺少要查找的原文 old_text")
  if (typeof args.new_text !== "string") throw Error("缺少替换后的文本 new_text")
  const info = statSync(file, { throwIfNoEntry: false })
  if (!info?.isFile()) throw Error("文件不存在：" + args.path)
  if (info.size > 8 * 1024 * 1024) throw Error("文件超过 8MB，无法直接编辑，请用 run_command 处理")
  const content = readFileSync(file, "utf8")
  const parts = content.split(args.old_text)
  const count = parts.length - 1
  if (!count) throw Error("未找到 old_text 指定的内容，请先读取文件确认原文")
  if (count > 1 && args.replace_all !== true)
    throw Error("old_text 匹配到 " + count + " 处，请提供更长的唯一片段或设置 replace_all=true")
  const next =
    args.replace_all === true ? parts.join(args.new_text) : parts[0] + args.new_text + parts.slice(1).join(args.old_text)
  writeFileSync(file, next, "utf8")
  return "已修改 " + (relative(cwd, file) || ".") + "（" + (args.replace_all === true ? count : 1) + " 处）"
}
function listFilesTool(args: any) {
  const base = args?.path ? insidePath(args.path) : cwd
  if (!statSync(base, { throwIfNoEntry: false })?.isDirectory()) throw Error("目录不存在：" + (args?.path || "."))
  const maxDepth = clamp(Number(args?.depth ?? 2), 1, 3, 2)
  const skip = new Set([".git", "node_modules", ".venv", "__pycache__", ".next", ".turbo", ".cache"])
  const lines: string[] = []
  let more = false
  const walk = (dir: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "zh-CN", { numeric: true }))
    for (const entry of entries) {
      if (lines.length >= 400) {
        more = true
        return
      }
      if (skip.has(entry.name) || entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      const rel = relative(cwd, full) || "."
      if (entry.isDirectory()) {
        lines.push(rel + "/")
        if (depth < maxDepth) walk(full, depth + 1)
        if (more) return
      } else if (entry.isFile()) {
        let size = 0
        try {
          size = statSync(full).size
        } catch {}
        lines.push(rel + " (" + size + " 字节)")
      }
    }
  }
  walk(base, 1)
  if (more) lines.push("…（条目过多，仅显示前 400 项）")
  return lines.join("\n") || "(空目录)"
}
function runCommandTool(args: any): Promise<string> {
  if (typeof args.command !== "string" || !args.command.trim()) throw Error("缺少要执行的命令 command")
  if (args.command.length > 8000) throw Error("命令过长")
  const timeout = clamp(Number(args.timeout_sec ?? 120), 1, 300, 120)
  const allowedEnv = [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "windir",
    "ComSpec",
    "SystemDrive",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramData",
    "USERNAME",
    "USERDOMAIN",
    "HOMEDRIVE",
    "HOMEPATH",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
    "LANG",
    "LC_ALL",
    "TERM",
    "JAVA_HOME",
    "MAVEN_HOME",
    "GRADLE_HOME",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GOPATH",
    "GOROOT",
    "NODE_PATH",
    "NVM_HOME",
    "NVM_SYMLINK",
    "VOLTA_HOME",
    "PNPM_HOME",
    "BUN_INSTALL",
    "DENO_DIR",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
  ]
  const env: Record<string, string | undefined> = {}
  for (const key of allowedEnv) if (process.env[key] !== undefined) env[key] = process.env[key]
  env.PYTHONIOENCODING = "utf-8"
  const win = process.platform === "win32"
  const command = win ? "chcp 65001>nul & " + args.command : args.command
  return new Promise((done) => {
    const child = win
      ? spawn(join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), ["/d", "/s", "/c", '"' + command + '"'], {
          cwd,
          env,
          windowsHide: true,
          windowsVerbatimArguments: true,
          detached: false,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn("/bin/sh", ["-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    let finished = false
    let timedOut = false
    let killNote = ""
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const append = (chunk: string) => {
      output += chunk
      if (output.length > 240000) output = output.slice(-120000)
    }
    if (child.stdout) child.stdout.setEncoding("utf8")
    if (child.stderr) child.stderr.setEncoding("utf8")
    const killTree = (): boolean => {
      if (!child.pid) return false
      let ok = false
      if (win) {
        try {
          const result = spawnSync(
            join(env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
            ["/pid", String(child.pid), "/t", "/f"],
            { windowsHide: true, timeout: 5000, stdio: "ignore" },
          )
          ok = !result.error && result.status === 0
        } catch {}
      } else {
        try {
          process.kill(-child.pid, "SIGKILL")
          ok = true
        } catch {}
      }
      try {
        child.kill()
      } catch {}
      return ok
    }
    const finish = (code: number | string, note = "") => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (settleTimer) clearTimeout(settleTimer)
      done("[exit " + code + note + "]\n" + (truncate(output.trim(), 30000) || "(无输出)"))
    }
    const timer = setTimeout(() => {
      timedOut = true
      const killed = killTree()
      killNote = killed
        ? "，已超时并请求终止进程树（" + timeout + "s）"
        : "，已超时；进程树终止结果未确认（" + timeout + "s）"
      settleTimer = setTimeout(() => finish("超时", killNote), 1500)
    }, timeout * 1000)
    child.stdout?.on("data", append)
    child.stderr?.on("data", append)
    child.once("error", (err) => finish("未知", "\n[启动失败] " + err.message))
    child.once("close", (code) => {
      finish(timedOut ? "超时" : (code ?? "未知"), timedOut ? killNote : "")
    })
  })
}
async function executeTool(name: string, args: any, allow: boolean): Promise<string> {
  if (!allow) throw Error("本次任务不允许使用工具")
  const input = args && typeof args === "object" ? args : {}
  if (name === "read_file") return readFileTool(input)
  if (name === "write_file") return writeFileTool(input)
  if (name === "edit_file") return editFileTool(input)
  if (name === "list_files") return listFilesTool(input)
  if (name === "run_command") return runCommandTool(input)
  throw Error("未知工具：" + name)
}

function apiFailure(message: string, status: number, body: string): ApiFailure {
  const failure = Error(message) as ApiFailure
  failure.status = status
  failure.body = body
  failure.toolUnsupported =
    (status === 400 || status === 422) &&
    /(tools?|function[\s_-]?calling)/i.test(body) &&
    /(not supported|unsupported|does not support|不支持)/i.test(body) &&
    !/(tool arguments|tool[_ ]?call|tool[_ ]?use|tool[_ ]?result|tool schema|invalid tool|messages)/i.test(body)
  return failure
}
function httpError(status: number, body: string, secret: string) {
  const detail = (secret && secret.length < 4 ? "" : redact(body, secret)).replace(/\s+/g, " ").trim().slice(0, 400)
  const suffix = detail ? "：" + detail : ""
  const permanentQuota =
    /insufficient[_ ]?quota|quota.{0,24}(?:exceeded|exhausted|used up)|credit.{0,24}(?:balance|exhausted|insufficient)|balance.{0,24}(?:too low|insufficient)|billing|payment required|余额不足|额度(?:耗尽|用尽)/i.test(
      body,
    )
  if (status === 401 || status === 403) return "认证失败，请检查 API Key" + suffix
  if (status === 402 || (status === 429 && permanentQuota)) return "额度耗尽或余额不足，请检查模型账户" + suffix
  if (status === 404) return "接口或模型不存在（404），请检查 API 地址与模型名称" + suffix
  if (status === 429) return "请求受限或额度不足（429）" + suffix
  if (status >= 500) return "模型服务暂时不可用（HTTP " + status + "）"
  return "模型接口返回错误（HTTP " + status + "）" + suffix
}
function retryAfterMs(value: string | null): number | null {
  if (!value) return null
  const text = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(0, Math.round(Number(text) * 1000))
  const at = Date.parse(text)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null
}
async function postJson(cfg: Config, url: string, body: unknown): Promise<any> {
  let last: ApiFailure | undefined
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" }
      if (cfg.protocol === "anthropic") {
        headers["anthropic-version"] = "2023-06-01"
        if (cfg.apiKey) headers["x-api-key"] = cfg.apiKey
      } else if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey
      response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const timedOut = /timeout|aborted/i.test(message)
      throw apiFailure(
        timedOut
          ? "请求模型超时（" + Math.round(cfg.timeoutMs / 1000) + " 秒）；结果未知，请检查服务商用量或任务状态后再重试"
          : "连接模型服务失败：" + redact(message, cfg.apiKey).slice(0, 160),
        0,
        "",
      )
    }
    let text = ""
    try {
      text = await response.text()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw apiFailure("读取模型响应中断，结果未知，请检查服务商用量或任务状态后再重试：" + redact(message, cfg.apiKey).slice(0, 120), 0, "")
    }
    if (response.ok) {
      try {
        return JSON.parse(text)
      } catch {
        throw apiFailure("API 返回了无法解析的内容", response.status, text)
      }
    }
    last = apiFailure(httpError(response.status, text, cfg.apiKey), response.status, text)
    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
      const hinted = retryAfterMs(response.headers.get("retry-after"))
      const backoff = hinted !== null ? Math.min(hinted, 10000) : Math.min(800 * (attempt + 1) * (attempt + 1), 5000)
      await sleep(backoff + Math.floor(Math.random() * 300))
      continue
    }
    throw last
  }
  throw last || Error("请求模型失败")
}
function normalizeUsage(usage: any): UsageDelta | undefined {
  if (!usage || typeof usage !== "object") return undefined
  const input = Number(usage.input)
  const output = Number(usage.output)
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return undefined
  const cached = Number(usage.cached) || 0
  const written = Number(usage.written) || 0
  return { input, output, cached: Math.max(0, cached), written: Math.max(0, written) }
}
async function callOpenAI(cfg: Config, system: string, messages: any[], toolsEnabled: boolean) {
  const body: any = { model: cfg.model, messages: [{ role: "system", content: system }, ...messages], stream: false }
  if (toolsEnabled) {
    body.tools = toolDefs.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))
    body.tool_choice = "auto"
  }
  const data = await postJson(cfg, cfg.baseUrl + "/chat/completions", body)
  const choice = data?.choices?.[0]
  if (!choice || !choice.message || typeof choice.message !== "object") throw apiFailure("模型接口未返回有效回复", 200, "")
  const msg = choice.message
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
  const calls: ToolCall[] = rawCalls.map((tc: any) => ({
    id: typeof tc?.id === "string" && tc.id ? tc.id : "call_" + randomUUID().replace(/-/g, "").slice(0, 12),
    name: typeof tc?.function?.name === "string" ? tc.function.name : "",
    rawArgs: typeof tc?.function?.arguments === "string" ? tc.function.arguments : "{}",
    input: null,
  }))
  const text =
    typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("")
        : ""
  const assistant: any = { role: "assistant", content: msg.content ?? (calls.length ? null : "") }
  if (calls.length)
    assistant.tool_calls = calls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.rawArgs },
    }))
  if (msg.reasoning_content !== undefined && msg.reasoning_content !== null) assistant.reasoning_content = msg.reasoning_content
  let usage: UsageDelta | undefined
  const u = data?.usage
  if (u && typeof u === "object") {
    const prompt = Number(u.prompt_tokens ?? u.input_tokens)
    const completion = Number(u.completion_tokens ?? u.output_tokens)
    const cachedRaw = Number(u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0)
    const cached = Number.isFinite(cachedRaw) && cachedRaw > 0 ? cachedRaw : 0
    if (Number.isFinite(prompt) && Number.isFinite(completion) && prompt >= 0 && completion >= 0)
      usage = { input: Math.max(0, prompt - cached), output: completion, cached, written: 0 }
    else usage = normalizeUsage(u)
  }
  if (choice.finish_reason === "length" && !text.trim() && !calls.length)
    throw apiFailure("模型回复因输出长度限制为空，请换用输出更长的模型或缩短上下文", 200, "")
  return { assistant, text, calls, usage }
}
async function callAnthropic(cfg: Config, system: string, messages: any[], toolsEnabled: boolean) {
  const body: any = { model: cfg.model, max_tokens: 8192, system, messages }
  if (toolsEnabled)
    body.tools = toolDefs.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }))
  const data = await postJson(cfg, cfg.baseUrl + "/messages", body)
  const blocks = Array.isArray(data?.content) ? data.content : []
  if (!blocks.length && data?.type !== "message") throw apiFailure("模型接口未返回有效回复", 200, "")
  const text = blocks
    .filter((block: any) => block?.type === "text" && typeof block.text === "string")
    .map((block: any) => block.text)
    .join("")
  const calls: ToolCall[] = blocks
    .filter((block: any) => block?.type === "tool_use" && typeof block.name === "string")
    .map((block: any) => ({
      id: typeof block.id === "string" && block.id ? block.id : "toolu_" + randomUUID().replace(/-/g, "").slice(0, 12),
      name: block.name,
      rawArgs: "",
      input: block.input && typeof block.input === "object" ? block.input : {},
    }))
  const echo: any[] = []
  for (const block of blocks) {
    if (block?.type === "text" && typeof block.text === "string") echo.push({ type: "text", text: block.text })
    else if (block?.type === "tool_use" && typeof block.name === "string")
      echo.push({ type: "tool_use", id: block.id, name: block.name, input: block.input ?? {} })
    else if (block?.type === "thinking" && typeof block.thinking === "string" && typeof block.signature === "string")
      echo.push({ type: "thinking", thinking: block.thinking, signature: block.signature })
  }
  if (!echo.length) echo.push({ type: "text", text: "" })
  const u = data?.usage
  const usage =
    u && typeof u === "object"
      ? {
          input: Math.max(0, Number(u.input_tokens) || 0),
          output: Math.max(0, Number(u.output_tokens) || 0),
          cached: Math.max(0, Number(u.cache_read_input_tokens) || 0),
          written: Math.max(0, Number(u.cache_creation_input_tokens) || 0),
        }
      : undefined
  if (data?.stop_reason === "max_tokens" && !text.trim() && !calls.length)
    throw apiFailure("模型回复因输出长度限制为空，请换用输出更长的模型或缩短上下文", 200, "")
  return { assistant: { role: "assistant", content: echo }, text, calls, usage }
}

function isTurnStart(message: any) {
  if (message?.role !== "user") return false
  if (typeof message.content === "string") return true
  return Array.isArray(message.content) && message.content.every((block: any) => block?.type !== "tool_result")
}
const HISTORY_LIMIT = 500000
function historySize(messages: any[]) {
  return JSON.stringify(messages).length
}
function trimHistory(messages: any[], maxChars = HISTORY_LIMIT) {
  let size = JSON.stringify(messages).length
  while (size > maxChars && messages.length > 2) {
    let cut = -1
    for (let i = 1; i < messages.length; i++)
      if (isTurnStart(messages[i])) {
        cut = i
        break
      }
    if (cut < 0) break
    messages.splice(0, cut)
    size = JSON.stringify(messages).length
  }
  while (messages.length && !isTurnStart(messages[0])) messages.shift()
}
function loadHistory(dir: string, session: string, protocol: ApiProtocol): any[] {
  if (!dir) return []
  try {
    const data = JSON.parse(readFileSync(join(dir, session + ".json"), "utf8"))
    if (typeof data?.protocol === "string" && data.protocol !== protocol) return []
    return Array.isArray(data?.messages) ? data.messages.filter((m: any) => m && typeof m === "object") : []
  } catch {
    return []
  }
}
function saveHistory(dir: string, session: string, protocol: ApiProtocol, messages: any[]) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, session + ".json")
  const tmp = file + ".tmp-" + randomUUID().slice(0, 8)
  writeFileSync(tmp, JSON.stringify({ version: 1, protocol, updatedAt: Date.now(), messages }), { mode: 0o600 })
  renameSync(tmp, file)
}
function readStdin() {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    let raw = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => {
      raw += chunk
      if (raw.length > 4 * 1024 * 1024) rejectPromise(Error("输入提示超过 4MB"))
    })
    process.stdin.on("end", () => resolvePromise(raw))
    process.stdin.on("error", rejectPromise)
  })
}
function systemPrompt(brief: boolean) {
  const intro =
    "你是运行在 Rooms 工作台中的编程代理（API 直连模式）。\n当前工作目录：" +
    cwd +
    "\n工作方式：\n- 使用提供的工具读取、写入、编辑当前项目目录内的文件，或执行 shell 命令完成用户要求。\n- 先了解现状再修改，改动尽量小而准确；完成后运行必要的测试或检查，并如实报告结果。\n- 文件工具只能访问当前项目目录内的路径；run_command 在当前项目目录的 shell 中执行。\n- 不要编造未执行的命令或未验证的结果；无法完成时说明原因和剩余问题。\n- 最终回复直接给出结论、改动和验证结果，不要输出工具调用的 JSON。"
  return brief ? intro + "\n本次为独立审阅或摘要任务：不要调用任何工具，只依据用户提供的内容直接给出简洁的中文文本回答。" : intro
}

async function main() {
  const prompt = await readStdin()
  const env = process.env
  const protocol: ApiProtocol = env.ROOMS_API_PROTOCOL === "anthropic" ? "anthropic" : "openai"
  const baseUrl = (env.ROOMS_API_BASE_URL || "").replace(/\/+$/, "")
  const apiKey = env.ROOMS_API_KEY || ""
  const model = env.ROOMS_API_MODEL || ""
  if (!baseUrl || !model) throw Error("缺少 API 地址或模型，请先在 设置 → API 接入 配置并获取模型")
  const timeoutSeconds = Number(env.ROOMS_API_TIMEOUT_SEC || 180)
  const cfg: Config = {
    protocol,
    baseUrl,
    apiKey,
    model,
    timeoutMs: clamp(timeoutSeconds * 1000, 5000, 600000, 180000),
  }
  const briefMode = env.ROOMS_API_BRIEF === "1" || env.ROOMS_API_BRIEF === "true"
  const stateDir = env.ROOMS_API_STATE_DIR || ""
  const requested = env.ROOMS_API_SESSION || ""
  const session = /^[a-z0-9][a-z0-9_-]{1,159}$/i.test(requested) ? requested : "api-" + randomUUID()
  emit({ type: "session", id: session })

  const history = briefMode ? [] : loadHistory(stateDir, session, protocol)
  if (!briefMode) trimHistory(history)
  history.push({ role: "user", content: prompt.trim() })
  const system = systemPrompt(briefMode)
  const maxSteps = clamp(Number(env.ROOMS_API_MAX_STEPS ?? 40), 1, 100, 40)
  let toolsEnabled = !briefMode
  let toolsDegraded = false
  let steps = 0
  let finalText = ""
  let sawUsage = false
  const total = { input: 0, output: 0, cached: 0, written: 0 }

  while (steps < maxSteps) {
    if (historySize(history) > HISTORY_LIMIT)
      throw Error("对话历史超过 " + HISTORY_LIMIT + " 字符上限，请拆分任务或新开会话后重试")
    steps++
    let reply: Awaited<ReturnType<typeof callOpenAI>>
    try {
      reply =
        protocol === "anthropic"
          ? await callAnthropic(cfg, system, history, toolsEnabled)
          : await callOpenAI(cfg, system, history, toolsEnabled)
    } catch (err) {
      if (toolsEnabled && (err as ApiFailure)?.toolUnsupported) {
        toolsEnabled = false
        toolsDegraded = true
        steps--
        continue
      }
      throw err
    }
    if (reply.usage) {
      sawUsage = true
      total.input += reply.usage.input
      total.output += reply.usage.output
      total.cached += reply.usage.cached
      total.written += reply.usage.written
    }
    history.push(reply.assistant)
    if (!reply.calls.length) {
      finalText = reply.text.trim()
      if (!finalText) throw Error("模型返回了空回复")
      break
    }
    if (reply.text.trim()) emit({ type: "delta", text: reply.text.trim().slice(0, 500) + "\n" })
    if (protocol === "anthropic") {
      const blocks: any[] = []
      for (const call of reply.calls) {
        emit({ type: "delta", text: "[调用工具] " + call.name + "\n" })
        let output: string
        try {
          output = await executeTool(call.name, call.input, toolsEnabled)
        } catch (err) {
          output = "错误：" + (err instanceof Error ? err.message : String(err))
        }
        blocks.push({ type: "tool_result", tool_use_id: call.id, content: output })
      }
      history.push({ role: "user", content: blocks })
    } else {
      for (const call of reply.calls) {
        emit({ type: "delta", text: "[调用工具] " + call.name + "\n" })
        let output: string
        try {
          let parsed: any = {}
          if (call.rawArgs.trim()) {
            try {
              parsed = JSON.parse(call.rawArgs)
            } catch {
              throw Error("工具参数不是有效的 JSON")
            }
          }
          output = await executeTool(call.name, parsed, toolsEnabled)
        } catch (err) {
          output = "错误：" + (err instanceof Error ? err.message : String(err))
        }
        history.push({ role: "tool", tool_call_id: call.id, content: output })
      }
    }
  }
  if (!finalText) throw Error("已达到单轮最多 " + maxSteps + " 次模型调用的上限，未得到最终回复")
  if (toolsDegraded)
    finalText += "\n\n（提示：当前 API 模型不支持工具调用，本次仅返回文本，未实际执行文件修改或命令。）"
  if (!briefMode && stateDir) {
    trimHistory(history)
    if (historySize(history) > HISTORY_LIMIT)
      throw Error("对话历史超过 " + HISTORY_LIMIT + " 字符上限，请拆分任务或新开会话后重试")
    saveHistory(stateDir, session, protocol, history)
  }
  const done: Record<string, unknown> = { type: "done", session, text: finalText }
  if (toolsDegraded) done.toolsUnavailable = true
  if (sawUsage) done.usage = { input: total.input, output: total.output, cached: total.cached, written: total.written }
  emit(done)
}

main().catch((err) => {
  emit({ type: "error", message: err instanceof Error ? err.message : String(err) })
  process.exitCode = 1
})
