import { execFile, spawn, spawnSync } from "node:child_process"
import { mkdirSync, existsSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import type { RuntimeKind } from "./types.ts"

export const names = { opencode: "OpenCode", codex: "Codex", "deepseek-harness": "DeepSeek Harness" }
const keys = { opencode: "OPENCODE", codex: "CODEX", "deepseek-harness": "DSH" }
const win = process.platform === "win32"
export function detect(runtime: RuntimeKind) {
  const custom = process.env["ROOMS_" + keys[runtime]]
  const name = runtime === "deepseek-harness" ? "dsh" : runtime
  const paths = (process.env.PATH || "").split(delimiter).filter(isAbsolute)
  const choices = paths.flatMap((p) => (win ? [".exe", ".cmd"] : [""]).map((ext) => join(p, name + ext)))
  if (win) {
    if (runtime === "opencode")
      choices.push(join(process.env.LOCALAPPDATA || "", "Programs", "@opencode-aidesktop", "opencode-cli.exe"))
    if (runtime === "deepseek-harness" && process.env.DSH_HOME)
      choices.push(join(dirname(process.env.DSH_HOME), "dsh.cmd"))
  }
  return (custom ? [custom] : choices).find((p) => isAbsolute(p) && statSync(p, { throwIfNoEntry: false })?.isFile())
}

const variant = /^[a-z0-9][a-z0-9_.-]{0,39}$/i
const modelName = /^[a-z0-9][a-z0-9_.:@-]*(?:\/[a-z0-9][a-z0-9_.:@-]*)*$/i
const deepSeekEfforts = ["off", "low", "high", "max"]
const codexEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]

export type ModelChoice = {
  id: string
  name: string
  source: string
  provider: string
  efforts: string[]
}
export type SelectionOptions = { models: string[]; efforts: string[]; hint: string; catalog: ModelChoice[] }

function codexRows(): any[] {
  const exe = detect("codex")
  if (exe) {
    try {
      const [file, ...args] = command(exe, ["debug", "models"], "codex")
      const result = spawnSync(file, args, {
        windowsHide: true,
        timeout: 15000,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      })
      if (result.status === 0 && typeof result.stdout === "string") {
        const data = JSON.parse(result.stdout)
        if (Array.isArray(data?.models) && data.models.length) return data.models
      }
    } catch {}
  }
  try {
    const data = JSON.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"), "utf8"))
    if (Array.isArray(data?.models)) return data.models
  } catch {}
  return []
}
function codexOptions(): SelectionOptions {
  const rows = codexRows()
  const seen = new Set<string>()
  const catalog: ModelChoice[] = []
  const levels = new Set<string>()
  for (const row of rows) {
    if (row?.visibility !== "list" || typeof row.slug !== "string" || !modelName.test(row.slug) || seen.has(row.slug))
      continue
    seen.add(row.slug)
    const efforts = (Array.isArray(row.supported_reasoning_levels) ? row.supported_reasoning_levels : [])
      .map((level: any) => level?.effort)
      .filter((value: unknown): value is string => typeof value === "string" && !!value && variant.test(value))
    for (const level of efforts) levels.add(level)
    catalog.push({
      id: row.slug,
      name: typeof row.display_name === "string" && row.display_name.trim() ? row.display_name.trim() : row.slug,
      source: "Codex 账户",
      provider: "openai",
      efforts,
    })
  }
  return {
    models: catalog.map((item) => item.id),
    efforts: codexEfforts.filter((level) => levels.has(level)),
    hint: detect("codex")
      ? "模型来自本机 Codex 当前模型目录；推理强度为所选模型支持的分档。"
      : "未检测到 Codex 程序，模型来自账户缓存；推理强度为所选模型支持的分档。",
    catalog,
  }
}
let codexMemo: { key: string; options: SelectionOptions } | undefined
function codexSelection(): SelectionOptions {
  const key = (detect("codex") || "") + "|" + (process.env.CODEX_HOME || "")
  if (!codexMemo || codexMemo.key !== key) codexMemo = { key, options: codexOptions() }
  return codexMemo.options
}

const opencodeSources: Record<string, string> = {
  "opencode-go": "OpenCode Go 计划",
  opencode: "OpenCode API",
  opendesign: "OpenDesign API",
  deepseek: "DeepSeek API",
  anthropic: "Anthropic API",
  openai: "OpenAI API",
  google: "Google API",
  openrouter: "OpenRouter API",
}
let localMeta: any
function opencodeMeta(): any {
  if (localMeta !== undefined) return localMeta
  try {
    const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache")
    localMeta = JSON.parse(readFileSync(join(cache, "opencode", "models.json"), "utf8"))
    for (const provider of Object.values<any>(localMeta))
      for (const model of Object.values<any>(provider?.models || {}))
        if (typeof model?.name === "string")
          model.name = model.name.replace(/\s+(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/, "")
  } catch {
    localMeta = {}
  }
  return localMeta
}
export function mergeOpencodeMeta(local: any, live: any): any {
  if (!live || typeof live !== "object") return local || {}
  const merged: any = { ...(local || {}) }
  for (const [provider, info] of Object.entries<any>(live)) {
    if (!info || typeof info !== "object") continue
    merged[provider] = {
      ...(merged[provider] || {}),
      ...info,
      models: { ...(merged[provider]?.models || {}), ...(info.models || {}) },
    }
  }
  return merged
}
let modelsDevMeta: any
let modelsDevLoading = false
function systemProxy(): string {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy
  if (env) return env
  if (!win) return ""
  try {
    const result = spawnSync(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      { encoding: "utf8", windowsHide: true, timeout: 3000 },
    )
    const text = result.stdout || ""
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(text)) return ""
    const raw = text.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)?.[1]?.trim()
    if (!raw) return ""
    const picked = raw.includes("=")
      ? (raw.split(";").find((x) => /^https=/i.test(x)) || raw.split(";").find((x) => /^http=/i.test(x)) || "")
          .split("=")
          .slice(1)
          .join("=")
      : raw
    if (!picked) return ""
    return /^https?:\/\//i.test(picked) ? picked : "http://" + picked
  } catch {
    return ""
  }
}
function refreshOpencodeMeta() {
  if (modelsDevLoading || modelsDevMeta) return
  modelsDevLoading = true
  const finish = (text: string | null) => {
    modelsDevLoading = false
    if (!text) return
    try {
      const data = JSON.parse(text)
      if (data && typeof data === "object") {
        modelsDevMeta = data
        if (opencodeMemo) {
          opencodeMemo.catalog = parseOpencodeModels(opencodeMemo.output, opencodeMergedMeta(), opencodeGlobalConfig())
        }
      }
    } catch {}
  }
  if (win) {
    const curl = join(process.env.SystemRoot || "C:\\Windows", "System32", "curl.exe")
    const run = (proxy: string, retry: boolean) => {
      const args = [
        "-sS",
        "-L",
        "--compressed",
        "--max-time",
        "45",
        ...(proxy ? ["--proxy", proxy] : []),
        "https://models.dev/api.json",
      ]
      execFile(
        curl,
        args,
        { encoding: "utf8", maxBuffer: 48 * 1024 * 1024, windowsHide: true, timeout: 50000 },
        (err, stdout) => {
          if (err || !stdout) {
            if (proxy && retry) run("", false)
            else finish(null)
          } else finish(stdout)
        },
      )
    }
    run(systemProxy(), true)
    return
  }
  fetch("https://models.dev/api.json", {
    signal: AbortSignal.timeout(45000),
    headers: { "Accept-Encoding": "gzip" },
  })
    .then((response) => (response.ok ? response.text() : null))
    .then(finish)
    .catch(() => finish(null))
}
function modelEfforts(meta: any): string[] {
  const options = Array.isArray(meta?.reasoning_options) ? meta.reasoning_options : []
  const effort = options.find((item: any) => item?.type === "effort" && Array.isArray(item.values))
  return effort
    ? [...new Set<string>(effort.values.filter((v: unknown): v is string => typeof v === "string" && !!v))]
    : []
}
function opencodeSource(provider: string, config: any): string {
  if (opencodeSources[provider]) return opencodeSources[provider]
  const named = config?.provider?.[provider]?.name || config?.providers?.[provider]?.name
  return typeof named === "string" && named.trim() ? named.trim() : provider
}
let opencodeMemo: { key: string; output: string; catalog: ModelChoice[] } | undefined
function opencodeMergedMeta(): any {
  return mergeOpencodeMeta(opencodeMeta(), modelsDevMeta)
}
export function parseOpencodeModels(output: string, meta: any, config: any = {}): ModelChoice[] {
  const catalog: ModelChoice[] = []
  const seen = new Set<string>()
  for (const raw of output.split(/\r?\n/)) {
    const id = raw.trim()
    if (!id.includes("/") || id.includes("#") || !modelName.test(id) || seen.has(id)) continue
    seen.add(id)
    const slash = id.indexOf("/")
    const provider = id.slice(0, slash)
    const model = id.slice(slash + 1)
    const info = meta?.[provider]?.models?.[model]
    catalog.push({
      id,
      name: typeof info?.name === "string" && info.name.trim() ? info.name.trim() : model,
      source: opencodeSource(provider, config),
      provider,
      efforts: modelEfforts(info),
    })
  }
  return catalog
}
function opencodeCatalog(): ModelChoice[] {
  const exe = detect("opencode") || ""
  const key =
    exe + "|" + (process.env.XDG_CACHE_HOME || "") + "|" + (process.env.OPENCODE_CONFIG || "")
  if (opencodeMemo && opencodeMemo.key === key) return opencodeMemo.catalog
  let output = ""
  if (exe) {
    try {
      const [file, ...args] = command(exe, ["models"], "opencode")
      const result = spawnSync(file, args, { windowsHide: true, timeout: 15000, encoding: "utf8" })
      if (result.status === 0 && typeof result.stdout === "string")
        output = result.stdout
    } catch {}
  }
  const catalog = output ? parseOpencodeModels(output, opencodeMergedMeta(), opencodeGlobalConfig()) : []
  opencodeMemo = { key, output, catalog }
  if (catalog.length && !modelsDevMeta && process.env.ROOMS_OFFLINE !== "1") refreshOpencodeMeta()
  return catalog
}

function dshPackageCatalog(): { catalog: ModelChoice[]; efforts: string[] } {
  const roots = new Set<string>()
  const exe = detect("deepseek-harness")
  if (exe) roots.add(dirname(exe))
  if (process.env.DSH_HOME) roots.add(dirname(process.env.DSH_HOME))
  for (const root of roots) {
    for (const rel of [
      "node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js",
      "node_modules/@deepseek-ai/dsh-llm-deepseek/src/models.ts",
    ]) {
      try {
        const text = readFileSync(join(root, ...rel.split("/")), "utf8")
        const efforts: string[] = []
        const effortConsts = new Map<string, string>()
        for (const match of text.matchAll(/const\s+(\w+_REASONING_EFFORT)\s*=\s*brandString\("([^"]+)"\)/g))
          effortConsts.set(match[1], match[2])
        const effortBlock = text.match(/const\s+REASONING_EFFORTS\s*=\s*\[([\s\S]*?)\];/)
        if (effortBlock)
          for (const match of effortBlock[1].matchAll(/id:\s*(\w+_REASONING_EFFORT)/g)) {
            const value = effortConsts.get(match[1])
            if (value && !efforts.includes(value)) efforts.push(value)
          }
        const modelBlock = text.match(/DEFAULT_MODELS[^=]*=\s*\[([\s\S]*?)\];/)
        if (!modelBlock) continue
        const catalog: ModelChoice[] = []
        const seen = new Set<string>()
        for (const item of modelBlock[1].matchAll(/\{([\s\S]*?)\}/g)) {
          const id = item[1].match(/\bid:\s*['"]([^'"]+)['"]/)?.[1]
          if (!id || seen.has(id) || !modelName.test(id)) continue
          seen.add(id)
          catalog.push({
            id,
            name: item[1].match(/\bname:\s*['"]([^'"]+)['"]/)?.[1] || id,
            source: "DeepSeek API",
            provider: "deepseek",
            efforts: efforts.length ? [...efforts] : [...deepSeekEfforts],
          })
        }
        if (catalog.length) return { catalog, efforts: efforts.length ? efforts : [...deepSeekEfforts] }
      } catch {}
    }
  }
  return { catalog: [], efforts: [...deepSeekEfforts] }
}
function dshDefaultModel(): ModelChoice | undefined {
  const exe = detect("deepseek-harness")
  if (!exe) return undefined
  try {
    const [file, ...args] = command(exe, ["--profile", "headless", "--dump-config"], "deepseek-harness")
    const result = spawnSync(file, args, { windowsHide: true, timeout: 15000, encoding: "utf8" })
    if (result.status !== 0 || typeof result.stdout !== "string") return undefined
    const block =
      result.stdout.match(/- id: agent-default-model[\s\S]*?(?=\n- id: |\n# ==|$)/)?.[0] ||
      result.stdout.match(/- id: agent-default-model[\s\S]*?(?=\n- id: |$)/)?.[0] ||
      ""
    const provider = block.match(/provider:\s*(\S+)/)?.[1] || ""
    const model = block.match(/\bmodel:\s*(\S+)/)?.[1]
    if (!model || !modelName.test(model)) return undefined
    return {
      id: model,
      name: model,
      source: "DeepSeek API",
      provider: provider || "deepseek",
      efforts: [...deepSeekEfforts],
    }
  } catch {
    return undefined
  }
}
let dshMemo: { key: string; catalog: ModelChoice[]; efforts: string[] } | undefined
function dshSelection(): { catalog: ModelChoice[]; efforts: string[] } {
  const key = (detect("deepseek-harness") || "") + "|" + (process.env.DSH_HOME || "")
  if (dshMemo && dshMemo.key === key) return dshMemo
  const found = dshPackageCatalog()
  const catalog = found.catalog
  if (!catalog.length) {
    const fallback = dshDefaultModel()
    if (fallback) catalog.push(fallback)
  }
  dshMemo = { key, catalog, efforts: found.efforts }
  return dshMemo
}

export function selectionOptions(runtime: RuntimeKind): SelectionOptions {
  if (runtime === "codex") return codexSelection()
  if (runtime === "opencode") {
    const catalog = opencodeCatalog()
    const efforts: string[] = []
    for (const item of catalog) for (const effort of item.efforts) if (!efforts.includes(effort)) efforts.push(effort)
    return {
      models: catalog.map((item) => item.id),
      efforts,
      hint: "模型和推理强度来自本机 OpenCode 的可用列表与模型元数据；只列出当前可选择的模型。",
      catalog,
    }
  }
  const dsh = dshSelection()
  return {
    models: dsh.catalog.map((item) => item.id),
    efforts: dsh.efforts,
    hint: "模型来自本机 DeepSeek Harness 的模型目录；推理强度按 Harness 分档，登录来源在下方标明。",
    catalog: dsh.catalog,
  }
}

export function validateSelection(runtime: RuntimeKind, model: string, effort: string): void {
  if (
    typeof model !== "string" ||
    model.length > 160 ||
    typeof effort !== "string" ||
    (effort && !variant.test(effort))
  )
    throw Error("模型名称或推理强度格式不正确")
  if (runtime === "opencode") {
    if (!model && !effort) return
    const [name, embedded, extra] = model.split("#")
    if (
      !modelName.test(name) ||
      !name.includes("/") ||
      extra !== undefined ||
      (embedded !== undefined && !variant.test(embedded))
    )
      throw Error("请按 provider/model 或 provider/model#variant 填写 OpenCode 模型")
    if (embedded && effort && embedded !== effort) throw Error("模型名称中的变体与所选推理强度冲突")
    return
  }
  if (model && !modelName.test(model)) throw Error("模型名称格式不正确")
  if (runtime === "deepseek-harness" && model.includes("/")) throw Error("请填写 DeepSeek 模型 ID，无需服务商前缀")
  if (
    effort &&
    !(runtime === "codex" ? codexEfforts : runtime === "deepseek-harness" ? dshSelection().efforts : deepSeekEfforts).includes(
      effort,
    )
  )
    throw Error(names[runtime] + " 不支持这种推理强度")
}

export type Access = "native" | "read-only" | "workspace-write"

const helper = fileURLToPath(new URL("../runtime/Restricted.exe", import.meta.url))
export const restrictedAvailable = () => win && existsSync(helper)
export function validateAccess(runtime: RuntimeKind, access: Access) {
  if (access === "native") return
  if (access !== "read-only" && access !== "workspace-write") throw Error("未知工具权限")
  if (runtime !== "codex" && !restrictedAvailable())
    throw Error(names[runtime] + " 无法强制此权限，已阻止调用。请改用 Codex 或明确选择工具原生权限。")
}

export const mcpOptions: Record<RuntimeKind, string[]> = {
  opencode: ["github", "playwright", "browse", "blender", "comsol", "godot-ai"],
  "deepseek-harness": ["github", "playwright", "browse", "blender", "comsol"],
  codex: [],
}
const dshMcp: Record<string, string> = {
  github: "mcp-github",
  playwright: "mcp-playwright",
  browse: "mcp-browse",
  blender: "mcp-blender",
  comsol: "mcp-comsol",
}
function jsonWithComments(text: string): any {
  let out = "",
    quote = "",
    escaped = false,
    line = false,
    block = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i],
      n = text[i + 1]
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
function opencodeGlobalConfig(): any {
  const files: string[] = []
  if (process.env.OPENCODE_CONFIG) files.push(process.env.OPENCODE_CONFIG)
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  files.push(join(base, "opencode", "opencode.jsonc"), join(base, "opencode", "opencode.json"))
  for (const path of files) {
    try {
      return jsonWithComments(readFileSync(path, "utf8"))
    } catch {}
  }
  return {}
}
function opencodeGlobalNames(): string[] {
  const mcp = opencodeGlobalConfig()?.mcp
  if (!mcp || typeof mcp !== "object") return []
  return [
    ...Object.keys(mcp).filter((key) => key !== "servers"),
    ...(mcp.servers && typeof mcp.servers === "object" ? Object.keys(mcp.servers) : []),
  ]
}
function codexMcpNames(): string[] {
  try {
    const home = process.env.CODEX_HOME || join(homedir(), ".codex")
    const names: string[] = []
    for (const line of readFileSync(join(home, "config.toml"), "utf8").split(/\r?\n/)) {
      const hit = line.match(/^\s*\[mcp_servers\.(?:([A-Za-z0-9_-]+)|"([^"]+)"|'([^']+)')\]\s*(?:#.*)?$/)
      const name = hit?.[1] ?? hit?.[2] ?? hit?.[3]
      if (name && !names.includes(name)) names.push(name)
    }
    return names
  } catch {
    return []
  }
}
export function availableMcp(runtime: RuntimeKind): string[] {
  if (runtime === "opencode") return [...new Set([...mcpOptions.opencode, ...opencodeGlobalNames()])]
  if (runtime === "codex") return codexMcpNames()
  return [...mcpOptions["deepseek-harness"]]
}
export const MCP_GATEWAY_GUIDE =
  "外部 MCP 已接入按需网关，无需用户手动勾选或一次性加载全部 MCP：使用名为 rooms 的 MCP 工具时，先调用 mcp_list 查看本机可用服务，再调用 mcp_tools 查看某个服务的工具，最后用 mcp_call 按需调用（目标服务只在调用时启动）。需要 GitHub、浏览器自动化、Blender、COMSOL、Godot 等外部能力时自行按需调用。"
export function mcpGateway() {
  const script = fileURLToPath(new URL("./mcp-gateway.ts", import.meta.url))
  return { script, command: process.execPath, args: [script] }
}
function mcpGatewayEnv(runtime: RuntimeKind): Record<string, string> {
  const gateway = mcpGateway()
  const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex")
  const configBase = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  const opencodeCandidates = [
    process.env.OPENCODE_CONFIG,
    join(configBase, "opencode", "opencode.jsonc"),
    join(configBase, "opencode", "opencode.json"),
  ]
  const opencodeConfig =
    opencodeCandidates.find((path) => path && existsSync(path)) ||
    opencodeCandidates.find((path) => !!path) ||
    ""
  return {
    ROOMS_MCP_RUNTIME: runtime,
    ROOMS_CODEX_HOME: codexHome,
    ROOMS_OPENCODE_CONFIG: opencodeConfig,
    ROOMS_DSH_HOME: process.env.DSH_HOME || "",
    ROOMS_NODE_EXE: process.execPath,
    ROOMS_MCP_SCRIPT: gateway.script,
  }
}
function tomlString(value: string) {
  return value.includes("'") || /[\r\n]/.test(value) ? JSON.stringify(value) : "'" + value + "'"
}
function tomlInline(values: Record<string, string>) {
  return "{" + Object.entries(values).map(([key, value]) => key + "=" + tomlString(value)).join(",") + "}"
}
export function opencodeMcpConfig(current: Record<string, any>, global: Record<string, any>, enabled: string[]) {
  const chosen = new Set(enabled)
  const currentMcp = current?.mcp && typeof current.mcp === "object" ? current.mcp : {}
  const globalMcp = global?.mcp && typeof global.mcp === "object" ? global.mcp : {}
  const top: Record<string, any> = {}
  for (const source of [globalMcp, currentMcp])
    for (const [name, config] of Object.entries(source))
      if (name !== "servers" && !name.startsWith("$")) top[name] = config
  const nested: Record<string, any> = {}
  for (const source of [globalMcp.servers, currentMcp.servers])
    if (source && typeof source === "object") for (const [name, config] of Object.entries(source)) nested[name] = config
  const adjust = (config: any, on: boolean) => {
    if (!config || typeof config !== "object") return on ? undefined : { enabled: false }
    if (on) {
      const next = { ...config, enabled: true }
      delete next.disabled
      return next
    }
    return { ...config, enabled: false, disabled: true }
  }
  const mcp: Record<string, any> = {}
  for (const name of new Set([...Object.keys(top), ...mcpOptions.opencode])) {
    const value = adjust(top[name], chosen.has(name))
    if (value !== undefined) mcp[name] = value
  }
  if (Object.keys(nested).length) {
    const servers: Record<string, any> = {}
    for (const [name, config] of Object.entries(nested)) {
      const value = adjust(config, chosen.has(name))
      if (value !== undefined) servers[name] = value
    }
    if (Object.keys(servers).length) mcp.servers = servers
  }
  for (const name of chosen) {
    if (!(name in top) && nested[name] && !(name in mcp)) mcp[name] = adjust(nested[name], true)!
  }
  return { ...current, mcp }
}

export interface CliInput {
  localOnly?: boolean
  watchDirectives?: boolean
  timeoutMs?: number
  mcp?: string[]
  mcpServers?: string[]
  runtime: RuntimeKind
  access?: Access
  scratch?: string
  isolated?: boolean
  cwd: string
  session?: string
  model?: string
  effort?: string
  briefOnly?: boolean
  previousUsage?: Usage
  login?: boolean
  prompt: string
  signal: AbortSignal
  preview: (text: string) => void
}
export function argsFor({
  runtime,
  session,
  model = "",
  effort = "",
  login,
  briefOnly,
  localOnly,
  watchDirectives,
  mcp = [],
  mcpServers,
  access = "native",
}: CliInput) {
  validateAccess(runtime, access)
  if (briefOnly && session) throw Error("独立评议不能续接已有会话")
  if (session && !/^[a-z0-9][a-z0-9_-]{1,159}$/i.test(session)) throw Error("会话 ID 格式不正确")
  validateSelection(runtime, model, effort)
  if (runtime === "opencode" && effort && !model.includes("#")) model += "#" + effort
  const m = model ? ["--model", model] : []
  const gateway = access === "native" && !briefOnly ? mcpGateway() : null
  if (runtime === "codex") {
    const selected = new Set(mcp)
    const servers = (mcpServers ?? []).filter((name) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name))
    const mcpArgs = servers.flatMap((name) => [
      "-c",
      "mcp_servers." + name + ".enabled=" + (selected.has(name) ? "true" : "false"),
    ])
    const gatewayArgs = gateway
      ? [
          "-c",
          "mcp_servers.rooms.command=" + tomlString(gateway.command),
          "-c",
          "mcp_servers.rooms.args=[" + gateway.args.map(tomlString).join(",") + "]",
          "-c",
          "mcp_servers.rooms.enabled=true",
          "-c",
          "mcp_servers.rooms.default_tools_approval_mode='approve'",
          "-c",
          "mcp_servers.rooms.startup_timeout_sec=30",
          "-c",
          "mcp_servers.rooms.env=" + tomlInline(mcpGatewayEnv("codex")),
        ]
      : []
    return [
      ...(access !== "native" ? ["--ask-for-approval", "never"] : []),
      "exec",
      ...(localOnly
        ? [
            "--disable",
            "apps",
            "--disable",
            "plugins",
            ...(!session ? ["--no-subagents"] : []),
            "--web-search",
            "disabled",
          ]
        : []),
      ...(watchDirectives && !localOnly && !session ? ["--no-subagents"] : []),
      ...mcpArgs,
      ...gatewayArgs,
      ...(access !== "native"
        ? [
            "--ignore-user-config",
            ...(win ? ["-c", "windows.sandbox=unelevated"] : []),
            "--sandbox",
            briefOnly ? "read-only" : access,
          ]
        : []),
      ...(watchDirectives && access === "native" ? ["--sandbox", "read-only"] : []),
      ...(session ? ["resume"] : []),
      "--skip-git-repo-check",
      "--json",
      ...(briefOnly ? ["--ephemeral", ...(access === "native" ? ["--sandbox", "read-only"] : [])] : []),
      ...m,
      ...(effort ? ["--effort", effort] : []),
      ...(session ? [session] : []),
      "-",
    ]
  }
  if (runtime === "opencode")
    return ["run", "--standalone", "--format", "json", ...m, ...(session ? ["--session", session] : [])]
  const selected = new Set(mcp)
  const all = mcpServers ?? mcpOptions["deepseek-harness"]
  const off = all.filter((name) => !selected.has(name) && dshMcp[name])
  return [
    "--profile",
    "headless",
    ...off.flatMap((name) => ["--patch", fileURLToPath(new URL("./dsh-off-" + name + ".yml", import.meta.url))]),
    ...(gateway ? ["--patch", fileURLToPath(new URL("./dsh-mcp-gateway.yml", import.meta.url))] : []),
    ...(login ? ["--patch", fileURLToPath(new URL("./dsh-login.yml", import.meta.url))] : []),
    ...(login || model || effort ? ["--patch", fileURLToPath(new URL("./dsh-model.yml", import.meta.url))] : []),
    "--json",
    "--approval-policy",
    "never",
    ...(session ? ["--session-id", session] : []),
    "-",
  ]
}

function command(exe: string, args: string[], runtime: RuntimeKind) {
  if (win && /\.cmd$/i.test(exe)) {
    const bin = join(dirname(exe), "node_modules")
    const entry = join(bin, "@deepseek-ai", "dsh", "lib", "bin.js")
    if (runtime === "deepseek-harness" && existsSync(entry)) {
      const node = join(bin, "node-win-x64", "bin", "node.exe")
      return [existsSync(node) ? node : process.execPath, entry, ...args]
    }
    if ([exe, ...args].some((a) => /["&|<>^%!\r\n]/.test(a)))
      throw Error("启动路径包含批处理特殊字符，请指定原生可执行文件")
    return [
      join(process.env.SystemRoot!, "System32", "cmd.exe"),
      "/d",
      "/v:off",
      "/s",
      "/c",
      '"' + [exe, ...args].map((a) => '"' + a + '"').join(" ") + '"',
    ]
  }
  return [exe, ...args]
}

export interface Usage {
  input: number
  output: number
  cached: number
}

export class Stream {
  session = ""
  text = ""
  directive = ""
  watchDirectives = false
  done = false
  error = ""
  message = ""
  usage?: Usage
  private incomplete = false
  amounts(input: Pick<CliInput, "runtime" | "session" | "previousUsage">): { usage?: Usage; usageTotal?: Usage } {
    const total = this.usage
    if (input.runtime !== "codex" || !total) return { usage: total }
    if (!input.session) return { usage: total, usageTotal: total }
    const prev = input.previousUsage
    if (!prev) return { usageTotal: total }
    const usage = {
      input: total.input - prev.input,
      output: total.output - prev.output,
      cached: total.cached - prev.cached,
    }
    if (Object.values(usage).some((n) => !Number.isSafeInteger(n) || n < 0) || usage.cached > usage.input)
      return { usageTotal: total }
    return { usage, usageTotal: total }
  }

  private account(input: number, output: number, cached = 0, written = 0, reasoning = 0) {
    if (this.incomplete) return
    if (![input, output, cached, written, reasoning].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      this.incomplete = true
      this.usage = undefined
      return
    }
    this.usage ??= { input: 0, output: 0, cached: 0 }
    this.usage.input += input + cached + written
    this.usage.output += output + reasoning
    this.usage.cached += cached
  }
  read(runtime: RuntimeKind, line: string) {
    let e
    try {
      e = JSON.parse(line)
    } catch {
      return
    }
    if (!e || typeof e !== "object") return
    if (e.type === "error" || e.type === "turn.failed") {
      this.error = String(e.error?.data?.message || e.error?.message || e.message || "调用失败")
      return
    }
    if (runtime === "codex") {
      if (e.type === "thread.started") this.session = e.thread_id
      if (e.type === "item.completed" && e.item?.type === "agent_message") {
        this.text = e.item.text
        if (this.watchDirectives && !this.directive && hasDirective(this.text)) this.directive = this.text
      }
      if (e.type === "turn.completed") {
        this.done = true
        const u = e.usage
        const cached = u?.cached_input_tokens ?? 0
        this.account(u?.input_tokens - cached, u?.output_tokens, cached)
      }
    } else if (runtime === "opencode") {
      if (e.sessionID) this.session = e.sessionID
      if (e.type === "step_start") this.done = false
      if (e.type === "text" && typeof e.part?.text === "string") {
        if (this.message !== e.part.messageID) this.text = ""
        this.message = e.part.messageID
        this.text += e.part.text
      }
      if (e.type === "step_finish") {
        this.done = e.part?.reason === "stop" || e.part?.reason === "end_turn"
        const u = e.part?.tokens
        this.account(u?.input, u?.output, u?.cache?.read, u?.cache?.write, u?.reasoning)
      }
    } else if (e.type === "status" && e.phase === "step_end") {
      const u = e.usage
      this.account(u?.inputTokens, u?.outputTokens, u?.cacheReadTokens, u?.cacheWriteTokens)
    } else if (e.type === "final") {
      this.done = e.reason?.kind === "completed"
      this.session = e.sessionId
      this.text = e.text
      this.error = e.reason?.error?.message || ""
    } else if (e.type === "text") this.text = e.text
  }
}

function hasDirective(text: string) {
  for (const line of text.split(/\r?\n/)) {
    const hit = line.match(/^\s*(?:START|STAFF|WORKFLOW|WORKSPACE)\s+(\{.*\})\s*$/)
    if (!hit) continue
    try {
      const parsed = JSON.parse(hit[1])
      if (parsed && typeof parsed === "object") return true
    } catch {}
  }
  return false
}

function failure(detail: string, code: number | null) {
  if (/auth|401|403|api.?key|login|sign.?in|credential|登录|密钥/i.test(detail))
    return "认证失败，请检查此工具的登录状态或模型配置"
  if (/rate.limit|429|quota|limit reached|credit|balance|余额/i.test(detail))
    return "请求受限或额度不足，请检查模型账户"
  if (/overloaded|capacity|temporarily unavailable|service unavailable|try again later|exceeded/i.test(detail))
    return "请求受限或额度不足，请检查模型账户"
  if (/session|thread|resume|会话/i.test(detail)) return "会话续接失败，请检查会话 ID、占用情况和项目目录"
  if (/connect|fetch failed|network|timeout/i.test(detail)) return "连接模型服务失败，请检查网络及服务地址"
  if (/model|provider/i.test(detail)) return "请检查此工具的默认模型和服务商设置"
  return "未收到完整回复，退出码 " + (code ?? "未知") + "。请在同一目录检查工具的命令行配置"
}

export class TurnTimeoutError extends Error {
  constructor(minutes: number) {
    super("单轮超过 " + minutes + " 分钟，已停止")
  }
}

export async function runCli(
  input: CliInput,
): Promise<{ session: string; text: string; usage?: Usage; usageTotal?: Usage }> {
  input.signal.throwIfAborted()
  const exe = detect(input.runtime)
  if (!exe) throw Error("未找到 " + names[input.runtime] + "，请检查安装路径")
  if (!input.mcpServers) input = { ...input, mcpServers: availableMcp(input.runtime) }
  let [file, ...args] = command(exe, argsFor(input), input.runtime)
  const env = { ...process.env }
  for (const key of Object.keys(env))
    if (/^ROOMS_|^CODEX_THREAD_ID$|^CODEX_INTERNAL_|^OPENCODE_ROOMS_ADMIN_TOKEN$/.test(key)) delete env[key]
  if (input.runtime === "deepseek-harness" && (input.login || input.model || input.effort)) {
    const fallbackModel = selectionOptions("deepseek-harness").catalog[0]?.id
    if (!input.model && !fallbackModel)
      throw Error("未读取到 DeepSeek Harness 的可用模型，请检查 Harness 安装或模型配置")
    env.ROOMS_DSH_PROVIDER = input.login ? "deepseek-account" : "deepseek-official"
    env.ROOMS_DSH_MODEL = input.model || fallbackModel!
    if (input.effort) env.ROOMS_DSH_EFFORT = input.effort
  }
  const restricted = input.runtime !== "codex" && input.access && input.access !== "native"
  if (restricted) {
    const mode = input.briefOnly ? "read-only" : input.access!
    const scratch = input.scratch
    if (!scratch || !isAbsolute(scratch) || !restrictedAvailable() || (mode === "workspace-write" && !input.isolated))
      throw Error("无法强制执行所选文件权限")
    if (input.login) throw Error("受限模式无法加载桌面登录。请改用独立环境认证")
    if (/cmd\.exe$/i.test(file)) throw Error("受限模式请指定原生 CLI，无法使用批处理启动器")
    mkdirSync(scratch, { recursive: true })
    for (const k of Object.keys(env)) {
      if (
        !/^(PATH|PATHEXT|SystemRoot|windir|COMSPEC|SYSTEMDRIVE|PROGRAMFILES.*|LANG|LC_ALL|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ROOMS_DSH_.*)$/i.test(
          k,
        ) &&
        !(
          input.runtime === "deepseek-harness"
            ? /^DEEPSEEK_API_KEY$/i
            : /^(OPENCODE_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|ANTHROPIC_API_KEY|GOOGLE_API_KEY)$/i
        ).test(k)
      )
        delete env[k]
    }
    for (const k of [
      "HOME",
      "USERPROFILE",
      "TEMP",
      "TMP",
      "APPDATA",
      "LOCALAPPDATA",
      "XDG_CACHE_HOME",
      "XDG_DATA_HOME",
      "XDG_CONFIG_HOME",
      "XDG_STATE_HOME",
      "DSH_HOME",
    ]) {
      const dir = join(scratch, k)
      mkdirSync(dir, { recursive: true })
      env[k] = dir
    }
    args = [mode, scratch, file, ...args]
    file = helper
  }
  const gateway = (!input.access || input.access === "native") && !input.briefOnly ? mcpGateway() : null
  const gatewayEnv = gateway ? mcpGatewayEnv(input.runtime) : null
  if (gatewayEnv) for (const [key, value] of Object.entries(gatewayEnv)) env[key] = value
  if (input.runtime === "opencode") {
    let current
    try {
      current = JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}")
    } catch {
      throw Error("无法合并 OpenCode 环境配置，请切换完整工具模式")
    }
    const config = opencodeMcpConfig(current, opencodeGlobalConfig(), input.mcp ?? [])
    if (gateway && gatewayEnv)
      config.mcp = {
        ...(config.mcp && typeof config.mcp === "object" ? config.mcp : {}),
        rooms: {
          type: "local",
          command: [gateway.command, ...gateway.args],
          environment: gatewayEnv,
          enabled: true,
        },
      }
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
  }
  const child = spawn(file, args, {
    cwd: input.cwd,
    windowsHide: true,
    windowsVerbatimArguments: win && /cmd\.exe$/i.test(file),
    env,
    detached: !win,
  })
  const stream = new Stream()
  stream.watchDirectives = !!input.watchDirectives
  let detail = "",
    bytes = 0
  let reason: Error | undefined
  let early = false
  const killChild = () => {
    if (!child.pid || child.exitCode !== null) return
    if (win)
      spawnSync(join(process.env.SystemRoot!, "System32", "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"], {
        windowsHide: true,
        timeout: 5000,
        stdio: "ignore",
      })
    else
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {}
    child.kill()
  }
  const stop = (why: string | Error) => {
    if (reason) return
    reason = typeof why === "string" ? Error(why) : why
    killChild()
  }
  const cancel = () => stop("已停止")
  input.signal.addEventListener("abort", cancel, { once: true })
  const limit = input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : 120 * 60 * 1000
  const timer = setTimeout(() => stop(new TurnTimeoutError(Math.round(limit / 60000))), limit)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", () => reject(Error("无法启动命令，请检查路径、项目目录和执行权限")))
      child.once("exit", (code) => {
        const guard = setTimeout(() => {
          child.stdout.destroy()
          child.stderr.destroy()
          resolve(code)
        }, 700)
        guard.unref()
        child.once("close", () => clearTimeout(guard))
      })
      child.once("close", resolve)
      child.stdin.on("error", () => {})
      child.stderr.setEncoding("utf8").on("data", (s) => {
        detail = (detail + s).slice(-4096)
      })
      child.stdout.on("data", (b) => {
        if ((bytes += b.length) > 32 * 1024 * 1024) stop("输出超过 32 MiB，已停止")
      })
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
        const last = stream.text
        stream.read(input.runtime, line)
        if (stream.text && stream.text !== last) input.preview(stream.text.slice(0, 3000))
        if (input.watchDirectives && stream.directive && !early) {
          early = true
          killChild()
        }
      })
      child.stdin.end(input.prompt + "\n")
    })
    if (reason) throw reason
    if (restricted && code === 125) throw Error("Windows 权限隔离启动失败，已拒绝执行")
    if (!early && (code !== 0 || !stream.done || !stream.text?.trim() || !stream.session))
      throw Error(failure(stream.error + " " + detail, code))
    if (stream.session && input.session && stream.session !== input.session)
      throw Error("工具返回了不同的会话，已阻止混入上下文")
    return {
      session: stream.session || input.session || "",
      text: early ? stream.directive : stream.text,
      ...stream.amounts(input),
    }
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener("abort", cancel)
  }
}
