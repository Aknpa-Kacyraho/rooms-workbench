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

export async function ownsWebviewConnection(profile: string, parentPid: number, clientPort: number, port: number) {
  if (!profile || !Number.isSafeInteger(parentPid) || parentPid <= 0) return false
  const system = join(process.env.SystemRoot!, "System32")
  const opts = { windowsHide: true, timeout: 6000, maxBuffer: 4194304 }
  let stdout = ""
  try {
    const result = await run(join(system, "netstat.exe"), ["-ano", "-p", "tcp"], opts)
    stdout = result.stdout || ""
  } catch {
    return false
  }
  const connection = stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(
      ([protocol, local, remote]) =>
        protocol === "TCP" && local === "127.0.0.1:" + clientPort && remote === "127.0.0.1:" + port,
    )
  const owner = Number(connection?.[4])
  if (!Number.isSafeInteger(owner) || owner <= 0) return false
  const script =
    "$out=@(); $id=" +
    owner +
    '; for($i=0;$i -lt 6 -and $id -gt 0;$i++){ $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if(!$p){break}; $cmd=[string]$p.CommandLine; $cmd=$cmd.Replace("|"," "); $out += "$($p.ProcessId)|$($p.Name)|$($p.ParentProcessId)|$cmd"; $id=[int]$p.ParentProcessId }; $out -join "`n"'
  let text = ""
  try {
    const result = await run(
      join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      opts,
    )
    text = result.stdout || ""
  } catch {
    return false
  }
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const parts = line.split("|")
      return {
        id: Number(parts[0]),
        name: (parts[1] || "").toLowerCase(),
        parent: Number(parts[2]),
        command: parts.slice(3).join("|").toLowerCase(),
      }
    })
    .filter((row) => Number.isFinite(row.id))
  if (!rows.length) return false
  const head = rows[0]
  if (head.name !== "msedgewebview2.exe") return false
  const wanted = profile.replace(/[\\/]+$/, "").toLowerCase()
  if (!wanted) return false
  const match = head.command.match(/--user-data-dir=(?:"([^"]+)"|(\S+))/)
  const actual = (match?.[1] || match?.[2] || "").replace(/[\\/]+$/, "").toLowerCase()
  if (actual !== wanted && actual !== wanted + "\\ebwebview" && actual !== wanted + "/ebwebview") return false
  if (!rows.some((row) => row.id === parentPid)) return false
  return true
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
