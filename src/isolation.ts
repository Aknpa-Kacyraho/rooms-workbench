import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { readdir, mkdir, mkdtemp, realpath, readFile, writeFile, rename, unlink, lstat, rmdir, rm } from "node:fs/promises"
import { basename, join, relative, resolve, isAbsolute } from "node:path"
import { promisify } from "node:util"
import { gitProjectRoot } from "./project-root.ts"

export type Isolation = {
  project: string
  base: string
  branch: string
  common: string
  root: string
  dirs: Record<string, string>
  integration: string
}
export type Preview = { files: string[]; conflicts: string[]; digest: string }
type Snapshot = { trees: string[]; merged: string; digest: string }
const execute = promisify(execFile)
const locks = new Set<string>()
const treeId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const digestOf = (state: Isolation, trees: string[], merged: string) =>
  createHash("sha256")
    .update(JSON.stringify([state.base, state.branch, trees, merged]))
    .digest("hex")
const file = (state: Isolation, name: string) => join(state.root, name)
const list = (s: string) => s.split("\0").filter(Boolean)
const workers = (state: Isolation) => Object.values(state.dirs).sort()
const branchName = (root: string, dir: string) => "rooms/" + basename(root) + "/" + basename(dir)

async function lock<T>(state: Isolation, action: () => Promise<T>): Promise<T> {
  if (locks.has(state.project)) throw Error("项目正在进行 Git 操作，请稍后重试")
  locks.add(state.project)
  try {
    return await action()
  } finally {
    locks.delete(state.project)
  }
}

async function git(cwd: string, args: string[], index?: string, merge = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)))
  Object.assign(env, { GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" })
  if (index) env.GIT_INDEX_FILE = index
  try {
    const { stdout } = await execute(
      "git",
      [
        "--no-optional-locks",
        "--no-replace-objects",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "submodule.recurse=false",
        "-c",
        "rerere.enabled=false",
        "-c",
        "core.quotePath=false",
        ...args,
      ],
      { cwd, env, encoding: "buffer", windowsHide: true, timeout: 90000, maxBuffer: 32 * 1024 * 1024 },
    )
    return stdout
  } catch (e) {
    const err = e as { code?: number; stdout?: Buffer }
    if (merge && err.code === 1 && err.stdout?.length) return err.stdout
    throw Error("Git 隔离操作失败（" + args[0] + "），请检查 Git 版本、目录权限、磁盘空间和工作树状态")
  }
}
const read = async (cwd: string, ...args: string[]) => (await git(cwd, args)).toString("utf8").trimEnd()
async function identity(cwd: string) {
  const [prefix, common, base, selected] = (
    await read(
      cwd,
      "rev-parse",
      "--show-prefix",
      "--path-format=absolute",
      "--git-common-dir",
      "HEAD",
      "--abbrev-ref",
      "HEAD",
    )
  ).split("\n")
  if (prefix !== "" || !common || !selected) throw Error("请选择 Git 项目根目录")
  const branch = selected === "HEAD" ? "" : selected
  if (!treeId.test(base)) throw Error("需要已有提交的 Git 项目")
  return { base, branch, common }
}

async function verify(state: Isolation, cwd: string) {
  if ((await lstat(cwd)).isSymbolicLink() || (await realpath(cwd)) !== cwd) throw Error("工作树路径已改变")
  const { base, branch, common } = await identity(cwd)
  if (
    base !== state.base ||
    branch !== (cwd === state.project ? state.branch : cwd === state.integration ? "" : branchName(state.root, cwd))
  )
    throw Error("分支或基线已改变，已停止自动操作，请手动核对")
  if (common !== state.common) throw Error("工作树已不属于原项目")
}
async function clean(cwd: string) {
  if ((await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])).length)
    throw Error("原项目有待处理的变更，请先自行保存到 Git 或改用干净仓库")
}
async function unstaged(cwd: string) {
  if ((await git(cwd, ["diff", "--cached", "--name-only", "--no-ext-diff", "-z", "HEAD"])).length)
    throw Error("检测到暂存改动，请先自行核对，工作台不会覆盖索引")
}
async function snapshot(state: Isolation, cwd: string) {
  await verify(state, cwd)
  await unstaged(cwd)
  const index = file(state, "index-" + randomUUID())
  try {
    await git(cwd, ["read-tree", state.base], index)
    await git(cwd, ["add", "-A", "--", "."], index)
    const tree = (await git(cwd, ["write-tree"], index)).toString().trim()
    if (!treeId.test(tree)) throw Error("无法建立工作树快照")
    return tree
  } finally {
    await unlink(index).catch(() => {})
  }
}
async function snapshots(state: Isolation, dirs: string[]) {
  const trees: string[] = []
  for (let i = 0; i < dirs.length; i += 4) {
    const results = await Promise.allSettled(dirs.slice(i, i + 4).map((dir) => snapshot(state, dir)))
    for (const result of results) {
      if (result.status === "rejected") throw result.reason
      trees.push(result.value)
    }
  }
  return trees
}
async function record(state: Isolation, name: string, value: unknown) {
  const tmp = file(state, randomUUID())
  await writeFile(tmp, JSON.stringify(value))
  await rename(tmp, file(state, name))
}
async function load(state: Isolation, name: string): Promise<Snapshot | undefined> {
  try {
    const snap = JSON.parse(await readFile(file(state, name), "utf8"))
    if (
      !treeId.test(snap.merged) ||
      !Array.isArray(snap.trees) ||
      snap.trees.some((x: string) => !treeId.test(x)) ||
      snap.digest !== digestOf(state, snap.trees, snap.merged)
    )
      throw Error()
    return snap
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return
    throw Error("工作树快照不可用，已停止自动操作")
  }
}
async function patch(state: Isolation, from: string, to: string, target: string, path: string) {
  if (from === to) return
  const bytes = await git(state.project, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--binary",
    "--full-index",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    from,
    to,
    "--",
  ])
  if (!bytes.length) return
  await writeFile(path, bytes)
  const args = ["--whitespace=nowarn", "--", path]
  await git(target, ["apply", "--check", ...args])
  await git(target, ["apply", ...args])
}

export async function createIsolation(
  project: string,
  baseDir: string,
  members: string[],
  key = "",
): Promise<Isolation> {
  const repository = gitProjectRoot(project)
  const cwd = await realpath(repository || project)
  let identityRow
  try {
    identityRow = await identity(cwd)
  } catch {
    throw Error("隔离需要 Git 和已有提交的仓库根目录")
  }
  await clean(cwd)
  if (
    new Set(members).size !== members.length ||
    members.some((x) => !/^[A-Za-z0-9_-]{1,80}$/.test(x) || x === "__proto__")
  )
    throw Error("会话标识无效")
  const outside = (path: string) => {
    const diff = relative(cwd, path)
    return isAbsolute(diff) || diff === ".." || /^\.\.[\\/]/.test(diff)
  }
  if (!outside(resolve(baseDir))) throw Error("隔离目录不能位于目标项目内")
  await mkdir(baseDir, { recursive: true })
  const parent = await realpath(baseDir)
  if (!outside(parent)) throw Error("隔离目录不能位于目标项目内")
  const fixed = key && /^[A-Za-z0-9_-]{1,80}$/.test(key) ? join(parent, "room-" + key) : ""
  let root = ""
  if (fixed) {
    const info = await lstat(fixed).catch(() => undefined)
    if (!info) root = fixed
    else if (info.isDirectory()) {
      const entries = await readdir(fixed, { withFileTypes: true })
      if (entries.every((entry) => !entry.isDirectory())) root = fixed
    }
    if (root) {
      await rm(root, { recursive: true, force: true })
      await mkdir(root, { recursive: true })
    }
  }
  if (!root) root = await mkdtemp(join(parent, "run-"))
  const dirs = Object.fromEntries(members.map((id) => [id, join(root, id)]))
  const state = { project: cwd, ...identityRow, root, dirs, integration: join(root, "integration") }
  try {
    for (const dir of workers(state)) await git(cwd, ["worktree", "add", "-b", branchName(root, dir), dir, state.base])
    await git(cwd, ["worktree", "add", "--detach", state.integration, state.base])
    return state
  } catch (e) {
    await cleanupIsolation(state).catch(() => {})
    throw e
  }
}

type Delivery = { member: string; idx: number }
type Layer = { base: string; tree: string; idx: number }
function slot(state: Isolation, member: string) {
  const dir = state.dirs[member]
  if (!dir) throw Error("会话的工作树不可用")
  return basename(dir)
}
async function layer(state: Isolation, key: string): Promise<Layer | undefined> {
  try {
    const x = JSON.parse(await readFile(file(state, key + ".json"), "utf8"))
    if (!treeId.test(x.base) || !treeId.test(x.tree) || !Number.isInteger(x.idx)) throw Error()
    return x
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return
    throw Error("交付快照损坏，已暂停同步")
  }
}
async function combine(state: Isolation, base: string, left: string, right: string) {
  if (left === base || left === right) return { next: right, bad: [] }
  if (right === base) return { next: left, bad: [] }
  const data = await git(
    state.project,
    ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", "--merge-base=" + base, left, right],
    undefined,
    true,
  )
  const [next, ...bad] = list(data.toString())
  if (!treeId.test(next)) throw Error("无法合并交付，请检查 Git 版本")
  return { next, bad }
}
export async function captureIsolation(state: Isolation, member: string, idx: number) {
  const name = slot(state, member)
  const sync = await layer(state, name + "-inputs")
  const base = sync?.tree ?? (await read(state.project, "rev-parse", state.base + "^{tree}"))
  const tree = await snapshot(state, state.dirs[member])
  const x = { base, tree, idx }
  await record(state, name + "-step-" + idx + ".json", x)
  await record(state, name + "-latest.json", x)
}
export async function syncIsolation(state: Isolation, member: string, upstream: Delivery[]) {
  const name = slot(state, member)
  const dir = state.dirs[member]
  const base = await read(state.project, "rev-parse", state.base + "^{tree}")
  let merged = base
  let own: Layer | undefined
  for (const dep of [...upstream].sort((a, b) => a.idx - b.idx)) {
    const x = await layer(state, slot(state, dep.member) + "-step-" + dep.idx)
    if (dep.member === member) own = x
    if (!x) throw Error("缺少依赖交付快照，请检查上游步骤")
    const { next, bad } = await combine(state, x.base, merged, x.tree)
    if (bad.length) throw Error("上游代码冲突 · " + bad.slice(0, 6).join("、"))
    merged = next
  }
  const inputs = await layer(state, name + "-inputs")
  const previous = own && (!inputs || own.idx >= inputs.idx) ? own.tree : (inputs?.tree ?? base)
  if (previous === merged && inputs?.tree === merged) return
  const current = await snapshot(state, dir)
  const { next, bad } = await combine(state, previous, current, merged)
  if (bad.length) throw Error("依赖同步冲突，保留当前文件 · " + bad.slice(0, 6).join("、"))
  await patch(state, current, next, dir, file(state, name + "-sync.patch"))
  if ((await snapshot(state, dir)) !== next) throw Error("依赖同步结果不一致，请核对工作树")
  await record(state, name + "-inputs.json", { base, tree: merged, idx: Math.max(...upstream.map((x) => x.idx)) + 1 })
}

export async function previewIsolation(state: Isolation): Promise<Preview> {
  return lock(state, async () => {
    await verify(state, state.project)
    await clean(state.project)
    if (await load(state, "applied.json")) throw Error("已应用本轮改动")
    const old = await load(state, "preview.json")
    const baseTree = await read(state.project, "rev-parse", state.base + "^{tree}")
    const [current, ...trees] = await snapshots(state, [state.integration, ...workers(state)])
    if (current !== (old?.merged ?? baseTree)) throw Error("集成目录发生外部改动，请恢复后再预览")

    const files = new Set<string>(),
      conflicts = new Set<string>()
    let merged = baseTree
    const layers = await Promise.all(
      workers(state).map(async (dir, i) => {
        const x = await layer(state, basename(dir) + "-latest")
        return { idx: x?.idx ?? -1, base: x?.base ?? baseTree, tree: trees[i] }
      }),
    )
    const entries = await readdir(state.root)
    for (const [i, dir] of workers(state).entries()) {
      const prefix = basename(dir) + "-step-"
      for (const fileName of entries) {
        if (!fileName.startsWith(prefix) || !fileName.endsWith(".json")) continue
        const prev = await layer(state, fileName.slice(0, -5))
        if (prev && prev.idx < layers[i].idx) layers.push(prev)
      }
    }
    for (const x of layers.sort((a, b) => a.idx - b.idx)) {
      const { next, bad } = await combine(state, x.base, merged, x.tree)
      if (bad.length) for (const f of bad) conflicts.add(f)
      else merged = next
    }
    for (const f of list(
      (await git(state.project, ["diff", "--no-renames", "--name-only", "-z", baseTree, merged])).toString(),
    ))
      files.add(f)
    if (conflicts.size) return { files: [...files], conflicts: [...conflicts], digest: "" }
    const digest = digestOf(state, trees, merged)
    await patch(state, current, merged, state.integration, file(state, "preview.patch"))
    await record(state, "preview.json", { trees, merged, digest })
    if ((await snapshot(state, state.integration)) !== merged) throw Error("集成结果不一致，请核对 Git 属性和工作目录")
    return { files: [...files], conflicts: [], digest }
  })
}
async function checked(state: Isolation, digest: string) {
  const snap = await load(state, "preview.json")
  if (!snap || snap.digest !== digest) throw Error("预览已过期，请重新生成")
  await verify(state, state.project)
  await clean(state.project)
  const [integration, ...trees] = await snapshots(state, [state.integration, ...workers(state)])
  for (let i = 0; i < trees.length; i++) if (trees[i] !== snap.trees[i]) throw Error("执行目录有变更，请重新预览并验证")
  if (integration !== snap.merged) throw Error("集成目录在验证期间有变更，请核对")
  return snap
}
export async function checkIsolation(state: Isolation, digest: string): Promise<void> {
  await lock(state, () => checked(state, digest))
}
const hashBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
async function rawFiles(state: Isolation, merged: string) {
  const changed = await git(state.project, ["diff", "--no-renames", "--name-only", "-z", state.base, merged])
  const paths = list(new TextDecoder("utf-8", { fatal: true }).decode(changed))
  const entries: Record<string, string> = Object.create(null)
  for (const name of paths) {
    const path = join(state.project, name)
    const info = await lstat(path).catch((e) => {
      if (e.code !== "ENOENT") throw e
    })
    if (!info) continue
    if (!info.isFile() || (await realpath(path)) !== path || info.size > 32 * 1024 * 1024)
      throw Error("隔离应用只支持普通文件且单文件不超过 32 MB")
    entries[name] = hashBytes(await readFile(path))
  }
  return entries
}
async function restoreLineEndings(state: Isolation, merged: string, original: Record<string, string>) {
  const restored = await rawFiles(state, merged)
  for (const [name, hash] of Object.entries(restored)) {
    if (original[name] === hash) continue
    const path = join(state.project, name)
    const lf = (await readFile(path)).toString("latin1").replaceAll("\r\n", "\n")
    const variant = [Buffer.from(lf, "latin1"), Buffer.from(lf.replaceAll("\n", "\r\n"), "latin1")].find(
      (data) => hashBytes(data) === original[name],
    )
    if (!variant) throw Error("反向补丁已应用，但文件字节不一致，请核对 Git 过滤器")
    await writeFile(path, variant)
  }
}
export async function applyIsolation(state: Isolation, digest: string): Promise<string> {
  return lock(state, async () => {
    if (await load(state, "applied.json")) throw Error("已应用本轮改动")
    const snap = await checked(state, digest)
    const path = file(state, "restore.patch")
    const baseTree = await read(state.project, "rev-parse", state.base + "^{tree}")
    if (baseTree === snap.merged) throw Error("没有需要应用的改动")
    const bytes = await git(state.project, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--binary",
      "--full-index",
      "--no-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      snap.merged,
      baseTree,
      "--",
    ])
    await writeFile(path, bytes)
    const original = await rawFiles(state, snap.merged)
    await record(state, "original.json", original)
    await patch(state, baseTree, snap.merged, state.project, file(state, "applied.patch"))
    await record(state, "applied.json", snap)
    await record(state, "bytes.json", await rawFiles(state, snap.merged))
    return path
  })
}
export async function restoreIsolation(state: Isolation, digest: string): Promise<void> {
  return lock(state, async () => {
    const applied = await load(state, "applied.json")
    if (!applied || applied.digest !== digest) throw Error("恢复点不存在或已过期")
    if ((await snapshot(state, state.project)) !== applied.merged) throw Error("应用后项目已改变，不能自动恢复")
    if (JSON.stringify(await rawFiles(state, applied.merged)) !== (await readFile(file(state, "bytes.json"), "utf8")))
      throw Error("应用后存在文件字节变化，不能自动恢复")
    const original = JSON.parse(await readFile(file(state, "original.json"), "utf8"))
    await patch(state, applied.merged, state.base, state.project, file(state, "restore.patch"))
    await restoreLineEndings(state, applied.merged, original)
    await unlink(file(state, "applied.json"))
  })
}

export async function cleanupIsolation(state: Isolation): Promise<void> {
  return lock(state, async () => {
    const snap = await load(state, "applied.json")
    const dirs = workers(state)
    let preserved = false
    for (const [i, dir] of [...dirs, state.integration].entries()) {
      if (!(await lstat(dir).catch(() => undefined))) continue
      try {
        await verify(state, dir)
        if ((await git(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])).length) throw Error()
        const tree = await snapshot(state, dir)
        const baseTree = await read(state.project, "rev-parse", state.base + "^{tree}")
        if (tree !== baseTree) {
          if (tree !== (dir === state.integration ? snap?.merged : snap?.trees[i])) throw Error()
          await patch(state, tree, baseTree, dir, file(state, basename(dir) + ".patch"))
        }
        await clean(dir)
        await git(state.project, ["worktree", "remove", dir])
        if (dir !== state.integration)
          await git(state.project, ["update-ref", "-d", "refs/heads/" + branchName(state.root, dir), state.base])
      } catch {
        preserved = true
      }
    }
    await rmdir(state.root).catch(() => {})
    if (preserved) throw Error("部分目录有未应用改动、忽略文件或被占用，已保留，请手动核对")
  })
}
