import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

export type ApiProtocol = "openai" | "anthropic"
export type ApiProvider = {
  id: string
  name: string
  protocol: ApiProtocol
  baseUrl: string
  apiKey: string
  models: string[]
}
export type PublicApiProvider = {
  id: string
  runtime: string
  name: string
  protocol: ApiProtocol
  baseUrl: string
  models: string[]
  hasKey: boolean
  keyHint: string
}
export const apiProtocolNames: Record<ApiProtocol, string> = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic",
}
export const apiRuntimePrefix = "api-"
const providerIdPattern = /^[a-z0-9][a-z0-9-]{0,23}$/
const modelPattern = /^[a-z0-9][a-z0-9_.:@/\[\]-]{0,159}$/i
const maxProviders = 20
const maxModels = 400

export function apiRuntimeFor(id: string) {
  return apiRuntimePrefix + id
}
export function apiIdFromRuntime(runtime: string) {
  return runtime.startsWith(apiRuntimePrefix) ? runtime.slice(apiRuntimePrefix.length) : ""
}
export function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw Error("请填写 API 地址")
  const text = raw.trim()
  if (text.length > 300 || /\s/.test(text)) throw Error("API 地址格式不正确")
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw Error("API 地址需以 http:// 或 https:// 开头")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw Error("API 地址需以 http:// 或 https:// 开头")
  if (url.username || url.password) throw Error("请不要在 API 地址中写入账号或密钥，请改填 API Key")
  url.hash = ""
  url.search = ""
  return url.toString().replace(/\/+$/, "").replace(/\/(chat\/completions|messages|models)$/i, "")
}
function cleanModels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== "string") continue
    const id = item.trim()
    if (!id || id.length > 160 || !modelPattern.test(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= maxModels) break
  }
  return out
}
function slugId(name: string, taken: Set<string>) {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
  if (!base || !/^[a-z0-9]/.test(base)) base = "api-" + randomUUID().replace(/-/g, "").slice(0, 6)
  if (!providerIdPattern.test(base)) base = base.slice(0, 24)
  let id = base
  for (let n = 2; taken.has(id); n++) {
    const suffix = "-" + n
    id = base.slice(0, 24 - suffix.length) + suffix
  }
  return id
}
export function normalizeProvider(raw: any, existing?: ApiProvider, taken = new Set<string>()): ApiProvider {
  if (!raw || typeof raw !== "object") throw Error("请填写 API 接入信息")
  const name = typeof raw.name === "string" ? raw.name.trim() : ""
  if (!name || name.length > 40) throw Error("请填写 API 名称（1–40 字）")
  const protocol = raw.protocol === "anthropic" ? "anthropic" : raw.protocol === "openai" ? "openai" : null
  if (!protocol) throw Error("请选择 API 协议")
  const baseUrl = normalizeBaseUrl(raw.baseUrl)
  let apiKey = existing?.apiKey || ""
  if (raw.clearKey === true) apiKey = ""
  else if (typeof raw.apiKey === "string" && raw.apiKey.trim()) {
    apiKey = raw.apiKey.trim()
    if (apiKey.length > 500 || /[\r\n]/.test(apiKey)) throw Error("API Key 格式不正确")
  }
  const models = Array.isArray(raw.models) ? cleanModels(raw.models) : existing?.models || []
  const id = existing ? existing.id : slugId(name, taken)
  if (!providerIdPattern.test(id)) throw Error("API 标识格式不正确")
  return { id, name, protocol, baseUrl, apiKey, models }
}
export function publicProvider(provider: ApiProvider): PublicApiProvider {
  return {
    id: provider.id,
    runtime: apiRuntimeFor(provider.id),
    name: provider.name,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    models: provider.models,
    hasKey: !!provider.apiKey,
    keyHint: provider.apiKey ? (provider.apiKey.length >= 12 ? "尾号 " + provider.apiKey.slice(-4) : "已保存") : "",
  }
}
export function providersFile(dataDir: string) {
  return join(dataDir, "api-providers.json")
}
export function loadApiProviders(dataDir: string): ApiProvider[] {
  try {
    const raw = JSON.parse(readFileSync(providersFile(dataDir), "utf8"))
    const list = Array.isArray(raw?.providers) ? raw.providers : Array.isArray(raw) ? raw : []
    const out: ApiProvider[] = []
    const ids = new Set<string>()
    for (const item of list) {
      if (!item || typeof item !== "object") continue
      const id = typeof item.id === "string" ? item.id.trim().toLowerCase() : ""
      if (!providerIdPattern.test(id) || ids.has(id)) continue
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 40) : id
      const protocol: ApiProtocol = item.protocol === "anthropic" ? "anthropic" : "openai"
      let baseUrl = ""
      try {
        baseUrl = normalizeBaseUrl(item.baseUrl)
      } catch {
        continue
      }
      const apiKey = typeof item.apiKey === "string" ? item.apiKey.trim().slice(0, 500) : ""
      const models = cleanModels(item.models)
      ids.add(id)
      out.push({ id, name, protocol, baseUrl, apiKey, models })
      if (out.length >= maxProviders) break
    }
    return out
  } catch {
    return []
  }
}
export function saveApiProviders(dataDir: string, providers: ApiProvider[]) {
  mkdirSync(dataDir, { recursive: true })
  const file = providersFile(dataDir)
  const tmp = file + ".tmp-" + randomUUID().slice(0, 8)
  writeFileSync(tmp, JSON.stringify({ version: 1, providers }, null, 2), { mode: 0o600 })
  renameSync(tmp, file)
}
export function redactSecret(text: string, secret: string) {
  if (!secret || secret.length < 4) return text
  return text.split(secret).join("***")
}
function fetchError(status: number, body: string, secret: string) {
  const detail = (secret && secret.length < 4 ? "" : redactSecret(body, secret)).replace(/\s+/g, " ").trim().slice(0, 240)
  if (status === 401 || status === 403) return "认证失败，请检查 API Key" + (detail ? "（" + detail + "）" : "")
  if (status === 404) return "未找到模型列表接口（404），请确认 API 地址（OpenAI 兼容通常以 /v1 结尾）"
  if (status === 429) return "请求受限或额度不足（429），请稍后重试或检查账户"
  return "获取模型失败（HTTP " + status + "）" + (detail ? "：" + detail : "")
}
export async function fetchApiModels(
  input: { protocol: ApiProtocol; baseUrl: string; apiKey?: string },
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 25000,
): Promise<string[]> {
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  const protocol: ApiProtocol = input.protocol === "anthropic" ? "anthropic" : "openai"
  const key = typeof input.apiKey === "string" ? input.apiKey.trim() : ""
  const collected: string[] = []
  const seen = new Set<string>()
  let after = ""
  for (let page = 0; page < 6; page++) {
    const url =
      protocol === "anthropic"
        ? baseUrl + "/models?limit=100" + (after ? "&after_id=" + encodeURIComponent(after) : "")
        : baseUrl + "/models"
    const headers: Record<string, string> = { Accept: "application/json" }
    if (protocol === "anthropic") {
      headers["anthropic-version"] = "2023-06-01"
      if (key) headers["x-api-key"] = key
    } else if (key) headers.Authorization = "Bearer " + key
    let res: Response
    try {
      res = await fetchImpl(url, { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      if (/timeout|aborted/i.test(reason)) throw Error("连接 API 超时，请检查服务地址或网络代理")
      throw Error("无法连接 API 服务：" + redactSecret(reason, key).slice(0, 160))
    }
    const text = await res.text()
    if (!res.ok) throw Error(fetchError(res.status, text, key))
    let data: any
    try {
      data = JSON.parse(text)
    } catch {
      throw Error("模型列表接口返回了无法解析的内容，请确认 API 地址是否正确")
    }
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : Array.isArray(data) ? data : []
    for (const row of rows) {
      const id = typeof row === "string" ? row : typeof row?.id === "string" ? row.id : typeof row?.name === "string" ? row.name : ""
      if (!id || id.length > 160 || !modelPattern.test(id) || seen.has(id)) continue
      seen.add(id)
      collected.push(id)
      if (collected.length >= maxModels) break
    }
    if (protocol === "anthropic" && data?.has_more === true && typeof data?.last_id === "string" && data.last_id && collected.length < maxModels) {
      after = data.last_id
      continue
    }
    break
  }
  if (!collected.length) throw Error("接口未返回可用模型，请确认地址与密钥，或保存后手动填写模型")
  collected.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
  return collected
}
function workerEnv(base: Record<string, string | undefined>) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) if (value !== undefined) env[key] = value
  const items = String(env.NO_PROXY || env.no_proxy || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  for (const host of ["localhost", "127.0.0.1", "::1"]) if (!items.includes(host)) items.push(host)
  env.NO_PROXY = items.join(",")
  return env
}
export async function fetchModelsRemote(
  input: { protocol: ApiProtocol; baseUrl: string; apiKey?: string },
  env: Record<string, string | undefined> = process.env,
  timeoutMs = 40000,
  signal?: AbortSignal,
): Promise<string[]> {
  const script = fileURLToPath(new URL("./api-fetch.ts", import.meta.url))
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error("已取消获取模型列表"))
    const child = spawn(process.execPath, ["--use-env-proxy", script], {
      windowsHide: true,
      env: workerEnv(env),
      stdio: ["pipe", "pipe", "pipe"],
    })
    let out = "",
      err = "",
      done = false
    const cleanup = () => signal?.removeEventListener("abort", cancel)
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      clearTimeout(timer)
      cleanup()
      fn()
    }
    const cancel = () => {
      try {
        child.kill()
      } catch {}
      finish(() => reject(Error("已取消获取模型列表")))
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      finish(() => reject(Error("获取模型超时，请检查服务地址或网络代理")))
    }, timeoutMs)
    signal?.addEventListener("abort", cancel, { once: true })
    child.stdin.on("error", () => {})
    child.once("error", () => {
      try {
        child.stdin.destroy()
      } catch {}
      finish(() => reject(Error("无法启动内置 API 辅助进程，请重启 Rooms 后重试")))
    })
    child.stderr.setEncoding("utf8").on("data", (s) => {
      err = (err + s).slice(-2000)
    })
    child.stdout.setEncoding("utf8").on("data", (s) => {
      out += s
      if (out.length > 4 * 1024 * 1024) {
        try {
          child.kill()
        } catch {}
        finish(() => reject(Error("模型列表过大，已停止")))
      }
    })
    child.once("close", (code) => {
      finish(() => {
        try {
          const data = JSON.parse(out)
          if (Array.isArray(data?.models)) resolve(data.models.filter((x: unknown): x is string => typeof x === "string"))
          else reject(Error(typeof data?.error === "string" ? data.error : "获取模型失败，请检查 API 地址与密钥"))
        } catch {
          reject(Error(code === 0 ? "获取模型失败，返回内容无法解析" : "获取模型失败，请检查 HTTP 代理或稍后重试" + (err ? "：" + err.replace(/\s+/g, " ").slice(0, 160) : "")))
        }
      })
    })
    child.stdin.end(JSON.stringify(input))
  })
}

