import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { Updates } from "./updates.ts"
import { Workbench } from "./workbench.ts"
import { RoomError } from "./service.ts"

import { launchDesktop, ownsConnection, ownsWebviewConnection } from "./desktop.ts"

const desktop = process.argv.includes("--desktop")
const webview = process.argv.includes("--webview")
const hosted = desktop || webview
let windowProcess: ReturnType<typeof launchDesktop> | undefined
const root = fileURLToPath(new URL("../", import.meta.url))
const port = 43721,
  host = "127.0.0.1:" + port,
  origin = "http://" + host
const bootstrapKey = (process.env.ROOMS_WEBVIEW_BOOTSTRAP || "").trim()
const key =
  webview && /^[a-f0-9]{48,128}$/i.test(bootstrapKey) ? bootstrapKey.toLowerCase() : randomBytes(32).toString("hex")
const assets = new Map([
  ["/", "index.html"],
  ["/controls.js","controls.js"],
  ["/i18n.js", "i18n.js"],
  ["/i18n-studio.js", "i18n-studio.js"],
  ["/i18n-controls.js", "i18n-controls.js"],
  ["/i18n-errors.js", "i18n-errors.js"],
  ["/i18n-main.js", "i18n-main.js"],
  ["/markdown.js", "markdown.js"],
  ["/app.js", "app.js"],
  ["/org.js", "org.js"],
  ["/org.css", "org.css"],
  ["/studio.js", "studio.js"],
  ["/studio.css", "studio.css"],
  ["/team.js", "team.js"],
  ["/team.css", "team.css"],
  ["/style.css", "style.css"],
  ["/mark.svg", "mark.svg"],
  ["/workspace.svg", "workspace.svg"],
])
const types: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
}
let app: Workbench
let updates: Updates
let stopForUpdate: () => Promise<void>
let pendingWrites = 0
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
  )
  const end = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
    res.end(JSON.stringify(body))
  }
  if (!app || req.headers.host !== host) return end(403, { error: "无效的本地地址" })
  try {
    if (updates?.applying && req.method === "POST" && req.url !== "/api") return end(409, { error: "正在检查或安装更新" })
    if (req.method === "POST" && req.url !== "/api") {
      pendingWrites++
      res.once("close", () => pendingWrites--)
    }
    const file = assets.get(req.url || "")
    if (req.method === "GET" && file) {
      if (hosted && file === "index.html") {
        if (desktop) {
          const pid = windowProcess?.pid
          if (!pid || !req.socket.remotePort || !(await ownsConnection(pid, req.socket.remotePort, port))) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
            return res.end("无法验证桌面窗口，请关闭后重试或改用网页启动器。")
          }
        } else {
          const profile = process.env.ROOMS_WEBVIEW_PROFILE || ""
          const parentPid = Number(process.env.ROOMS_WEBVIEW_PARENT_PID || 0)
          if (
            !profile ||
            !req.socket.remotePort ||
            !(await ownsWebviewConnection(profile, parentPid, req.socket.remotePort, port).catch(() => false))
          ) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
            return res.end("无法验证独立窗口，请关闭后重新打开 Rooms。")
          }
        }
        res.setHeader("Set-Cookie", "roomsDesktop=" + key + "; Path=/api; HttpOnly; SameSite=Strict")
      }
      const bytes = readFileSync(join(root, "web", file))
      res.writeHead(200, { "Content-Type": types[file.split(".")[1]] + "; charset=utf-8" })
      if (file === "index.html") {
        const row = app.store.get<{ language: string }>("SELECT language FROM ui_preferences WHERE id=1")
        const language = row?.language === "en" || row?.language === "zh-CN" ? row.language : "system"
        const culture = hosted && process.env.ROOMS_UI_CULTURE
        const system = culture ? (culture === "zh" ? "zh" : "en") : ""
        return res.end(bytes.toString().replace('data-language="system"', `data-language="${language}" data-system="${system}"`))
      }
      return res.end(bytes)
    }
    if (req.method === "POST" && (req.url === "/api/upload" || req.url === "/upload")) {
      const authed = hosted
        ? req.headers.cookie?.split(/;\s*/).includes("roomsDesktop=" + key)
        : req.headers["x-rooms"] === key
      if (!authed || req.headers.origin !== origin || req.headers["content-type"] !== "application/octet-stream")
        return end(403, { error: "请使用启动器打开工作台" })
      const roomId = String(req.headers["x-room"] || "")
      const writable = () => app.store.get("SELECT 1 FROM rooms WHERE id=? AND archived_at IS NULL", roomId)
      if (!/^room_[a-z0-9]+$/i.test(roomId) || !writable())
        return end(404, { error: "房间不存在" })
      let name = "file"
      try {
        name = basename(decodeURIComponent(String(req.headers["x-name"] || "file")))
      } catch {}
      const safe = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(-100) || "file"
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 20 * 1024 * 1024) return end(413, { error: "单个文件不能超过 20 MiB" })
        chunks.push(chunk)
      }
      if (!writable()) return end(409, { error: "房间已归档或删除，附件未保存" })
      const dir = join(app.data, "uploads", roomId)
      mkdirSync(dir, { recursive: true })
      const path = join(dir, Date.now() + "-" + randomBytes(3).toString("hex") + "-" + safe)
      writeFileSync(path, Buffer.concat(chunks), { flag: "wx" })
      return end(200, { name, path, size })
    }
    if (
      req.url !== "/api" ||
      req.method !== "POST" ||
      req.headers.origin !== origin ||
      (hosted ? !req.headers.cookie?.split(/;\s*/).includes("roomsDesktop=" + key) : req.headers["x-rooms"] !== key) ||
      req.headers["content-type"] !== "application/json"
    )
      return end(403, { error: "请使用启动器打开工作台" })
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      if ((size += chunk.length) > 512000) return end(413, { error: "请求过大" })
      chunks.push(chunk)
    }
    const p = JSON.parse(Buffer.concat(chunks).toString())
    if (p.op === "updateStatus") return end(200, updates.status())
    if (p.op === "updateCheck") {
      await updates.check(p.manual === true)
      return end(200, updates.status())
    }
    if (p.op === "updatePreference") {
      updates.preference(p.auto)
      return end(200, updates.status())
    }
    if (p.op === "updateApply") {
      const restart = await updates.apply(p.target, p.version, () => pendingWrites > 0 || app.updateBusy())
      if (restart) {
        if (res.destroyed) void stopForUpdate()
        else res.once("close", () => { void stopForUpdate() })
        return end(200, { restart: true })
      }
      return end(200, updates.status())
    }
    if (p.op !== "state" && updates.applying) return end(409, { error: "正在检查或安装更新" })
    if (p.op === "setLanguage") {
      if (!["system", "zh-CN", "en"].includes(p.language)) return end(400, { error: "不支持的界面语言" })
      app.store.run("INSERT OR REPLACE INTO ui_preferences(id,language) VALUES(1,?)", p.language)
      return end(200, { language: p.language })
    }
    if (p.op === "state") return end(200, await app.action(p))
    pendingWrites++
    try { end(200, await app.action(p)) } finally { pendingWrites-- }
  } catch (e) {
    const error =
      e instanceof RoomError
        ? e.message
        : e instanceof Error && !("code" in e)
          ? e.message
          : "操作失败，请检查目录与房间状态"
    end(400, { error })
  }
})
server.on("error", () => {
  console.error("本地端口 43721 已占用，请检查是否已打开 Rooms。")
  process.exitCode = 1
})
server.listen(port, "127.0.0.1", async () => {
  updates = new Updates(root, hosted && process.platform === "win32" && process.env.ROOMS_LAUNCHER_PID === String(process.ppid))
  app = await Workbench.open(join(root, "data"), join(root, "projects", "起始空间"))
  app.store.exec("CREATE TABLE IF NOT EXISTS ui_preferences(id INTEGER PRIMARY KEY, language TEXT NOT NULL)")
  const timer = setInterval(() => app.service.escalateStalledTasks(), 30000)
  let closing = false
  const stop = async () => {
    if (closing) return
    closing = true
    process.stdin.pause()
    clearInterval(timer)
    server.close()
    server.closeAllConnections()
    if (windowProcess?.exitCode === null && !windowProcess.killed) windowProcess.kill()
    await app.close()
  }
  stopForUpdate = async () => {
    process.exitCode = 42
    await stop()
    process.exit(42)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  if (webview) {
    console.log(origin + "/#" + key)
    console.error("Rooms 独立窗口模式已启动。关闭窗口会隐藏到系统托盘并继续运行，右键托盘图标可退出。")
    const stopOnClose = () => {
      void stop()
    }
    process.stdin.resume()
    process.stdin.on("end", stopOnClose)
    process.stdin.on("close", stopOnClose)
    process.stdin.on("error", () => {})
    return
  }
  if (desktop) {
    try {
      windowProcess = launchDesktop(root, origin, stop)
      console.log("Rooms 桌面版已启动。关闭应用窗口会停止工作台和运行中的任务。")
    } catch {
      console.error("无法启动桌面版，请检查 Microsoft Edge 或改用网页启动器。")
      process.exitCode = 1
      await stop()
    }
    return
  }
  const url = origin + "/#" + key
  console.log("Rooms 已启动。请保留窗口，按回车重新打开界面，按 Ctrl+C 停止工作台。")
  if (process.argv.includes("--no-open")) console.log(url)
  else {
    const [exe, ...args] =
      process.platform === "win32"
        ? [join(process.env.SystemRoot!, "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url]
        : [process.platform === "darwin" ? "open" : "xdg-open", url]
    const open = () =>
      spawn(exe, args, { stdio: "ignore", windowsHide: true }).on("error", () =>
        console.error("打开浏览器失败，请检查默认浏览器设置。"),
      )
    open()
    if (process.stdin.isTTY) process.stdin.on("data", open)
  }
})
