import { spawn, execFile } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

export async function ownsConnection(pid: number, clientPort: number, port: number) {
  const system = join(process.env.SystemRoot!, "System32")
  const opts = { windowsHide: true, timeout: 6000, maxBuffer: 4194304 }
  const { stdout } = await run(join(system, "netstat.exe"), ["-ano", "-p", "tcp"], opts)
  const connection = stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(
      ([protocol, local, remote]) =>
        protocol === "TCP" && local === "127.0.0.1:" + clientPort && remote === "127.0.0.1:" + port,
    )
  const owner = Number(connection?.[4])
  if (!Number.isSafeInteger(owner) || owner <= 0) return false
  if (owner === pid) return true
  const { stdout: parent } = await run(
    join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${owner} AND Name='msedge.exe'").ParentProcessId`,
    ],
    opts,
  )
  return Number(parent.trim()) === pid
}

export function launchDesktop(root: string, origin: string, stop: () => void) {
  const exe = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map((base) => join(base!, "Microsoft", "Edge", "Application", "msedge.exe"))
    .find((path) => existsSync(path))
  if (process.platform !== "win32" || !exe) throw new Error("未找到 Microsoft Edge。")
  const tmp = join(root, ".tmp")
  mkdirSync(tmp, { recursive: true })
  const profile = mkdtempSync(join(tmp, "desktop-"))
  const child = spawn(
    exe,
    [
      "--user-data-dir=" + profile,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-mode",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-extensions",
      "--inprivate",
      "--window-size=1440,940",
      "--app=" + origin,
    ],
    { stdio: "ignore" },
  )
  child.once("error", () => {
    console.error("Edge 启动失败，请改用网页启动器。")
    process.exitCode = 1
  })
  child.once("close", () => {
    stop()
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    } catch {
      console.warn("临时窗口目录仍被占用，已保留在 .tmp。")
    }
  })
  return child
}
