import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { lstat, open, realpath } from "node:fs/promises"
import { join } from "node:path"
import { diff, promisify } from "node:util"
import { gitProjectRoot } from "./project-root.ts"

const execute = promisify(execFile)
const fileLimit = 192 * 1024
const outputLimit = 96 * 1024
const decoder = new TextDecoder("utf-8", { fatal: true })
const sensitive =
  /(?:^|[/_.-])(?:secrets?|credentials?|passwords?|tokens?|api[-_]?keys?|auth|private[-_]?keys?|id_rsa|id_ed25519|node_modules|vendor|rooms-data)(?:[/_.-]|$)|\.(?:pem|pfx|key|p12|jks|sqlite3?|db|log|kdbx|ovpn)$/i
const credential =
  /-----BEGIN [^-]*PRIVATE KEY-----|(?:sk[-_]|github_pat_|gh[pousr]_|xox[baprs]-)[\w-]{12,}|AKIA[A-Z0-9]{16}|(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|access[-_]?key|private[-_]?key)["']?\s*[:=]\s*\S|bearer\s+[\w.-]+|:\/\/[^\s/]+:[^\s/]+@|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+/i

type Snapshot = { oid: string } | { text: string } | null
export type Baseline = {
  cwd: string
  started: number
  entries: Map<string, Snapshot>
  conflicts: Set<string>
}
const active = new Set<Baseline>()

function eligible(path: string) {
  return (
    path.length <= 350 &&
    !sensitive.test(path) &&
    !credential.test(path) &&
    !/[\\:\x00-\x1f\x7f*?"<>|\u202a-\u202e\u2066-\u2069]/.test(path) &&
    path
      .split("/")
      .every((p) => p && !p.startsWith(".") && !/[. ]$/.test(p) && !/^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(p))
  )
}

function plain(data: Buffer) {
  if (data.length > fileLimit) throw Error()
  const value = decoder.decode(data)
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || credential.test(value)) throw Error()
  return value.replaceAll("\r\n", "\n")
}

async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)))
  const { stdout } = await execute(
    "git",
    [
      "--no-optional-locks",
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd,
      encoding: "buffer",
      timeout: 4500,
      maxBuffer,
      windowsHide: true,
      env: { ...env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "" },
    },
  )
  return stdout
}

async function listing(cwd: string) {
  const data = await git(cwd, ["ls-files", "--stage", "--others", "--exclude-standard", "-v", "-z", "--", "."])
  return decoder
    .decode(data)
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const m = /^([A-Za-z?]) (?:(\d+) ([a-f0-9]{40,64}) (\d)\t)?([\s\S]+)$/.exec(line)
      if (!m || (m[1] !== "?" && !m[2])) throw Error()
      return {
        path: m[5],
        oid: m[3],
        valid: m[1] === "?" || (m[1] === "H" && /^100(644|755)$/.test(m[2]) && m[4] === "0"),
      }
    })
}

async function workingChanges(cwd: string) {
  const keys = decoder.decode(await git(cwd, ["config", "--name-only", "--list", "-z"]))
  const overrides = keys
    .split("\0")
    .filter((k) => /^filter\..*\.(clean|process|required)$/i.test(k))
    .flatMap((k) => {
      if (!/^filter\.[\w.-]+\.(clean|process|required)$/i.test(k)) throw Error()
      return ["-c", k + (k.endsWith(".required") ? "=false" : "=")]
    })
  return git(cwd, [
    ...overrides,
    "diff-files",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules=all",
    "--relative",
    "--name-only",
    "-z",
    "--",
    ".",
  ])
}

async function read(cwd: string, path: string) {
  let full = cwd
  for (const part of path.split("/")) {
    full = join(full, part)
    const stat = await lstat(full).catch((e) => {
      if (e.code === "ENOENT") return null
      throw e
    })
    if (!stat) return null
    if (stat.isSymbolicLink()) throw Error()
    if (stat.isDirectory()) continue
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > fileLimit || full !== join(cwd, path)) throw Error()
    const fd = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    try {
      const current = await fd.stat()
      if (
        current.ino !== stat.ino ||
        current.dev !== stat.dev ||
        current.size !== stat.size ||
        (await realpath(full)) !== full
      )
        throw Error()
      const data = Buffer.alloc(stat.size + 1)
      if ((await fd.read(data)).bytesRead !== stat.size) throw Error()
      return { text: plain(data.subarray(0, stat.size)), born: current.birthtimeMs }
    } finally {
      await fd.close()
    }
  }
  throw Error()
}

export async function captureBaseline(cwd: string): Promise<Baseline | null> {
  try {
    const started = Date.now()
    cwd = await realpath(cwd)
    const repo = gitProjectRoot(cwd)
    if (repo) cwd = await realpath(repo)
    const [paths, changes] = await Promise.all([listing(cwd), workingChanges(cwd)])
    const dirty = new Set(decoder.decode(changes).split("\0"))
    const entries = new Map<string, Snapshot>()
    let budget = 4 * 1024 * 1024,
      pending = 256
    for (const { path, oid, valid } of paths) {
      if (!eligible(path)) continue
      if (!valid || entries.has(path)) entries.set(path, null)
      else if (oid && !dirty.has(path)) entries.set(path, { oid })
      else {
        const before = budget > 0 && pending-- > 0 ? await read(cwd, path).catch(() => null) : null
        if (before) budget -= Buffer.byteLength(before.text)
        entries.set(path, before ? { text: before.text } : null)
      }
    }
    const base = { cwd, entries, started, conflicts: new Set<string>() }
    active.add(base)
    return base
  } catch {
    return null
  }
}

export function releaseBaseline(base: Baseline | null) {
  if (!base) return
  active.delete(base)
  base.entries.clear()
  base.conflicts.clear()
}

function delta(path: string, before: string | undefined, after: string | undefined) {
  if (before === after) return ""
  const lines = (s?: string) => s?.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a = lines(before),
    b = lines(after)
  let first = 0,
    lastA = a.length,
    lastB = b.length
  while (first < lastA && first < lastB && a[first] === b[first]) first++
  while (lastA > first && lastB > first && a[lastA - 1] === b[lastB - 1]) {
    lastA--
    lastB--
  }
  if (lastA + lastB - 2 * first > 2400) throw Error()
  let old = first + 1,
    next = first + 1,
    header = true
  let output =
    "--- " +
    (before === undefined ? "/dev/null" : "a/" + path) +
    "\n+++ " +
    (after === undefined ? "/dev/null" : "b/" + path) +
    "\n"
  for (const [op, line] of diff(a.slice(first, lastA), b.slice(first, lastB))) {
    if (op) {
      if (header) output += "@@ -" + old + " +" + next + " @@\n"
      output += (op === 1 ? "-" : "+") + line + (line.endsWith("\n") ? "" : "\n\\ 文件末尾没有换行\n")
    }
    header = !op
    if (op !== -1) old++
    if (op !== 1) next++
  }
  return output
}

function key(cwd: string, file: string) {
  const path = join(cwd, file)
  return process.platform === "win32" ? path.toLowerCase() : path
}

export async function collectDiff(
  base: Baseline | null,
  files: string[],
): Promise<{ text: string; summary: string; files: string[]; missing?: string[] }> {
  const empty = (summary: string) => ({ text: "", summary, files: [] })
  if (!base || !active.has(base)) return empty("无可用 Git 基线，未生成差异")
  try {
    if (!files.length) return empty("未申报文件")
    const requested = [
      ...new Set(files.slice(0, 32).map((f) => (typeof f === "string" ? f.replaceAll("\\", "/") : ""))),
    ]
    const safe = requested.filter(eligible)
    let skipped = requested.length - safe.length + Math.max(0, files.length - 32)
    let parallel = false
    for (const other of active) {
      if (other === base) continue
      for (const path of safe) {
        const absolute = key(base.cwd, path)
        if (absolute.startsWith(key(other.cwd, "") + (process.platform === "win32" ? "\\" : "/"))) {
          other.conflicts.add(absolute)
          parallel = true
        }
      }
    }
    const visible = new Map((await listing(base.cwd)).map((row) => [row.path, row.valid]))
    const missing: string[] = []
    const candidates = new Map<string, string>()
    let size = 0
    for (const path of safe) {
      const entry = base.entries.get(path)
      try {
        if (entry === null || visible.get(path) === false || size >= outputLimit) throw Error()
        const after = await read(base.cwd, path)
        if (!after && !entry && !visible.has(path)) missing.push(path)
        if (after && (!visible.get(path) || (!entry && after.born < base.started))) throw Error()
        const before =
          entry &&
          ("text" in entry ? entry.text : plain(await git(base.cwd, ["cat-file", "blob", entry.oid], fileLimit)))
        const text = delta(path, before, after?.text)
        if (!text) continue
        size += Buffer.byteLength(text)
        if (size > outputLimit) throw Error()
        candidates.set(path, text)
      } catch {
        skipped++
      }
    }
    const conflict = safe.filter((path) => base.conflicts.has(key(base.cwd, path)))
    for (const file of conflict) candidates.delete(file)
    const summary = [
      candidates.size ? "已生成 " + candidates.size + " 个文件的差异" : "无可展示的差异",
      skipped ? "跳过 " + skipped + " 项（受保护、不可读或超出限制）" : "",
      conflict.length ? "并行成员重复申报，已排除 " + conflict.length + " 项" : "",
      parallel ? "其他成员并行操作中，请核对修改归属" : "",
    ]
      .filter(Boolean)
      .join("。")
    return {
      ...(missing.length ? { missing } : {}),
      files: [...candidates.keys()],
      text: [...candidates.values()].join("\n"),
      summary,
    }
  } catch {
    return empty("无法安全读取仓库，未生成差异")
  } finally {
    releaseBaseline(base)
  }
}
