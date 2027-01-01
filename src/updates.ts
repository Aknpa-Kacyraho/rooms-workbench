import { createHash, randomUUID } from "node:crypto"
import { lstatSync, readdirSync, statSync, unlinkSync, rmdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { activatePack, newer, skillVersion, validatePack, validVersion, type SkillPack } from "./game-skills.ts"
import { apiProxyEnv, systemProxy } from "./proxy.ts"
import pkg from "../package.json" with { type: "json" }

const repo = "Aknpa-Kacyraho/rooms-workbench"
const releaseURL = "https://api.github.com/repos/" + repo + "/releases/latest"
const packURL = "https://raw.githubusercontent.com/" + repo + "/main/src/skills.json"
const maxSetup = 160 * 1024 * 1024
type Installer = { version: string; url: string; digest: string; size: number }

export function parseInstaller(release: any): Installer | undefined {
  const tag = release?.tag_name
  if (release?.draft || release?.prerelease || typeof tag !== "string" || !tag.startsWith("v") || !validVersion(tag.slice(1)))
    throw Error("版本信息无效")
  const version = tag.slice(1)
  if (!newer(version, pkg.version)) return
  const name = "Rooms-" + version + "-setup-x64.exe"
  const url = "https://github.com/" + repo + "/releases/download/" + tag + "/" + name
  const asset = release.assets?.find((a: any) => a?.name === name)
  if (!asset || asset.browser_download_url !== url || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maxSetup) throw Error("安装包信息无效")
  return { version, url, digest: asset.digest, size: asset.size }
}

const PROGRESS_PREFIX = "@rooms-progress "
type DownloadProgress = (received: number, total?: number) => void
type UpdateProgress = { stage: "downloading" | "verifying" | "launching" | "restarting"; received: number; total: number }

function proxiedDownload(
  url: string,
  limit: number,
  installer: boolean,
  onProgress?: DownloadProgress,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (signal?.aborted) return Promise.reject(Error("更新已取消"))
  const timeout = installer ? 150000 : 12000
  const env = { ...process.env }
  apiProxyEnv(env)
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--use-env-proxy", fileURLToPath(new URL("./update-fetch.ts", import.meta.url))],
      { windowsHide: true, env, stdio: ["pipe", "pipe", "pipe"] },
    )
    const chunks: Buffer[] = []
    let size = 0,
      err = "",
      stderr = "",
      done = false
    const readStderr = (chunk: string, flush = false) => {
      stderr += chunk
      const lines = stderr.split(/\r?\n/)
      stderr = flush ? "" : lines.pop() || ""
      for (const line of lines) {
        if (!line) continue
        if (line.startsWith(PROGRESS_PREFIX)) {
          const [received, total] = line.slice(PROGRESS_PREFIX.length).trim().split(/\s+/).map(Number)
          if (!done && Number.isFinite(received))
            onProgress?.(Math.max(0, received), Number.isFinite(total) && total > 0 ? total : undefined)
        } else err = (err + line + "\n").slice(-2000)
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => fail(Error("更新已取消"))
    const cleanup = () => signal?.removeEventListener("abort", onAbort)
    signal?.addEventListener("abort", onAbort, { once: true })
    const fail = (error: Error) => {
      if (done) return
      done = true
      cleanup()
      if (timer) clearTimeout(timer)
      try { child.kill() } catch {}
      reject(error)
    }
    const arm = () => {
      if (done) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => fail(Error("无法下载更新，请检查 GitHub 连接")), timeout + 10000)
    }
    child.on("error", () => fail(Error("无法下载更新，请检查 GitHub 连接")))
    child.stdout.on("data", (chunk: Buffer) => {
      if (done) return
      arm()
      size += chunk.length
      if (size > limit) return fail(Error("更新文件过大"))
      chunks.push(chunk)
    })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (done) return
      arm()
      readStderr(chunk)
    })
    child.stdin.on("error", () => {})
    child.on("close", (code) => {
      if (done) return
      done = true
      cleanup()
      if (timer) clearTimeout(timer)
      readStderr("", true)
      if (code === 0) {
        onProgress?.(size, installer ? limit : undefined)
        resolve(Buffer.concat(chunks))
      } else reject(Error(err.includes("更新文件过大") ? "更新文件过大" : "无法下载更新，请检查 GitHub 连接"))
    })
    arm()
    child.stdin.end(JSON.stringify({ url, limit, timeout, installer, userAgent: "Rooms/" + pkg.version }))
  })
}

async function directDownload(
  url: string,
  limit: number,
  installer: boolean,
  onProgress?: DownloadProgress,
  signal?: AbortSignal,
): Promise<Buffer> {
  const idle = installer ? 95000 : 12000
  for (let i = 0; i < 4; i++) {
    if (signal?.aborted) throw Error("更新已取消")
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), idle)
    }
    arm()
    try {
      const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
      const res = await fetch(url, { signal: requestSignal, redirect: "manual", headers: { "User-Agent": "Rooms/" + pkg.version } })
      if (installer && [301, 302, 303, 307, 308].includes(res.status)) {
        await res.body?.cancel()
        const dest = new URL(res.headers.get("location") || "", url)
        if (dest.protocol !== "https:" || dest.username || dest.password ||
            !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(dest.host)) break
        url = dest.href
        continue
      }
      const declared = Number(res.headers.get("content-length"))
      if (res.status !== 200 || !res.body || declared > limit) {
        await res.body?.cancel()
        break
      }
      const total = Number.isFinite(declared) && declared > 0 ? declared : installer ? limit : undefined
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of res.body) {
        if ((size += chunk.length) > limit) throw Error("更新文件过大")
        chunks.push(chunk)
        arm()
        onProgress?.(size, total)
      }
      onProgress?.(size, total)
      return Buffer.concat(chunks)
    } catch (error) {
      if (signal?.aborted) throw Error("更新已取消")
      if (controller.signal.aborted) {
        const timeout = Error("无法下载更新，请检查 GitHub 连接")
        timeout.name = "TimeoutError"
        throw timeout
      }
      throw error
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  throw Error("无法下载更新，请检查 GitHub 连接")
}

export async function download(
  url: string,
  limit: number,
  installer = false,
  onProgress?: DownloadProgress,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (systemProxy()) return proxiedDownload(url, limit, installer, onProgress, signal)
  return directDownload(url, limit, installer, onProgress, signal)
}

function persist(file: string, value: unknown) {
  const temp = file + "." + randomUUID()
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: "wx" })
    renameSync(temp, file)
  } finally { rmSync(temp, { force: true }) }
}

export function verifySetup(bytes: Buffer, asset: Installer) {
  if (bytes.length !== asset.size || "sha256:" + createHash("sha256").update(bytes).digest("hex") !== asset.digest)
    throw Error("安装包校验失败，已取消更新")
}

export class Updates {
  root: string
  desktop: boolean
  get: typeof download
  auto = true
  checked = 0
  appFailed = false
  skillsFailed = false
  installer?: Installer
  pack?: SkillPack
  applying = false
  progress: UpdateProgress | null = null
  checking?: Promise<void>
  private abortController?: AbortController
  private cache: string
  private prefs: string

  constructor(root: string, desktop: boolean, get = download) {
    this.root = root
    this.desktop = desktop
    if (desktop) {
      const temp = join(root, ".tmp")
      try {
        for (const name of readdirSync(temp)) {
          if (!/^rooms-update-[a-zA-Z0-9]{6}$/.test(name)) continue
          const dir = join(temp, name)
          const file = join(dir, "Setup.exe")
          try {
            if (!lstatSync(dir).isSymbolicLink() && Date.now() - statSync(file).mtimeMs > 86400000) {
              unlinkSync(file)
              rmdirSync(dir)
            }
          } catch { /* Locked or already cleaned. */ }
        }
      } catch { /* No previous downloads. */ }
    }
    this.get = get
    this.cache = join(root, "data", "skills-cache.json")
    this.prefs = join(root, "data", "update-settings.json")
    if (existsSync(this.prefs)) {
      try { this.auto = JSON.parse(readFileSync(this.prefs, "utf8")).auto === true } catch { this.auto = false }
    }
    if (existsSync(this.cache)) {
      try {
        const pack = validatePack(JSON.parse(readFileSync(this.cache, "utf8")))
        if (newer(pack.version, skillVersion)) activatePack(pack)
      } catch { this.skillsFailed = true }
    }
  }

  status() {
    return {
      auto: this.auto, checked: this.checked, desktop: this.desktop, applying: this.applying, progress: this.progress,
      app: { current: pkg.version, next: this.installer?.version, failed: this.appFailed },
      skills: { current: skillVersion, next: this.pack?.version, failed: this.skillsFailed },
    }
  }

  preference(auto: boolean) {
    if (typeof auto !== "boolean") throw Error("更新设置无效")
    persist(this.prefs, { auto })
    this.auto = auto
  }

  async check(manual = false) {
    if (this.applying || (!manual && (!this.auto || Date.now() - this.checked < 43200000))) return
    if (this.checking) return this.checking
    const json = async (url: string) => JSON.parse((await this.get(url, 512 * 1024)).toString("utf8"))
    this.checking = Promise.allSettled([
      json(releaseURL).then(parseInstaller),
      json(packURL).then(validatePack),
    ]).then(([app, skills]) => {
      this.checked = Date.now()
      this.appFailed = app.status === "rejected"
      this.skillsFailed = skills.status === "rejected"
      this.installer = app.status === "fulfilled" ? app.value : undefined
      this.pack = skills.status === "fulfilled" && newer(skills.value.version, skillVersion) ? skills.value : undefined
    }).finally(() => { this.checking = undefined })
    await this.checking
  }

  cancel() {
    this.abortController?.abort()
  }

  async apply(target: string, version: string, busy: () => boolean) {
    if (this.applying || this.checking) throw Error("正在检查或安装更新")
    this.progress = null
    if (target === "skills" && this.pack && version === this.pack.version) {
      persist(this.cache, this.pack)
      activatePack(this.pack)
      this.pack = undefined
      return false
    }
    const asset = this.installer
    if (target !== "app" || !asset || version !== asset.version || !this.desktop) throw Error("请重新检查更新")
    if (busy()) throw Error("请等待所有房间的任务结束后再更新")
    this.applying = true
    this.progress = { stage: "downloading", received: 0, total: asset.size }
    const controller = new AbortController()
    this.abortController = controller
    try {
      const bytes = await this.get(
        asset.url,
        asset.size,
        true,
        (received) => {
          const value = Number.isFinite(received) ? Math.max(0, Math.min(asset.size, Math.floor(received))) : 0
          if (this.applying) this.progress = { stage: "downloading", received: value, total: asset.size }
        },
        controller.signal,
      )
      this.abortController = undefined
      this.progress = { stage: "verifying", received: asset.size, total: asset.size }
      verifySetup(bytes, asset)
      if (busy()) throw Error("请等待所有房间的任务结束后再更新")
      this.progress = { stage: "launching", received: asset.size, total: asset.size }
      const temp = join(this.root, ".tmp")
      mkdirSync(temp, { recursive: true })
      const dir = mkdtempSync(join(temp, "rooms-update-"))
      try {
        const exe = join(dir, "Setup.exe")
        writeFileSync(exe, bytes, { flag: "wx" })
        const child = spawn(exe, ["--update", String(process.pid), String(process.ppid)], {
          cwd: dir, detached: true, windowsHide: true, stdio: "ignore",
        })
        await once(child, "spawn")
        child.unref()
        this.progress = { stage: "restarting", received: asset.size, total: asset.size }
        return true
      } catch {
        rmSync(dir, { recursive: true, force: true })
        throw Error("无法启动安装程序，请检查目录权限")
      }
    } catch (error) {
      this.applying = false
      this.progress = null
      this.abortController = undefined
      if (error instanceof Error && (error.name === "TimeoutError" || error instanceof TypeError))
        throw Error("无法下载更新，请检查 GitHub 连接")
      throw error
    }
  }
}
