import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { captureBaseline, collectDiff, releaseBaseline } from "../src/diff.ts"
import { tmpdir } from "./temp.ts"

function repository(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "diff-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(cwd, "none"), TMP: cwd, TEMP: cwd },
    })
  const write = (path: string, value: string | Buffer) => writeFileSync(join(cwd, path), value)
  git("init", "-q")
  return { cwd, write, git }
}

test("差异从本轮开始，保留已有暂存、未暂存和未跟踪内容，不碰索引或过滤器", async (t) => {
  const { cwd, write, git } = repository(t)
  write("stage.txt", "暂存内容\n")
  write("work.txt", "更早的版本\n")
  write("gone.txt", "删除的文件\n")
  git("add", "--", "stage.txt", "work.txt", "gone.txt")
  const index = () => readFileSync(join(cwd, ".git/index"))
  const before = index()
  write("work.txt", "我原有的修改\n")
  write("fresh.txt", "已有未跟踪文件\n")
  write(".gitattributes", "*.txt filter=marker\n")
  git("config", "filter.marker.clean", "echo marker > called.txt; cat")
  const base = await captureBaseline(cwd)
  write("stage.txt", "本轮修改\n")
  write("work.txt", "工作区更新\n")
  write("fresh.txt", "又改了\n")
  write("new.txt", "新增\n")
  write("other.txt", "未申报的内容\n")
  unlinkSync(join(cwd, "gone.txt"))
  const files = ["stage.txt", "work.txt", "fresh.txt", "new.txt", "gone.txt"]
  const result = await collectDiff(base, files)
  assert.deepEqual(result.files, files)
  assert.match(result.text, /-暂存内容\n\+本轮修改/)
  assert.match(result.text, /-我原有的修改\n\+工作区更新/)
  assert.match(result.text, /-已有未跟踪文件\n\+又改了/)
  assert.match(result.text, /\+新增/)
  assert.match(result.text, /-删除的文件/)
  assert.doesNotMatch(result.text, /未申报|更早的版本/)
  assert.equal(existsSync(join(cwd, "called.txt")), false)
  assert.deepEqual(index(), before)
})

test("拒绝敏感路径、越界、二进制、忽略文件、超大内容及凭据", async (t) => {
  const { cwd, write } = repository(t)
  write(".gitignore", "ignored.txt\n")
  write("old.txt", "password = example-only\n")
  const base = await captureBaseline(cwd)
  write("old.txt", "已删除凭据\n")
  write(".env", "不可展示")
  write("foo.key", "不可展示")
  write("test.txt", "api_key: example-only")
  write("ignored.txt", "不可展示")
  write("big.txt", "a".repeat(200000))
  write("binary.dat", Buffer.from([1, 2, 0]))
  mkdirSync(join(cwd, "target"))
  write("target/inside", "不可展示")
  const result = await collectDiff(base, [
    "../outside",
    "a/../../outside",
    join(cwd, "target/inside"),
    ".env",
    "foo.key",
    "old.txt",
    "test.txt",
    "ignored.txt",
    "big.txt",
    "binary.dat",
    ".git/config",
  ])
  assert.deepEqual(result.files, [])
  assert.equal(result.text, "")
  assert.match(result.summary, /跳过/)
})

test("拒绝经目录链接读取差异", async (t) => {
  const { cwd, write } = repository(t)
  const base = await captureBaseline(cwd)
  mkdirSync(join(cwd, "target"))
  write("target/inside", "不可展示")
  try {
    symlinkSync(join(cwd, "target"), join(cwd, "link"), "junction")
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
      return t.skip("当前 Windows 环境禁止创建目录联接")
    throw error
  }
  const result = await collectDiff(base, ["link/inside"])
  assert.deepEqual(result.files, [])
  assert.equal(result.text, "")
  assert.match(result.summary, /跳过/)
})

test("并发仅排除重叠申报文件，结束后释放基线", async (t) => {
  const { cwd, write } = repository(t)
  const [a, b, c] = await Promise.all([captureBaseline(cwd), captureBaseline(cwd), captureBaseline(cwd)])
  write("a", "甲")
  write("b", "乙")
  write("both", "冲突")
  releaseBaseline(c)
  const [one, two] = await Promise.all([collectDiff(a, ["a", "both"]), collectDiff(b, ["b", "both"])])
  assert.deepEqual(one.files, ["a"])
  assert.deepEqual(two.files, ["b"])
  assert.match(one.summary, /重复申报/)
  assert.match(two.summary, /重复申报/)
  assert.equal(a?.entries.size, 0)
  assert.equal((await collectDiff(null, ["a"])).text, "")
})

test("子目录相对路径使用原有修改作为基线，后申报同一文件时不重复归属", async (t) => {
  const { cwd, write, git } = repository(t)
  const sub = join(cwd, "src")
  mkdirSync(sub)
  write("src/说明.txt", "初始\n")
  git("add", "src")
  write("src/说明.txt", "已有工作\n")
  const [a, b] = await Promise.all([captureBaseline(cwd), captureBaseline(sub)])
  write("src/说明.txt", "当前工作\n")
  const first = await collectDiff(b, ["说明.txt"])
  assert.match(first.summary, /核对修改归属/)
  assert.match(first.text, /-已有工作\n\+当前工作/)
  const second = await collectDiff(a, ["src/说明.txt"])
  assert.match(second.summary, /重复申报/)
  assert.equal(second.text, "")
})

test("识别虚报文件，不将正常删除判成缺失", async (t) => {
  const { cwd, write, git } = repository(t)
  write("old.js", "old")
  git("add", "old.js")
  const base = await captureBaseline(cwd)
  unlinkSync(join(cwd, "old.js"))
  const diff = await collectDiff(base, ["old.js", "missing.js"])
  assert.deepEqual(diff.missing, ["missing.js"])
  assert.deepEqual(diff.files, ["old.js"])
})
