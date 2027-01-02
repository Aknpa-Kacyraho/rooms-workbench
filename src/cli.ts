import { execFile, spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import type { RuntimeKind } from "./types.ts"
import { apiProtocolNames, apiRuntimeFor, type ApiProvider, type ApiProtocol } from "./api.ts"
import { apiProxyEnv, systemProxy } from "./proxy.ts"
export { apiProxyEnv, systemProxy }

export const names: Record<string, string> = {
  opencode: "OpenCode",
  codex: "Codex",
  "deepseek-harness": "DeepSeek Harness",
  "claude-code": "Claude Code",
  "gemini-cli": "Gemini CLI",
  "qwen-code": "Qwen Code",
  "copilot-cli": "GitHub Copilot CLI",
  "cursor-cli": "Cursor CLI",
  goose: "Goose",
}
const keys: Record<string, string> = {
  opencode: "OPENCODE",
  codex: "CODEX",
  "deepseek-harness": "DSH",
  "claude-code": "CLAUDE",
  "gemini-cli": "GEMINI",
  "qwen-code": "QWEN",
  "copilot-cli": "COPILOT",
  "cursor-cli": "CURSOR",
  goose: "GOOSE",
}
const win = process.platform === "win32"
const binaryNames: Record<string, string[]> = {
  opencode: ["opencode"],
  codex: ["codex"],
  "deepseek-harness": ["dsh"],
  "claude-code": ["claude"],
  "gemini-cli": ["gemini"],
  "qwen-code": ["qwen"],
  "copilot-cli": ["copilot"],
  "cursor-cli": ["cursor-agent", "agent", "cursor"],
  goose: ["goose"],
}

type ExternalKind = "claude-stream" | "gemini-json" | "qwen-json" | "copilot-json" | "cursor-stream" | "goose-json"
type ExternalSpec = {
  kind: ExternalKind
  output: "jsonl" | "json" | "auto"
  efforts: string[]
  hint: string
  args: (o: { model: string; effort: string; session?: string; resuming: boolean; briefOnly: boolean }) => string[]
  synthetic?: boolean
  envKey?: string
}
const externalSpecs: Record<string, ExternalSpec> = {
  "claude-code": {
    kind: "claude-stream",
    output: "jsonl",
    efforts: [],
    hint: "模型留空使用 Claude Code 账户默认模型，也可填写 sonnet / opus 等模型别名或完整模型名；登录沿用本机 Claude Code。",
    args: ({ model, session, resuming, briefOnly }) => [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      briefOnly ? "plan" : "bypassPermissions",
      ...(model ? ["--model", model] : []),
      ...(resuming && session ? ["--resume", session] : []),
    ],
  },
  "gemini-cli": {
    kind: "gemini-json",
    output: "json",
    efforts: [],
    hint: "模型留空使用 Gemini CLI 默认模型，可填写 Gemini 模型 ID；登录沿用本机 Gemini CLI。",
    args: ({ model, session, resuming, briefOnly }) => [
      "-p",
      " ",
      "--output-format",
      "json",
      "--skip-trust",
      "--approval-mode",
      briefOnly ? "plan" : "yolo",
      ...(model ? ["--model", model] : []),
      ...(resuming && session ? ["--resume", session] : []),
    ],
  },
  "qwen-code": {
    kind: "qwen-json",
    output: "json",
    efforts: [],
    hint: "模型留空使用 Qwen Code 默认模型，可填写 Qwen 模型 ID；登录沿用本机 Qwen Code。",
    args: ({ model, session, resuming, briefOnly }) => [
      "-p",
      " ",
      "--output-format",
      "json",
      "--approval-mode",
      briefOnly ? "plan" : "yolo",
      ...(model ? ["--model", model] : []),
      ...(resuming && session ? ["--resume", session] : []),
    ],
  },
  "copilot-cli": {
    kind: "copilot-json",
    output: "jsonl",
    efforts: [],
    hint: "模型留空使用 Copilot CLI 默认模型，可填写 gpt-5 / claude-sonnet-4.5 等模型名；登录沿用本机 Copilot CLI。",
    args: ({ model, session, resuming, briefOnly }) => [
      "--output-format",
      "json",
      ...(briefOnly ? ["--plan"] : ["--allow-all-tools", "--allow-all-paths"]),
      "--no-ask-user",
      ...(model ? ["--model", model] : []),
      ...(resuming && session ? ["--resume", session] : []),
    ],
  },
  "cursor-cli": {
    kind: "cursor-stream",
    output: "jsonl",
    efforts: [],
    hint: "模型留空使用 Cursor CLI 默认模型，可填写 Cursor 模型名；登录沿用本机 Cursor CLI。",
    args: ({ model, session, resuming, briefOnly }) => [
      "--print",
      "--output-format",
      "stream-json",
      ...(!briefOnly ? ["--force"] : []),
      ...(model ? ["--model", model] : []),
      ...(resuming && session ? ["--resume", session] : []),
    ],
  },
  goose: {
    kind: "goose-json",
    output: "json",
    efforts: [],
    synthetic: true,
    hint: "模型留空使用 Goose 默认模型，可填写具体模型名；登录和 provider 沿用本机 Goose 配置。",
    args: ({ model, session, resuming }) => [
      "run",
      "--output-format",
      "json",
      "-i",
      "-",
      ...(session ? ["-n", "rooms-" + session] : []),
      ...(resuming ? ["-r"] : []),
      ...(model ? ["--model", model] : []),
    ],
  },
}

type CustomAgent = {
  id: string
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  models: string[]
  efforts: string[]
  hint: string
  output: "jsonl" | "text"
}
let agentsDir = ""
let customStamp = ""
let customAgents = new Map<string, CustomAgent>()
function refreshCustomAgents() {
  if (!agentsDir) {
    customAgents = new Map()
    customStamp = ""
    return
  }
  let files: string[] = []
  try {
    files = readdirSync(agentsDir).filter((name) => /\.json$/i.test(name)).sort()
  } catch {
    customAgents = new Map()
    customStamp = ""
    return
  }
  const stamp = agentsDir + "|" + files.map((name) => name + ":" + (statSync(join(agentsDir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0)).join(",")
  if (stamp === customStamp) return
  const next = new Map<string, CustomAgent>()
  for (const file of files) {
    try {
      const raw = JSON.parse(readFileSync(join(agentsDir, file), "utf8"))
      const id = typeof raw?.id === "string" ? raw.id.trim().toLowerCase() : ""
      if (
        !/^[a-z0-9][a-z0-9-]{1,31}$/.test(id) ||
        /^api-/i.test(id) ||
        id in Object.prototype ||
        id === "prototype" ||
        Object.hasOwn(names, id) ||
        next.has(id)
      )
        continue
      const command = typeof raw.command === "string" ? raw.command.trim() : ""
      if (!command || command.length > 2048) continue
      const list = (value: unknown) =>
        Array.isArray(value) ? [...new Set(value.filter((x: unknown): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()))] : []
      const env: Record<string, string> = {}
      if (raw.env && typeof raw.env === "object" && !Array.isArray(raw.env))
        for (const [key, value] of Object.entries(raw.env))
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && value !== undefined && value !== null) env[key] = String(value)
      next.set(id, {
        id,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 60) : id,
        command,
        args: Array.isArray(raw.args) ? raw.args.filter((x: unknown): x is string => typeof x === "string").slice(0, 64) : [],
        env,
        models: list(raw.models).slice(0, 64),
        efforts: list(raw.efforts).slice(0, 16),
        hint: typeof raw.hint === "string" ? raw.hint.trim().slice(0, 300) : "自定义 Agent 适配器（通过 data/agents 目录接入）。",
        output: raw.output === "text" ? "text" : "jsonl",
      })
    } catch {}
  }
  customAgents = next
  customStamp = stamp
}
export function configureAgents(dir: string) {
  agentsDir = dir || ""
  customStamp = ""
  refreshCustomAgents()
}
type ApiConfig = {
  id: string
  runtime: string
  name: string
  protocol: ApiProtocol
  baseUrl: string
  apiKey: string
  models: string[]
  stateDir: string
}
let apiConfigs = new Map<string, ApiConfig>()
export function configureApis(providers: ApiProvider[], stateDir = "") {
  apiConfigs = new Map(
    providers.map((provider) => {
      const runtime = apiRuntimeFor(provider.id)
      return [
        runtime,
        {
          id: provider.id,
          runtime,
          name: provider.name,
          protocol: provider.protocol === "anthropic" ? "anthropic" : "openai",
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey || "",
          models: provider.models || [],
          stateDir,
        } satisfies ApiConfig,
      ] as const
    }),
  )
}
export function apiRuntime(runtime: RuntimeKind) {
  return apiConfigs.get(runtime)
}
export function apiRuntimeInfo(runtime: string) {
  const provider = apiConfigs.get(runtime)
  return provider
    ? {
        id: provider.id,
        protocol: provider.protocol,
        protocolName: apiProtocolNames[provider.protocol],
        baseUrl: provider.baseUrl,
        models: provider.models.length,
      }
    : undefined
}
export function runtimeList(): RuntimeKind[] {
  refreshCustomAgents()
  return [...Object.keys(names), ...customAgents.keys(), ...apiConfigs.keys()].sort((a, b) => {
    const core = ["opencode", "codex", "deepseek-harness"]
    const ia = core.indexOf(a),
      ib = core.indexOf(b)
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    return a.localeCompare(b)
  })
}
export function isRuntime(runtime: unknown): runtime is RuntimeKind {
  if (typeof runtime !== "string") return false
  refreshCustomAgents()
  return Object.hasOwn(names, runtime) || customAgents.has(runtime) || apiConfigs.has(runtime)
}
const own = (table: Record<string, any>, key: string) => (Object.hasOwn(table, key) ? table[key] : undefined)
export function runtimeName(runtime: string): string {
  refreshCustomAgents()
  const api = apiConfigs.get(runtime)
  if (api) return api.name + " · API"
  return own(names, runtime) || customAgents.get(runtime)?.name || runtime
}
function customAgent(runtime: string) {
  refreshCustomAgents()
  return customAgents.get(runtime)
}
function externalSpec(runtime: string): ExternalSpec | undefined {
  return own(externalSpecs, runtime)
}
function searchBinary(name: string) {
  const paths = (process.env.PATH || "").split(delimiter).filter(isAbsolute)
  const exts = win ? [".exe", ".cmd", ".bat"] : [""]
  const choices = paths.flatMap((p) => exts.map((ext) => join(p, name + ext)))
  return choices.find((p) => isAbsolute(p) && statSync(p, { throwIfNoEntry: false })?.isFile())
}
export function detect(runtime: RuntimeKind) {
  if (apiConfigs.has(runtime)) return process.execPath
  const custom = process.env["ROOMS_" + (own(keys, runtime) || runtime.replace(/[^A-Za-z0-9]/g, "_").toUpperCase())]
  if (custom && isAbsolute(custom) && statSync(custom, { throwIfNoEntry: false })?.isFile()) return custom
  const manifest = customAgent(runtime)
  if (manifest) {
    if (isAbsolute(manifest.command)) {
      const file = statSync(manifest.command, { throwIfNoEntry: false })
      return file?.isFile() ? manifest.command : undefined
    }
    return searchBinary(manifest.command)
  }
  const bins = own(binaryNames, runtime) || [runtime]
  const choices = bins.flatMap((name) => {
    const found = searchBinary(name)
    return found ? [found] : []
  })
  if (win) {
    if (runtime === "opencode")
      choices.push(join(process.env.LOCALAPPDATA || "", "Programs", "@opencode-aidesktop", "opencode-cli.exe"))
    if (runtime === "deepseek-harness" && process.env.DSH_HOME)
      choices.push(join(dirname(process.env.DSH_HOME), "dsh.cmd"))
  }
  return choices.find((p) => isAbsolute(p) && statSync(p, { throwIfNoEntry: false })?.isFile())
}
function isLocalSession(session?: string) {
  return !!session && session.startsWith("local-")
}

const variant = /^[a-z0-9][a-z0-9_.-]{0,39}$/i
const modelName = /^[a-z0-9][a-z0-9_.:@-]*(?:\/[a-z0-9][a-z0-9_.:@-]*)*$/i
const freeModelName = /^[a-z0-9][a-z0-9_.:@/\[\]-]{0,159}$/i
const deepSeekEfforts = ["off", "low", "high", "max"]
const codexEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]

export type ModelChoice = {
  id: string
  name: string
  source: string
  provider: string
  efforts: string[]
}
export type SelectionOptions = {
  models: string[]
  efforts: string[]
  hint: string
  catalog: ModelChoice[]
  freeModel: boolean
}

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
    freeModel: false,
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

const externalInstalled = (runtime: string) => !!detect(runtime)
function externalHint(runtime: string, hint: string) {
  return externalInstalled(runtime)
    ? hint
    : hint +
        " 未检测到可执行文件：请先安装并确保命令在 PATH 中（Windows 支持 .exe/.cmd/.bat），或用环境变量 ROOMS_" +
        (own(keys, runtime) || runtime.toUpperCase().replace(/[^A-Z0-9]/g, "_")) +
        " 指定程序绝对路径。安装后刷新工作台即可自动接入。"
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
      freeModel: false,
    }
  }
  if (runtime === "deepseek-harness") {
    const dsh = dshSelection()
    return {
      models: dsh.catalog.map((item) => item.id),
      efforts: dsh.efforts,
      hint: "模型来自本机 DeepSeek Harness 的模型目录；推理强度按 Harness 分档，登录来源在下方标明。",
      catalog: dsh.catalog,
      freeModel: false,
    }
  }
  const api = apiRuntime(runtime)
  if (api) {
    const label = apiProtocolNames[api.protocol]
    const hint = api.models.length
      ? "模型来自 " + api.baseUrl + " 的模型列表（" + label + " API）；可在 设置 → API 接入 重新获取模型。"
      : "尚未获取模型列表：请先在 设置 → API 接入 获取模型，或直接填写模型 ID（" + api.baseUrl + "，" + label + "）。"
    return {
      models: api.models,
      efforts: [],
      hint,
      catalog: api.models.map((id) => ({ id, name: id, source: api.name + " · API", provider: runtime, efforts: [] })),
      freeModel: api.models.length === 0,
    }
  }
  const ext = externalSpec(runtime)
  if (ext)
    return {
      models: [],
      efforts: ext.efforts,
      hint: externalHint(runtime, ext.hint),
      catalog: [],
      freeModel: true,
    }
  const man = customAgent(runtime)
  if (man) {
    const hint = (man.hint || "自定义 Agent 适配器。") + (externalInstalled(runtime) ? "" : " 未检测到命令 " + man.command + "。")
    return {
      models: man.models,
      efforts: man.efforts,
      hint,
      catalog: man.models.map((id) => ({ id, name: id, source: man.name, provider: runtime, efforts: man.efforts })),
      freeModel: true,
    }
  }
  return { models: [], efforts: [], hint: "", catalog: [], freeModel: true }
}

export function validateSelection(runtime: RuntimeKind, model: string, effort: string): void {
  if (
    typeof model !== "string" ||
    model.length > 160 ||
    typeof effort !== "string" ||
    (effort && !variant.test(effort))
  )
    throw Error("模型名称或推理强度格式不正确")
  const api = apiRuntime(runtime)
  if (api) {
    if (model && !freeModelName.test(model)) throw Error("模型名称格式不正确")
    if (!model && !api.models.length) throw Error("请填写 API 模型名称，或先在 设置 → API 接入 获取模型")
    if (effort) throw Error(runtimeName(runtime) + " 不支持这种推理强度")
    return
  }
  if (externalSpec(runtime) || customAgent(runtime)) {
    if (model && !freeModelName.test(model)) throw Error("模型名称格式不正确")
    const allowed = externalSpec(runtime)?.efforts || customAgent(runtime)?.efforts || []
    if (effort && !allowed.includes(effort)) throw Error(runtimeName(runtime) + " 不支持这种推理强度")
    return
  }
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
    throw Error(runtimeName(runtime) + " 不支持这种推理强度")
}

export type Access = "native" | "read-only" | "workspace-write"

const helper = fileURLToPath(new URL("../runtime/Restricted.exe", import.meta.url))
export const restrictedAvailable = () => win && existsSync(helper)
export function restrictedSupported(runtime: RuntimeKind) {
  if (runtime === "codex") return true
  if (runtime !== "opencode" && runtime !== "deepseek-harness") return false
  return restrictedAvailable()
}
export function hasRoomsMcp(runtime: RuntimeKind) {
  return runtime === "opencode" || runtime === "codex" || runtime === "deepseek-harness"
}
export function validateAccess(runtime: RuntimeKind, access: Access) {
  if (access === "native") return
  if (access !== "read-only" && access !== "workspace-write") throw Error("未知工具权限")
  if (!["codex", "opencode", "deepseek-harness"].includes(runtime))
    throw Error(runtimeName(runtime) + " 仅支持工具原有权限，不支持强制只读或工作区可写。")
  if (runtime !== "codex" && !restrictedAvailable())
    throw Error(runtimeName(runtime) + " 无法强制此权限，已阻止调用。请改用 Codex 或明确选择工具原生权限。")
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
  if (runtime === "deepseek-harness") return [...mcpOptions["deepseek-harness"]]
  return []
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
  fresh?: boolean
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
  prompt = "",
  fresh = false,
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
    return ["run", "--standalone", "--format", "json", "--thinking", ...m, ...(session ? ["--session", session] : [])]
  if (runtime === "deepseek-harness") {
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
  if (apiConfigs.has(runtime))
    return ["--use-env-proxy", fileURLToPath(new URL("./api-agent.ts", import.meta.url))]
  const ext = externalSpec(runtime)
  if (ext)
    return ext.args({
      model,
      effort,
      session,
      resuming: ext.synthetic ? !!session && !fresh : !!session,
      briefOnly: !!briefOnly,
    })
  const man = customAgent(runtime)
  if (man) return customArgs(man, { prompt, model, effort, session })
  throw Error(runtimeName(runtime) + " 不是已接入的工具")
}

function customArgs(man: CustomAgent, values: { prompt: string; model: string; effort: string; session: string }) {
  const table: Record<string, string> = { ...values }
  const out: string[] = []
  for (const template of man.args) {
    const hits = [...template.matchAll(/\{([a-z]+)\}/gi)]
    const value = (hit: RegExpMatchArray) => (Object.hasOwn(table, hit[1].toLowerCase()) ? table[hit[1].toLowerCase()] : null)
    if (!hits.length) {
      out.push(template)
      continue
    }
    const pure = template.match(/^\{([a-z]+)\}$/i)
    if (pure) {
      const key = pure[1].toLowerCase()
      if (!Object.hasOwn(table, key)) {
        out.push(template)
        continue
      }
      const filled = table[key]
      if (filled) out.push(filled)
      else {
        const last = out[out.length - 1]
        if (out.length && last && /^--?[A-Za-z0-9]/.test(last) && !last.includes("=")) out.pop()
      }
      continue
    }
    const resolved = hits.map(value)
    if (resolved.some((item) => item === null)) {
      out.push(template)
      continue
    }
    if (resolved.some((item) => !item)) continue
    out.push(template.replace(/\{([a-z]+)\}/gi, (_, key: string) => table[key.toLowerCase()]))
  }
  return out
}

function command(exe: string, args: string[], runtime: RuntimeKind) {
  if (win && /\.(cmd|bat)$/i.test(exe)) {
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
  completedText = ""
  usage?: Usage
  private incomplete = false
  private thinking = ""
  private thinkMessage = ""
  private activity = ""
  live(limit = 3000) {
    const sections: string[] = []
    if (this.activity) sections.push(this.activity)
    if (this.thinking) sections.push("思考中…\n" + this.thinking)
    if (this.text) sections.push(this.text)
    const all = sections.join("\n\n")
    return all.length > limit ? "…" + all.slice(all.length - limit + 1) : all
  }
  private toolEvent(part: any) {
    const name = typeof part?.tool === "string" ? part.tool : typeof part?.name === "string" ? part.name : ""
    if (!name) return
    const input = part?.state?.input && typeof part.state.input === "object" ? part.state.input : {}
    const raw = [input.command, input.filePath, input.path, input.pattern, input.query, input.description, input.url].find(
      (value) => typeof value === "string" && !!value.trim(),
    )
    const brief = typeof raw === "string" ? " · " + raw.replace(/\s+/g, " ").trim().slice(0, 120) : ""
    const failed = part?.state?.status === "error" ? "（失败）" : ""
    this.activity = "工具 " + name + brief + failed
  }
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
    this.readObject(runtime, e)
  }
  consume(runtime: RuntimeKind, raw: string) {
    const trimmed = raw.trim()
    if (!trimmed) return
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        for (const item of parsed) if (item && typeof item === "object") this.readDocument(runtime, item)
      } else if (parsed && typeof parsed === "object") this.readDocument(runtime, parsed)
      return
    } catch {}
    for (const line of trimmed.split(/\r?\n/)) if (line.trim()) this.read(runtime, line)
  }
  private readDocument(runtime: RuntimeKind, e: any) {
    const kind = externalSpec(runtime)?.kind
    if (kind === "gemini-json") return this.geminiObject(e)
    if (kind === "goose-json") return this.gooseDoc(e)
    this.readObject(runtime, e)
  }
  private readObject(runtime: RuntimeKind, e: any) {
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
      if (e.type === "item.completed" && e.item?.type === "reasoning" && typeof e.item.text === "string" && e.item.text.trim())
        this.thinking = e.item.text.slice(-8000)
      if (e.type === "item.completed" && e.item?.type === "command_execution" && typeof e.item.command === "string")
        this.activity = "工具 shell · " + e.item.command.replace(/\s+/g, " ").trim().slice(0, 120)
      if (e.type === "turn.completed") {
        this.done = true
        const u = e.usage
        const cached = u?.cached_input_tokens ?? 0
        this.account(u?.input_tokens - cached, u?.output_tokens, cached)
      }
      return
    }
    if (runtime === "opencode") {
      if (e.sessionID) this.session = e.sessionID
      if (e.type === "step_start") this.done = false
      if (e.type === "reasoning" && typeof e.part?.text === "string") {
        if (this.thinkMessage !== e.part.messageID) {
          this.thinkMessage = e.part.messageID
          this.thinking = ""
        }
        this.thinking = (this.thinking + e.part.text).slice(-8000)
      }
      if (e.type === "text" && typeof e.part?.text === "string") {
        if (this.message !== e.part.messageID) {
          this.text = ""
          if (this.thinkMessage !== e.part.messageID) this.thinking = ""
          this.message = e.part.messageID
        }
        this.text += e.part.text
      }
      if (e.type === "tool_use" && e.part) this.toolEvent(e.part)
      if (e.type === "retry") this.activity = "请求受限，等待自动重试" + (e.attempt ? "（第 " + e.attempt + " 次）" : "") + "…"
      if (e.type === "step_finish") {
        this.done = e.part?.reason === "stop" || e.part?.reason === "end_turn"
        if (this.done && this.text.trim() && (!e.part?.messageID || e.part.messageID === this.message))
          this.completedText = this.text
        const u = e.part?.tokens
        this.account(u?.input, u?.output, u?.cache?.read, u?.cache?.write, u?.reasoning)
      }
      return
    }
    const kind = externalSpec(runtime)?.kind
    if (runtime === "deepseek-harness") {
      if (e.type === "status" && e.phase === "step_end") {
        const u = e.usage
        this.account(u?.inputTokens, u?.outputTokens, u?.cacheReadTokens, u?.cacheWriteTokens)
      } else if (e.type === "final") {
        this.done = e.reason?.kind === "completed"
        this.session = e.sessionId
        this.text = e.text
        this.error = e.reason?.error?.message || ""
      } else if (e.type === "text") this.text = e.text
      return
    }
    if (kind === "claude-stream" || kind === "cursor-stream" || kind === "qwen-json") return this.claudeEvent(e)
    if (kind === "gemini-json") return this.geminiObject(e)
    if (kind === "copilot-json") return this.copilotEvent(e)
    if (kind === "goose-json") return this.gooseDoc(e)
    if (apiConfigs.has(runtime) || customAgent(runtime)) this.customEvent(e)
  }
  private markDirective() {
    if (this.watchDirectives && !this.directive && hasDirective(this.text)) this.directive = this.text
  }
  private usageOf(input: unknown, output: unknown, cached: unknown = 0, written: unknown = 0, reasoning: unknown = 0) {
    const nums = [input, output, cached, written, reasoning]
    if (!nums.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) return
    this.account(input as number, output as number, cached as number, written as number, reasoning as number)
  }
  private claudeEvent(e: any) {
    const session = e.session_id ?? e.sessionId ?? e.chat_id ?? e.thread_id
    if (typeof session === "string" && session) this.session = session
    if (e.type === "assistant") {
      const text = messageText(e.message?.content ?? e.content)
      if (text) {
        this.text = text
        this.markDirective()
      }
      return
    }
    if (e.type === "result") {
      const failed = e.is_error === true || e.subtype === "error" || (typeof e.subtype === "string" && e.subtype.startsWith("error"))
      if (failed) {
        const errors = Array.isArray(e.errors) ? e.errors.filter((x: unknown) => typeof x === "string").join("; ") : ""
        this.error = String((typeof e.result === "string" && e.result) || errors || e.error?.message || e.subtype || "调用失败")
        return
      }
      this.done = true
      if (typeof e.result === "string" && e.result.trim()) this.text = e.result
      else if (typeof e.response === "string") this.text = e.response
      this.markDirective()
      const u = e.usage && typeof e.usage === "object" ? e.usage : {}
      this.usageOf(
        u.input_tokens ?? u.inputTokens ?? u.input,
        u.output_tokens ?? u.outputTokens ?? u.output,
        u.cache_read_input_tokens ?? u.cached_tokens ?? u.cached ?? 0,
        u.cache_creation_input_tokens ?? u.cacheWriteTokens ?? 0,
        u.reasoning_output_tokens ?? u.reasoning ?? 0,
      )
    }
  }
  private geminiObject(e: any) {
    if (typeof e.session_id === "string" && e.session_id) this.session = e.session_id
    if (e.error) {
      this.error = typeof e.error === "string" ? e.error : String(e.error.message || e.error.type || "调用失败")
      return
    }
    if (typeof e.response === "string") {
      this.text = e.response
      this.markDirective()
      this.done = true
    }
    const models = e.stats?.models
    if (models && typeof models === "object") {
      let input = 0,
        output = 0,
        cached = 0,
        reasoning = 0,
        ok = true
      for (const item of Object.values<any>(models)) {
        const t = item?.tokens || {}
        const vals = [t.input ?? t.prompt, t.candidates, t.cached ?? 0, t.thoughts ?? 0]
        if (!vals.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
          ok = false
          break
        }
        input += vals[0]
        output += vals[1]
        cached += vals[2]
        reasoning += vals[3]
      }
      if (ok && input + output + cached + reasoning > 0)
        this.usageOf(Math.max(0, input - cached), output, cached, 0, reasoning)
    } else if (typeof e.response === "string" && e.usage && typeof e.usage === "object") {
      const u = e.usage
      this.usageOf(u.input_tokens ?? u.inputTokens ?? u.input, u.output_tokens ?? u.outputTokens ?? u.output, u.cached_tokens ?? 0, 0, u.reasoning_tokens ?? 0)
    }
  }
  private copilotEvent(e: any) {
    const d = e.data && typeof e.data === "object" ? e.data : e
    const session = d.sessionId ?? e.sessionId ?? d.session_id ?? e.session_id
    if (typeof session === "string" && session) this.session = session
    if (e.type === "assistant.message") {
      if (typeof d.content === "string") {
        this.text = d.content
        this.markDirective()
      }
      return
    }
    if (e.type === "assistant.message_delta") {
      if (typeof d.deltaContent === "string") {
        this.text += d.deltaContent
        this.markDirective()
      }
      return
    }
    if (e.type === "session.error") {
      this.error = String(d.message || d.error?.message || d.errorType || "调用失败")
      return
    }
    if (e.type === "result") {
      if (typeof d.result === "string" && d.result.trim()) this.text = d.result
      else if (typeof d.content === "string" && d.content.trim()) this.text = d.content
      const code = d.exitCode ?? e.exitCode
      if (d.error || e.error || (typeof code === "number" && code !== 0)) {
        this.error = String((d.error && (d.error.message || d.error)) || (e.error && e.error.message) || "调用失败")
        return
      }
      this.done = true
      this.markDirective()
      const u = d.usage
      if (u && typeof u === "object" && typeof u.inputTokens === "number")
        this.usageOf(u.inputTokens, u.outputTokens ?? 0, u.cachedTokens ?? 0)
    }
  }
  private gooseDoc(e: any) {
    if (e && typeof e === "object" && e.error) {
      this.error = typeof e.error === "string" ? e.error : String(e.error.message || "调用失败")
      return
    }
    const messages: any[] = Array.isArray(e) ? e : Array.isArray(e?.messages) ? e.messages : []
    let text = ""
    for (const msg of messages) {
      if (!msg || typeof msg !== "object" || msg.role !== "assistant") continue
      const t = messageText(msg.content)
      if (t.trim()) text = t
    }
    if (text) {
      this.text = text
      this.markDirective()
    }
    if (e?.metadata?.status && /error|fail/i.test(String(e.metadata.status))) {
      this.error = String(e.metadata.error || "调用失败")
      return
    }
    if (messages.length || text) this.done = true
  }
  private customEvent(e: any) {
    const session = e.session ?? e.session_id ?? e.sessionId
    if (typeof session === "string" && session) this.session = session
    if (e.type === "error") {
      this.error = String(e.message || e.error?.message || e.error || "调用失败")
      return
    }
    if (e.type === "session") {
      if (typeof e.id === "string" && e.id) this.session = e.id
      return
    }
    if (e.type === "delta" || e.type === "text_delta") {
      const piece = typeof e.text === "string" ? e.text : typeof e.delta === "string" ? e.delta : ""
      if (piece) {
        this.text += piece
        this.markDirective()
      }
      return
    }
    if (e.type === "text") {
      if (typeof e.text === "string") {
        this.text = e.text
        this.markDirective()
      }
      return
    }
    if (e.type === "done" || e.type === "result") {
      const final = typeof e.text === "string" ? e.text : typeof e.result === "string" ? e.result : ""
      if (final) this.text = final
      this.markDirective()
      const u = e.usage && typeof e.usage === "object" ? e.usage : null
      if (u)
        this.usageOf(u.input ?? u.input_tokens ?? 0, u.output ?? u.output_tokens ?? 0, u.cached ?? u.cached_tokens ?? 0, u.written ?? 0, u.reasoning ?? 0)
      this.done = true
    }
  }
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === "string") parts.push(item)
    else if (item && typeof item === "object") {
      const block = item as any
      if (block.type === "text" && typeof block.text === "string") parts.push(block.text)
      else if (!block.type && typeof block.text === "string") parts.push(block.text)
    }
  }
  return parts.join("")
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
  const direct = detail.trim()
  if (/^连接模型服务失败|^请求模型超时/.test(direct)) return "连接模型服务失败，请检查网络及服务地址"
  if (/^认证失败，请检查 API Key/.test(direct)) return "认证失败，请检查此工具的登录状态或模型配置"
  if (
    /insufficient[_ ]?quota|quota.{0,24}(?:exceeded|exhausted|used up)|credit.{0,24}(?:balance|exhausted|insufficient)|balance.{0,24}(?:too low|insufficient)|billing|payment required|余额不足|额度(?:耗尽|用尽)/i.test(
      detail,
    )
  )
    return "额度耗尽或余额不足，请检查模型账户"
  if (/^请求受限或额度不足（429）/.test(direct)) return "请求受限或额度不足，请检查模型账户"
  if (
    /^(接口或模型不存在（404）|模型服务暂时不可用（HTTP|模型接口返回错误（HTTP|模型回复因输出长度|API 返回了无法解析|缺少 API 地址|已达到单轮最多|模型返回了空回复|工具参数不是有效的 JSON)/.test(
      direct,
    )
  )
    return direct.slice(0, 320)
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
  if (!exe) throw Error("未找到 " + runtimeName(input.runtime) + "，请检查安装路径")
  if (!input.mcpServers) input = { ...input, mcpServers: availableMcp(input.runtime) }
  const spec = externalSpec(input.runtime)
  const custom = customAgent(input.runtime)
  if (spec?.synthetic && !input.session && !input.briefOnly)
    input = { ...input, session: "local-" + randomUUID(), fresh: true }
  let [file, ...args] = command(exe, argsFor(input), input.runtime)
  const env = { ...process.env }
  for (const key of Object.keys(env))
    if (/^ROOMS_|^CODEX_THREAD_ID$|^CODEX_INTERNAL_|^OPENCODE_ROOMS_ADMIN_TOKEN$/.test(key)) delete env[key]
  if (custom) Object.assign(env, custom.env)
  const api = apiRuntime(input.runtime)
  if (api) {
    env.ROOMS_API_PROTOCOL = api.protocol
    env.ROOMS_API_BASE_URL = api.baseUrl
    env.ROOMS_API_KEY = api.apiKey
    env.ROOMS_API_MODEL = input.model || api.models[0] || ""
    env.ROOMS_API_SESSION = input.session || ""
    env.ROOMS_API_STATE_DIR = api.stateDir || ""
    env.ROOMS_API_BRIEF = input.briefOnly ? "1" : ""
    apiProxyEnv(env)
  }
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
  const docMode = spec?.output === "json"
  const rawTextMode = custom?.output === "text"
  const chunks: Buffer[] = []
  const rawOutput = () => Buffer.concat(chunks).toString("utf8")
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
        chunks.push(b)
      })
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
        if (docMode || rawTextMode) return
        const last = stream.live()
        stream.read(input.runtime, line)
        const live = stream.live()
        if (live && live !== last) input.preview(live)
        if (input.watchDirectives && stream.directive && !early) {
          early = true
          killChild()
        }
      })
      child.stdin.end(input.prompt + "\n")
    })
    if (reason) throw reason
    if (restricted && code === 125) throw Error("Windows 权限隔离启动失败，已拒绝执行")
    if (docMode) {
      stream.consume(input.runtime, rawOutput())
      const live = stream.live()
      if (live) input.preview(live)
    } else if (rawTextMode) {
      stream.text = rawOutput().trim()
      stream.done = code === 0
      const live = stream.live()
      if (live) input.preview(live)
    } else if (spec?.output === "jsonl" && !early && !stream.done && !stream.session && !stream.text) {
      stream.consume(input.runtime, rawOutput())
      const live = stream.live()
      if (live) input.preview(live)
    }
    const synthetic = !!spec?.synthetic
    const fallbackSession = input.session || (synthetic || custom ? "local-" + randomUUID() : "")
    const session = synthetic ? input.session || fallbackSession : stream.session || fallbackSession
    if (
      !early &&
      input.runtime === "opencode" &&
      code === 0 &&
      !!session &&
      !stream.done &&
      !!stream.completedText.trim() &&
      (!stream.error || /aborted|interrupted/i.test(stream.error))
    ) {
      stream.text = stream.completedText
      stream.done = true
    }
    if (!early && (code !== 0 || !stream.done || !stream.text?.trim() || !session))
      throw Error(failure(stream.error + " " + detail, code))
    if (!synthetic && stream.session && input.session && stream.session !== input.session)
      throw Error("工具返回了不同的会话，已阻止混入上下文")
    return {
      session,
      text: early ? stream.directive : stream.text,
      ...stream.amounts(input),
    }
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener("abort", cancel)
  }
}
