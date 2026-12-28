import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { Workbench } from "./workbench.ts"
import { RoomError } from "./service.ts"

const root = fileURLToPath(new URL("../", import.meta.url))
const port = 43721,
  host = "127.0.0.1:" + port,
  origin = "http://" + host
const key = randomBytes(32).toString("hex")
const assets = new Map([
  ["/", "index.html"],
  ["/app.js", "app.js"],
  ["/org.js", "org.js"],
  ["/org.css", "org.css"],
  ["/studio.js", "studio.js"],
  ["/studio.css", "studio.css"],
  ["/team.js", "team.js"],
  ["/team.css", "team.css"],
  ["/style.css", "style.css"],
  ["/mark.svg", "mark.svg"],
])
const types: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
}
let app: Workbench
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
    const file = assets.get(req.url || "")
    if (req.method === "GET" && file) {
      const bytes = readFileSync(join(root, "web", file))
      res.writeHead(200, { "Content-Type": types[file.split(".")[1]] + "; charset=utf-8" })
      return res.end(bytes)
    }
    if (
      req.url !== "/api" ||
      req.method !== "POST" ||
      req.headers.origin !== origin ||
      req.headers["x-rooms"] !== key ||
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
    end(200, await app.action(p))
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
  app = await Workbench.open(join(root, "data"), join(root, "projects", "起始空间"))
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
  const timer = setInterval(() => app.service.escalateStalledTasks(), 30000)
  let closing = false
  const stop = async () => {
    if (closing) return
    closing = true
    process.stdin.pause()
    clearInterval(timer)
    server.close()
    server.closeAllConnections()
    await app.close()
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
})
