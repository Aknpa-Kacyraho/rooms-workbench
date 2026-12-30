import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"

type ServerDef = {
  name: string
  source: string
  transport: "stdio" | "http"
  command?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

type RpcId = number | string
type Pending = {
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const win = process.platform === "win32"
const VERSION = "1.0.0"
const PROTOCOL = "2025-06-18"
const DEFAULT_CALL_TIMEOUT = 15 * 60 * 1000
const IDLE_CLOSE = 120000

const descriptions: Record<string, string> = {
  github: "GitHub 仓库、Issue、PR 等操作",
  playwright: "浏览器自动化与页面测试",
  browse: "控制本机浏览器",
  blender: "Blender 场景与建模操作",
  comsol: "COMSOL 仿真与模型操作",
  "godot-ai": "Godot 引擎操作",
  "godot-mcp": "Godot 引擎 MCP 服务",
  "node_repl": "Codex 内置 Node REPL",
}

function stripTomlComment(line: string) {
  let quote = ""
  let escaped = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (quote === '"' && escaped) escaped = false
      else if (quote === '"' && c === "\\") escaped = true
      else if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === "#") return line.slice(0, i)
  }
  return line
}

function splitTomlPath(text: string) {
  const parts: string[] = []
  let current = ""
  let quote = ""
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (quote === '"' && escaped) current += c
      else if (quote === '"' && c === "\\") {
        escaped = true
        current += c
      } else if (c === quote) quote = ""
      else current += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      continue
    }
    if (c === ".") {
      parts.push(current.trim())
      current = ""
      continue
    }
    current += c
  }
  parts.push(current.trim())
  return parts
}

function parseTomlValue(src: string) {
  let i = 0
  const ws = () => {
    while (i < src.length && /\s/.test(src[i])) i++
  }
  function basicString() {
    i++
    let out = ""
    while (i < src.length) {
      const c = src[i++]
      if (c === '"') return out
      if (c === "\\") {
        const n = src[i++]
        const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\" }
        if (n === "u") {
          out += String.fromCharCode(parseInt(src.slice(i, i + 4), 16))
          i += 4
        } else if (n === "U") {
          out += String.fromCodePoint(parseInt(src.slice(i, i + 8), 16))
          i += 8
        } else out += map[n] ?? n
      } else out += c
    }
    return out
  }
  function literalString() {
    i++
    const start = i
    while (i < src.length && src[i] !== "'") i++
    const out = src.slice(start, i)
    i++
    return out
  }
  function value(): any {
    ws()
    const c = src[i]
    if (c === '"') return basicString()
    if (c === "'") return literalString()
    if (c === "[") {
      i++
      const arr: any[] = []
      ws()
      if (src[i] === "]") {
        i++
        return arr
      }
      while (i < src.length) {
        arr.push(value())
        ws()
        if (src[i] === ",") {
          i++
          ws()
          if (src[i] === "]") {
            i++
            break
          }
          continue
        }
        if (src[i] === "]") {
          i++
          break
        }
        throw Error("invalid toml array")
      }
      return arr
    }
    if (c === "{") {
      i++
      const obj: Record<string, any> = {}
      ws()
      if (src[i] === "}") {
        i++
        return obj
      }
      while (i < src.length) {
        ws()
        let key = ""
        if (src[i] === '"') key = basicString()
        else if (src[i] === "'") key = literalString()
        else {
          const start = i
          while (i < src.length && /[A-Za-z0-9_-]/.test(src[i])) i++
          key = src.slice(start, i)
        }
        ws()
        if (src[i] !== "=") throw Error("invalid toml inline table")
        i++
        obj[key] = value()
        ws()
        if (src[i] === ",") {
          i++
          ws()
          if (src[i] === "}") {
            i++
            break
          }
          continue
        }
        if (src[i] === "}") {
          i++
          break
        }
        throw Error("invalid toml inline table")
      }
      return obj
    }
    const m = src.slice(i).match(/^(?:true|false|[+-]?\d+(?:\.\d+)?)/)
    if (!m) throw Error("invalid toml value")
    i += m[0].length
    if (m[0] === "true") return true
    if (m[0] === "false") return false
    return Number(m[0])
  }
  return value()
}

function balanced(text: string) {
  let square = 0
  let curly = 0
  let quote = ""
  let escaped = false
  for (const c of text) {
    if (quote) {
      if (quote === '"' && escaped) escaped = false
      else if (quote === '"' && c === "\\") escaped = true
      else if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      continue
    }
    if (c === "[") square++
    else if (c === "]") square--
    else if (c === "{") curly++
    else if (c === "}") curly--
  }
  return square <= 0 && curly <= 0
}

function toEnv(value: unknown) {
  const env: Record<string, string> = {}
  if (!value || typeof value !== "object" || Array.isArray(value)) return env
  for (const [key, raw] of Object.entries(value as Record<string, unknown>))
    if (raw !== undefined && raw !== null) env[key] = String(raw)
  return env
}

function readJsonc(path: string) {
  let text = readFileSync(path, "utf8")
  let out = ""
  let quote = ""
  let escaped = false
  let line = false
  let block = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const n = text[i + 1]
    if (line) {
      if (c === "\n") {
        line = false
        out += c
      }
      continue
    }
    if (block) {
      if (c === "*" && n === "/") {
        block = false
        i++
      }
      continue
    }
    if (quote) {
      out += c
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === quote) quote = ""
      continue
    }
    if (c === '"') {
      quote = c
      out += c
      continue
    }
    if (c === "/" && n === "/") {
      line = true
      i++
      continue
    }
    if (c === "/" && n === "*") {
      block = true
      i++
      continue
    }
    out += c
  }
  try {
    return JSON.parse(out)
  } catch {
    return JSON.parse(out.replace(/,\s*([}\]])/g, "$1"))
  }
}

function opencodeServers(): ServerDef[] {
  const files: string[] = []
  if (process.env.ROOMS_OPENCODE_CONFIG) files.push(process.env.ROOMS_OPENCODE_CONFIG)
  if (process.env.OPENCODE_CONFIG) files.push(process.env.OPENCODE_CONFIG)
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  files.push(join(base, "opencode", "opencode.jsonc"), join(base, "opencode", "opencode.json"))
  const path = files.find((file) => existsSync(file))
  if (!path) return []
  let data: any
  try {
    data = readJsonc(path)
  } catch {
    return []
  }
  const mcp = data?.mcp
  if (!mcp || typeof mcp !== "object") return []
  const entries: Array<[string, any]> = []
  for (const [name, value] of Object.entries(mcp))
    if (name !== "servers" && !name.startsWith("$")) entries.push([name, value])
  if (mcp.servers && typeof mcp.servers === "object")
    for (const [name, value] of Object.entries(mcp.servers)) entries.push([name, value])
  const result: ServerDef[] = []
  for (const [name, raw] of entries) {
    if (!raw || typeof raw !== "object" || raw.disabled === true || raw.enabled === false) continue
    if (name === "rooms" || name === "node_repl") continue
    const command = Array.isArray(raw.command) ? raw.command.map(String) : typeof raw.command === "string" ? [raw.command] : []
    const url = typeof raw.url === "string" ? raw.url : typeof raw.endpoint === "string" ? raw.endpoint : ""
    if (command.length)
      result.push({
        name,
        source: "OpenCode 配置",
        transport: "stdio",
        command: command[0],
        args: command.slice(1),
        env: toEnv(raw.environment ?? raw.env),
        cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
      })
    else if (url)
      result.push({
        name,
        source: "OpenCode 配置",
        transport: "http",
        url,
        headers: toEnv(raw.headers),
      })
  }
  return result
}

function codexServers(): ServerDef[] {
  const home = process.env.ROOMS_CODEX_HOME || process.env.CODEX_HOME || join(homedir(), ".codex")
  const path = join(home, "config.toml")
  if (!existsSync(path)) return []
  let text = ""
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return []
  }
  const raw = new Map<string, Record<string, any>>()
  let current: Record<string, any> | null = null
  let section: string[] | null = null
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = stripTomlComment(lines[i]).trim()
    if (!line) continue
    if (line.startsWith("[")) {
      const end = line.indexOf("]")
      if (end < 0) {
        section = null
        continue
      }
      const parts = splitTomlPath(line.slice(1, end))
      if (parts[0] === "mcp_servers" && parts.length >= 2) {
        const name = parts[1]
        current = raw.get(name) ?? {}
        raw.set(name, current)
        section = parts.slice(2)
      } else {
        section = null
        current = null
      }
      continue
    }
    if (!current || !section) continue
    const eq = line.indexOf("=")
    if (eq < 0) continue
    const key = line.slice(0, eq).trim().replace(/^["']|["']$/g, "")
    let valueText = line.slice(eq + 1).trim()
    while (!balanced(valueText) && i + 1 < lines.length) {
      i++
      valueText += " " + stripTomlComment(lines[i]).trim()
    }
    let value: any
    try {
      value = parseTomlValue(valueText)
    } catch {
      continue
    }
    if (!section.length) current[key] = value
    else if (section.length === 1) {
      current[section[0]] = current[section[0]] ?? {}
      if (current[section[0]] && typeof current[section[0]] === "object") current[section[0]][key] = value
    }
  }
  const result: ServerDef[] = []
  for (const [name, data] of raw) {
    if (name === "rooms" || name === "node_repl") continue
    if (data.enabled === false) continue
    const command = typeof data.command === "string" ? data.command : ""
    const args = Array.isArray(data.args) ? data.args.map(String) : []
    const url = typeof data.url === "string" ? data.url : ""
    const env: Record<string, string> = { ...toEnv(data.env) }
    if (Array.isArray(data.env_vars))
      for (const key of data.env_vars) if (typeof key === "string" && process.env[key] !== undefined) env[key] = process.env[key]!
    const timeout = typeof data.startup_timeout_sec === "number" ? Math.max(5000, data.startup_timeout_sec * 1000) : undefined
    if (command) result.push({ name, source: "Codex 配置", transport: "stdio", command, args, env, timeoutMs: timeout })
    else if (url)
      result.push({
        name,
        source: "Codex 配置",
        transport: "http",
        url,
        headers: toEnv(data.http_headers ?? data.headers),
      })
  }
  return result
}

function unquoteYaml(value: string) {
  const v = value.trim()
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')))
    return v.slice(1, -1).replace(/''/g, "'")
  return v
}

function parseDshBlock(block: string[], baseIndent: number, id: string): ServerDef | null {
  const cfgIndex = block.findIndex((line) => /^(\s*)config:\s*(?:#.*)?$/.test(line))
  if (cfgIndex < 0) return null
  const cfgIndent = block[cfgIndex].match(/^ */)![0].length
  const lines = block.slice(cfgIndex + 1)
  const cfg: Record<string, any> = {}
  let i = 0
  let childIndent = -1
  while (i < lines.length) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith("#")) {
      i++
      continue
    }
    const indent = rawLine.match(/^ */)![0].length
    if (indent <= cfgIndent) break
    if (childIndent < 0) childIndent = indent
    if (indent !== childIndent) {
      i++
      continue
    }
    const hit = trimmed.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (!hit) {
      i++
      continue
    }
    const key = hit[1]
    const rest = hit[2].trim()
    if (rest) {
      cfg[key] = unquoteYaml(rest)
      i++
      continue
    }
    const nested: string[] = []
    let j = i + 1
    while (j < lines.length) {
      const l = lines[j]
      const t = l.trim()
      if (!t) {
        j++
        continue
      }
      const ind = l.match(/^ */)![0].length
      if (ind <= childIndent) break
      nested.push(t)
      j++
    }
    if (nested.length && nested.every((x) => x.startsWith("-"))) cfg[key] = nested.map((x) => unquoteYaml(x.slice(1)))
    else {
      const map: Record<string, string> = {}
      for (const item of nested) {
        const kv = item.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
        if (kv) map[kv[1]] = unquoteYaml(kv[2])
      }
      cfg[key] = map
    }
    i = j
  }
  const name = typeof cfg.serverName === "string" && cfg.serverName.trim() ? cfg.serverName.trim() : id.replace(/^mcp-/, "")
  if (!name || name === "rooms" || name === "node_repl") return null
  const command = typeof cfg.command === "string" ? cfg.command.trim() : ""
  const url = typeof cfg.url === "string" ? cfg.url.trim() : ""
  if (command)
    return {
      name,
      source: "DeepSeek Harness 配置",
      transport: "stdio",
      command,
      args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
      cwd: typeof cfg.cwd === "string" && cfg.cwd.trim() ? cfg.cwd.trim() : undefined,
      env: toEnv(cfg.env),
      timeoutMs: typeof cfg.toolCallTimeoutMs === "number" ? Math.max(5000, cfg.toolCallTimeoutMs) : undefined,
    }
  if (url) return { name, source: "DeepSeek Harness 配置", transport: "http", url, headers: toEnv(cfg.headers) }
  return null
}

function dshServers(): ServerDef[] {
  const home = process.env.ROOMS_DSH_HOME || process.env.DSH_HOME || ""
  if (!home) return []
  const files = [join(home, "cordis.patch.yml")]
  for (const profile of ["headless", "desktop", "web"]) files.push(join(home, "profiles", profile, "cordis.patch.yml"))
  const result: ServerDef[] = []
  for (const file of files) {
    if (!existsSync(file)) continue
    let lines: string[] = []
    try {
      lines = readFileSync(file, "utf8").split(/\r?\n/)
    } catch {
      continue
    }
    for (let i = 0; i < lines.length; i++) {
      const hit = lines[i].match(/^(\s*)-\s+id:\s*([A-Za-z0-9_.-]+)\s*(?:#.*)?$/)
      if (!hit) continue
      const baseIndent = hit[1].length
      const id = hit[2]
      const block: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const line = lines[j]
        const trimmed = line.trim()
        const indent = line.match(/^ */)![0].length
        if (trimmed && !trimmed.startsWith("#") && indent <= baseIndent && trimmed.startsWith("-")) break
        block.push(line)
        j++
      }
      if (id.startsWith("mcp-") || block.some((x) => x.includes("@deepseek-ai/dsh-mcp-client"))) {
        const def = parseDshBlock(block, baseIndent, id)
        if (def) result.push(def)
      }
      i = j - 1
    }
  }
  return result
}

function envServers(): ServerDef[] | null {
  const raw = process.env.ROOMS_MCP_SERVERS
  if (!raw) return null
  try {
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return null
    const result: ServerDef[] = []
    for (const item of list) {
      if (!item || typeof item.name !== "string" || !item.name.trim() || item.name === "rooms") continue
      if (item.transport === "http" && typeof item.url === "string")
        result.push({
          name: item.name.trim(),
          source: typeof item.source === "string" ? item.source : "环境配置",
          transport: "http",
          url: item.url,
          headers: toEnv(item.headers),
          timeoutMs: typeof item.timeoutMs === "number" ? item.timeoutMs : undefined,
        })
      else if (typeof item.command === "string" && item.command.trim())
        result.push({
          name: item.name.trim(),
          source: typeof item.source === "string" ? item.source : "环境配置",
          transport: "stdio",
          command: item.command,
          args: Array.isArray(item.args) ? item.args.map(String) : [],
          cwd: typeof item.cwd === "string" ? item.cwd : undefined,
          env: toEnv(item.env),
          timeoutMs: typeof item.timeoutMs === "number" ? item.timeoutMs : undefined,
        })
    }
    return result
  } catch {
    return null
  }
}

function loadCatalog() {
  const override = envServers()
  if (override) return override
  const runtime = process.env.ROOMS_MCP_RUNTIME || ""
  const order = ["opencode", "codex", "deepseek-harness"].sort((a, b) => {
    if (a === runtime) return -1
    if (b === runtime) return 1
    return 0
  })
  const map = new Map<string, ServerDef>()
  for (const source of order) {
    let defs: ServerDef[] = []
    try {
      defs = source === "opencode" ? opencodeServers() : source === "codex" ? codexServers() : dshServers()
    } catch {
      defs = []
    }
    for (const def of defs) {
      const existing = map.get(def.name)
      if (!existing) {
        map.set(def.name, def)
        continue
      }
      if (def.env) existing.env = { ...def.env, ...(existing.env || {}) }
      if (def.headers) existing.headers = { ...def.headers, ...(existing.headers || {}) }
      if (!existing.cwd && def.cwd) existing.cwd = def.cwd
      if ((def.timeoutMs || 0) > (existing.timeoutMs || 0)) existing.timeoutMs = def.timeoutMs
    }
  }
  return [...map.values()]
}

function findServer(name: string) {
  const catalog = loadCatalog()
  return catalog.find((x) => x.name === name) || catalog.find((x) => x.name.toLowerCase() === name.toLowerCase())
}

function killProcess(child: ChildProcessWithoutNullStreams) {
  if (!child.pid || child.exitCode !== null) return
  if (win) {
    try {
      spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore", timeout: 5000 })
    } catch {}
  } else {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {}
  }
  try {
    child.kill()
  } catch {}
}

class StdioClient {
  private def: ServerDef
  private child: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<RpcId, Pending>()
  private nextId = 1
  private starting: Promise<void> | null = null
  private ready = false
  private idle: ReturnType<typeof setTimeout> | null = null
  private stderr = ""

  constructor(def: ServerDef) {
    this.def = def
  }

  private spawnProcess() {
    const command = this.def.command!
    const args = [...(this.def.args ?? [])]
    const isCmd = win && /\.(cmd|bat)$/i.test(command)
    const file = isCmd ? join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe") : command
    const spawnArgs = isCmd
      ? ["/d", "/v:off", "/s", "/c", '"' + [command, ...args].map((a) => '"' + a + '"').join(" ") + '"']
      : args
    if (!existsSync(file) && !/^[A-Za-z]:/.test(file) && !file.includes("/") && !file.includes("\\")) {
      // command may still be resolved through PATH
    }
    const child = spawn(file, spawnArgs, {
      cwd: this.def.cwd || process.cwd(),
      env: { ...process.env, ...(this.def.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: isCmd,
      detached: !win,
    }) as ChildProcessWithoutNullStreams
    this.child = child
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on("line", (line) => {
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (!msg || typeof msg !== "object") return
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(Error(String(msg.error.message || msg.error.code || "MCP 调用失败")))
        else p.resolve(msg.result ?? {})
        return
      }
      if (msg.method && msg.id !== undefined) {
        let result: any = {}
        if (msg.method === "roots/list") result = { roots: [] }
        else if (msg.method !== "ping") {
          this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not supported by rooms gateway" } })
          return
        }
        this.write({ jsonrpc: "2.0", id: msg.id, result })
      }
    })
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000)
    })
    const fail = (err: Error) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.reject(err)
      }
      this.pending.clear()
      this.ready = false
      this.child = null
      this.starting = null
      if (this.idle) {
        clearTimeout(this.idle)
        this.idle = null
      }
    }
    child.once("error", () => fail(Error("无法启动 MCP 服务 " + command + (this.stderr ? "：" + this.stderr.trim().slice(-400) : ""))))
    child.once("exit", (code) => {
      if (this.child === child) fail(Error("MCP 服务已退出（退出码 " + (code ?? "未知") + "）" + (this.stderr ? "：" + this.stderr.trim().slice(-500) : "")))
    })
  }

  private write(message: unknown) {
    if (!this.child?.stdin || this.child.stdin.destroyed) throw Error("MCP 服务未连接")
    this.child.stdin.write(JSON.stringify(message) + "\n")
  }

  private request(method: string, params: unknown, timeoutMs: number) {
    const id = this.nextId++
    return new Promise<any>((resolve, reject) => {
      try {
        this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })
      } catch (err) {
        reject(err instanceof Error ? err : Error(String(err)))
        return
      }
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error("MCP 请求超时：" + method + "（" + Math.round(timeoutMs / 1000) + " 秒）"))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), IDLE_CLOSE)
    this.idle.unref?.()
  }

  private async start() {
    if (this.ready) {
      this.touch()
      return
    }
    if (this.starting) return this.starting
    this.starting = (async () => {
      this.spawnProcess()
      const timeout = Math.max(15000, this.def.timeoutMs ?? 30000)
      await this.request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "rooms-mcp-gateway", version: VERSION },
        },
        Math.min(timeout, 60000),
      )
      this.write({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })
      this.ready = true
      this.starting = null
      this.touch()
    })()
    try {
      await this.starting
    } catch (err) {
      this.starting = null
      this.close()
      throw err
    }
  }

  async listTools() {
    await this.start()
    this.touch()
    return this.request("tools/list", {}, 60000)
  }

  async callTool(tool: string, args: Record<string, unknown>) {
    await this.start()
    this.touch()
    return this.request("tools/call", { name: tool, arguments: args }, this.def.timeoutMs ?? DEFAULT_CALL_TIMEOUT)
  }

  close() {
    const child = this.child
    this.ready = false
    this.starting = null
    this.child = null
    if (this.idle) {
      clearTimeout(this.idle)
      this.idle = null
    }
    if (child) {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.reject(Error("MCP 服务已关闭"))
      }
      this.pending.clear()
      killProcess(child)
    }
  }
}

class HttpClient {
  private def: ServerDef
  private session = ""
  private nextId = 1
  private initialized = false

  constructor(def: ServerDef) {
    this.def = def
  }

  private async rpc(method: string, params: unknown, notification = false) {
    const id = this.nextId++
    const message: any = { jsonrpc: "2.0", method }
    if (!notification) message.id = id
    if (params !== undefined) message.params = params
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.def.headers ?? {}),
    }
    if (this.session) headers["mcp-session-id"] = this.session
    const res = await fetch(this.def.url!, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(this.def.timeoutMs ?? DEFAULT_CALL_TIMEOUT),
    })
    const session = res.headers.get("mcp-session-id")
    if (session) this.session = session
    if (!res.ok) {
      let detail = ""
      try {
        detail = (await res.text()).slice(0, 500)
      } catch {}
      throw Error("HTTP " + res.status + (detail ? "：" + detail : ""))
    }
    if (notification) {
      try {
        await res.text()
      } catch {}
      return {}
    }
    const type = res.headers.get("content-type") || ""
    if (type.includes("text/event-stream")) {
      const text = await res.text()
      for (const block of text.split(/\r?\n\r?\n/)) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
        if (!data) continue
        let msg: any
        try {
          msg = JSON.parse(data)
        } catch {
          continue
        }
        if (msg.id !== id) continue
        if (msg.error) throw Error(String(msg.error.message || msg.error.code || "MCP 调用失败"))
        return msg.result ?? {}
      }
      throw Error("MCP HTTP 服务未返回结果")
    }
    const text = await res.text()
    if (!text.trim()) return {}
    let msg: any
    try {
      msg = JSON.parse(text)
    } catch {
      throw Error("MCP HTTP 返回了无法解析的内容")
    }
    if (Array.isArray(msg)) msg = msg.find((x) => x.id === id) ?? msg[0]
    if (msg?.error) throw Error(String(msg.error.message || msg.error.code || "MCP 调用失败"))
    return msg?.result ?? {}
  }

  private async start() {
    if (this.initialized) return
    await this.rpc("initialize", {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "rooms-mcp-gateway", version: VERSION },
    })
    await this.rpc("notifications/initialized", undefined, true)
    this.initialized = true
  }

  async listTools() {
    await this.start()
    return this.rpc("tools/list", {})
  }

  async callTool(tool: string, args: Record<string, unknown>) {
    await this.start()
    return this.rpc("tools/call", { name: tool, arguments: args })
  }
}

const clients = new Map<string, StdioClient | HttpClient>()

function clientFor(def: ServerDef) {
  let client = clients.get(def.name)
  if (!client) {
    client = def.transport === "http" ? new HttpClient(def) : new StdioClient(def)
    clients.set(def.name, client)
  }
  return client
}

function textResult(value: unknown, isError = false) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2)
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) }
}

const tools = [
  {
    name: "mcp_list",
    description:
      "列出本机配置的全部外部 MCP 服务（GitHub、浏览器、Blender、COMSOL、Godot 等）。只读取配置，不会启动任何服务。需要外部能力时先调用它。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "mcp_tools",
    description:
      "查看某个 MCP 服务提供哪些工具。只有调用时才启动该服务，不会加载其他 MCP。先 mcp_list 取服务名，再用 mcp_call 调用具体工具。",
    inputSchema: {
      type: "object",
      properties: { server: { type: "string", description: "来自 mcp_list 的 MCP 服务名" } },
      required: ["server"],
      additionalProperties: false,
    },
  },
  {
    name: "mcp_call",
    description: "调用某个 MCP 服务里的一个工具。按需启动该服务，其他 MCP 保持未加载。",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "来自 mcp_list 的 MCP 服务名" },
        tool: { type: "string", description: "来自 mcp_tools 的工具名" },
        arguments: { type: "object", description: "传给目标工具的 JSON 参数对象", additionalProperties: true },
      },
      required: ["server", "tool"],
      additionalProperties: false,
    },
  },
]

async function callGatewayTool(name: string, args: Record<string, any> = {}) {
  if (name === "mcp_list") {
    const catalog = loadCatalog()
    return textResult({
      servers: catalog.map((x) => ({
        name: x.name,
        description: descriptions[x.name] || "MCP 外部服务",
        transport: x.transport,
        source: x.source,
      })),
      hint: "需要某个能力时先调用 mcp_tools(server) 查看工具，再用 mcp_call(server, tool, arguments) 调用；目标服务只会在调用时启动。",
    })
  }
  if (name === "mcp_tools") {
    const server = typeof args.server === "string" ? args.server.trim() : ""
    if (!server) return textResult("缺少 server 参数", true)
    const def = findServer(server)
    if (!def) {
      const names = loadCatalog().map((x) => x.name)
      return textResult("未找到 MCP 服务 " + server + "。可用服务：" + (names.join("、") || "无"), true)
    }
    try {
      const result = await clientFor(def).listTools()
      return textResult({ server: def.name, ...result })
    } catch (err) {
      return textResult("查询 MCP 服务 " + def.name + " 的工具失败：" + (err instanceof Error ? err.message : String(err)), true)
    }
  }
  if (name === "mcp_call") {
    const server = typeof args.server === "string" ? args.server.trim() : ""
    const tool = typeof args.tool === "string" ? args.tool.trim() : ""
    if (!server || !tool) return textResult("缺少 server 或 tool 参数", true)
    const def = findServer(server)
    if (!def) {
      const names = loadCatalog().map((x) => x.name)
      return textResult("未找到 MCP 服务 " + server + "。可用服务：" + (names.join("、") || "无"), true)
    }
    const toolArgs =
      args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments) ? args.arguments : {}
    try {
      const result = await clientFor(def).callTool(tool, toolArgs)
      if (result && typeof result === "object" && Array.isArray(result.content)) return result
      return textResult(result ?? "调用完成")
    } catch (err) {
      return textResult("调用 " + def.name + "/" + tool + " 失败：" + (err instanceof Error ? err.message : String(err)), true)
    }
  }
  return textResult("未知的 rooms 网关工具：" + name, true)
}

function send(message: unknown) {
  process.stdout.write(JSON.stringify(message) + "\n")
}

async function handle(message: any) {
  const isNotification = message.id === undefined
  try {
    if (message.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: message.params?.protocolVersion || PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: "rooms-mcp-gateway", version: VERSION },
        },
      })
      return
    }
    if (isNotification) return
    if (message.method === "ping") {
      send({ jsonrpc: "2.0", id: message.id, result: {} })
      return
    }
    if (message.method === "tools/list") {
      send({ jsonrpc: "2.0", id: message.id, result: { tools } })
      return
    }
    if (message.method === "tools/call") {
      const name = message.params?.name
      const args = message.params?.arguments && typeof message.params.arguments === "object" ? message.params.arguments : {}
      const result =
        typeof name === "string" && tools.some((x) => x.name === name)
          ? await callGatewayTool(name, args)
          : textResult("未知工具：" + String(name), true)
      send({ jsonrpc: "2.0", id: message.id, result })
      return
    }
    if (message.method === "resources/list") {
      send({ jsonrpc: "2.0", id: message.id, result: { resources: [] } })
      return
    }
    if (message.method === "prompts/list") {
      send({ jsonrpc: "2.0", id: message.id, result: { prompts: [] } })
      return
    }
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found: " + String(message.method) } })
  } catch (err) {
    if (!isNotification)
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      })
  }
}

const active = new Set<Promise<void>>()
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on("line", (line) => {
  if (!line.trim()) return
  let message: any
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (!message || typeof message !== "object") return
  const task = handle(message)
    .catch(() => {})
    .finally(() => active.delete(task))
  active.add(task)
})
input.on("close", () => {
  for (const client of clients.values()) if (client instanceof StdioClient) client.close()
  process.exitCode = 0
})
process.on("SIGINT", () => {
  for (const client of clients.values()) if (client instanceof StdioClient) client.close()
  process.exit(0)
})
process.on("SIGTERM", () => {
  for (const client of clients.values()) if (client instanceof StdioClient) client.close()
  process.exit(0)
})
