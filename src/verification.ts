import { spawn, spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { stripVTControlCharacters } from "node:util"

const win = process.platform === "win32"
const credential =
  /(?:sk[-_]|github_pat_|gh[pousr]_|xox[baprs]-)[\w-]{12,}|AKIA[A-Z0-9]{16}|(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|access[-_]?key|private[-_]?key)["']?\s*[:=]\s*\S|bearer\s+[\w.-]+|:\/\/[^\s/]+:[^\s/]+@|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+/i

function parse(command: string) {
  if (
    typeof command !== "string" ||
    !command.trim() ||
    command.length > 1024 ||
    /[\x00-\x1f&|;<>\x60$]/.test(command) ||
    credential.test(command)
  )
    throw Error("请输入一条不含凭证、管道、重定向或换行的验证命令")
  const tokens = command.trim().match(/"[^"]*"|[^"\s]+/g)
  if (!tokens || tokens.join(" ") !== command.trim().replace(/ +(?=(?:[^"]*"[^"]*")*[^"]*$)/g, " "))
    throw Error("参数含空格请用英文双引号完整包裹")
  const [file, ...args] = tokens.map((x) => (x.startsWith('"') ? x.slice(1, -1) : x))
  if (
    !/^(?:node|npm|python3?|pytest|go|cargo|dotnet|tsc|bun|deno|rustc|cmake|ctest|make|ruff|uv|java|javac|gradle|mvn)$/.test(
      file,
    )
  )
    throw Error("不支持该验证程序。可用 node、npm test、npm run、python、pytest、go、cargo、dotnet 等")
  if (
    file === "npm" &&
    !(
      (args.length === 1 && args[0] === "test") ||
      (args.length === 2 && args[0] === "run" && /^[a-zA-Z0-9][\w:.-]*$/.test(args[1]))
    )
  )
    throw Error("npm 仅支持 npm test 或 npm run 脚本名")
  return { file, args }
}

export function validateCommand(command: string) {
  parse(command)
}

function resolveTool(file: string, args: string[]) {
  if (file === "node") return [process.execPath, ...args]
  const paths = (process.env.PATH || "").split(delimiter).filter(isAbsolute)
  if (win && file === "npm") {
    for (const root of [dirname(process.execPath), ...paths]) {
      const cli = join(root, "node_modules", "npm", "bin", "npm-cli.js")
      if (statSync(cli, { throwIfNoEntry: false })?.isFile()) return [process.execPath, cli, ...args]
    }
  }
  for (const root of paths) {
    const exe = join(root, file + (win ? ".exe" : ""))
    if (statSync(exe, { throwIfNoEntry: false })?.isFile()) return [exe, ...args]
  }
  return []
}

function clean(log: string) {
  const out = stripVTControlCharacters(log)
    .replace(/\r\n?/g, "\n")
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g, "[已隐藏私钥]")
  return out
    .split("\n")
    .map((line) => (credential.test(line) ? "[已隐藏疑似凭证]" : line))
    .join("\n")
}

export interface Verification {
  command: string
  startedAt: number
  ok: boolean
  code: number | null
  log: string
  durationMs: number
  reason: string
}

export async function verifyProject(
  cwd: string,
  command: string,
  signal: AbortSignal,
  timeoutMs = 300000,
): Promise<Verification> {
  const { file, args } = parse(command)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1800000)
    throw Error("验证时间上限必须在 1 毫秒到 30 分钟之间")
  const start = performance.now()
  const startedAt = Date.now()
  let log = "",
    truncated = false
  const result = (code: number | null, reason: string): Verification => ({
    command,
    startedAt,
    ok: code === 0 && !reason,
    code,
    log: clean(log) + (truncated ? "\n[日志仅保留前 64 Ki 字符]" : ""),
    durationMs: Math.round(performance.now() - start),
    reason,
  })
  if (signal.aborted) return result(null, "已停止验证")
  const [exe, ...argv] = resolveTool(file, args)
  if (!exe) return result(null, "未找到验证程序 " + file + "，请检查安装和 PATH")
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env))
    if (
      /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOMEDRIVE|HOMEPATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL|JAVA_HOME|GOROOT|GOPATH|RUSTUP_HOME|CARGO_HOME|VIRTUAL_ENV|DOTNET_ROOT|PROGRAMFILES(?:\(x86\))?)$/i.test(
        name,
      )
    )
      env[name] = value
  Object.assign(env, {
    CI: "true",
    NO_COLOR: "1",
    npm_config_logs_max: "0",
    npm_config_update_notifier: "false",
    PYTHONDONTWRITEBYTECODE: "1",
  })
  const temp = process.env.TEMP || process.env.TMP || process.env.TMPDIR
  if (temp && isAbsolute(temp)) env.npm_config_cache = join(temp, "npm")
  const child = spawn(exe, argv, { cwd, windowsHide: true, detached: !win, env, stdio: ["ignore", "pipe", "pipe"] })
  let reason = ""
  const append = (s: string) => {
    if (log.length + s.length > 65536) truncated = true
    log += s.slice(0, 65536 - log.length)
  }
  child.stdout.setEncoding("utf8").on("data", append)
  child.stderr.setEncoding("utf8").on("data", append)
  const stop = (why: string) => {
    if (reason) return
    reason = why
    if (child.pid && child.exitCode === null && child.signalCode === null) {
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
    child.stdout.destroy()
    child.stderr.destroy()
  }
  const cancel = () => stop("已停止验证")
  signal.addEventListener("abort", cancel, { once: true })
  const timer = setTimeout(() => stop("验证超时，已请求停止"), timeoutMs)
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => {
        reason ||= "无法启动验证，请检查程序、目录与执行权限"
        resolve(null)
      })
      child.once("close", resolve)
    })
    return result(code, reason || (code === 0 ? "" : code === null ? "验证异常终止" : "验证退出码 " + code))
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", cancel)
  }
}
