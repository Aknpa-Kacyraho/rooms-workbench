import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "./temp.ts"
import {
  captureIsolation,
  syncIsolation,
  createIsolation,
  previewIsolation,
  applyIsolation,
  restoreIsolation,
  checkIsolation,
  cleanupIsolation,
} from "../src/isolation.ts"

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "git 测试-"))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, windowsHide: true, encoding: "utf8" },
    )
  git("init", "-q", "repo")
  const project = join(root, "repo")
  const write = (dir: string, value: string, name = "demo.txt") => writeFileSync(join(dir, name), value)
  const read = (dir: string, name = "demo.txt") => readFileSync(join(dir, name), "utf8").replaceAll("\r", "")
  write(project, "a\nb\nc\nd\ne\nf\n")
  git("-C", "repo", "add", ".")
  git("-C", "repo", "commit", "-qm", "base")
  return { write, read, project, baseDir: join(root, "目录"), git }
}

test("独立工作树同文件不同行自动合并、重复预览、过期保护与应用后恢复", async (t) => {
  const { project, baseDir, write, read, git } = fixture(t)
  const state = await createIsolation(project, baseDir, ["one", "two"])
  const { one, two } = state.dirs
  write(one, "A\nb\nc\nd\ne\nf\n")
  write(two, "a\nb\nc\nd\ne\nF\n")
  write(two, "new\n", "新文件.txt")
  const result = await previewIsolation(state)
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(result.files.sort(), ["demo.txt", "新文件.txt"])
  assert.equal(read(state.integration), "A\nb\nc\nd\ne\nF\n")
  assert.equal(read(project), "a\nb\nc\nd\ne\nf\n")
  assert.deepEqual(await previewIsolation(state), result)
  write(one, "extra", "extra.txt")
  await assert.rejects(checkIsolation(state, result.digest))
  await assert.rejects(applyIsolation(state, result.digest))
  const updated = await previewIsolation(state)
  await checkIsolation(state, updated.digest)
  const point = await applyIsolation(state, updated.digest)
  assert.ok(existsSync(point))
  assert.equal(read(project, "extra.txt"), "extra")
  assert.equal(read(project), read(state.integration))
  assert.equal(git("-C", "repo", "diff", "--cached", "--name-only"), "")
  write(project, "after", "extra.txt")
  await assert.rejects(restoreIsolation(state, updated.digest))
  assert.equal(read(project, "extra.txt"), "after")
  write(project, "extra", "extra.txt")
  await cleanupIsolation(state)
  assert.equal(existsSync(one), false)
  await restoreIsolation(state, updated.digest)
  assert.equal(read(project), "a\nb\nc\nd\ne\nf\n")
  assert.equal(git("-C", "repo", "status", "--porcelain"), "")
  assert.equal(git("-C", "repo", "branch", "--list", "rooms/*"), "")
})

test("冲突在隔离区内手工修订，取消保留未应用工作", async (t) => {
  const { project, baseDir, write, read } = fixture(t)
  const state = await createIsolation(project, baseDir, ["a", "b"])
  write(state.dirs.a, "1\n")
  write(state.dirs.b, "2\n")
  const preview = await previewIsolation(state)
  assert.deepEqual(preview.conflicts, ["demo.txt"])
  await assert.rejects(applyIsolation(state, preview.digest))
  write(state.dirs.b, "1\n")
  const revised = await previewIsolation(state)
  assert.equal(revised.conflicts.length, 0)
  write(state.integration, "test modified\n")
  await assert.rejects(applyIsolation(state, revised.digest))
  await assert.rejects(cleanupIsolation(state))
  assert.equal(read(state.dirs.b), "1\n")
  assert.equal(read(project), "a\nb\nc\nd\ne\nf\n")
})

test("拒绝脏工作区，应用前再次拒绝外部修改", async (t) => {
  const { project, baseDir, write } = fixture(t)
  const state = await createIsolation(project, baseDir, ["a"])
  write(state.dirs.a, "new\n")
  const preview = await previewIsolation(state)
  write(project, "unrelated\n")
  await assert.rejects(createIsolation(project, baseDir, ["b"]))
  await assert.rejects(applyIsolation(state, preview.digest))
})

test("上游返工同步保留下游独有改动，同一会话接回下游改动，冲突阻止覆盖", async (t) => {
  const { project, baseDir, read, write } = fixture(t)
  const state = await createIsolation(project, baseDir, ["one", "two"])
  const { one, two } = state.dirs
  const a = { member: "one", idx: 0 },
    b = { member: "two", idx: 1 }
  write(one, "first\n", "new.txt")
  await captureIsolation(state, "one", 0)
  await syncIsolation(state, "two", [a])
  assert.equal(read(two, "new.txt"), "first\n")
  write(two, "local", "other.txt")
  write(one, "updated\n", "new.txt")
  await captureIsolation(state, "one", 0)
  await syncIsolation(state, "two", [a])
  assert.equal(read(two, "other.txt"), "local")
  assert.equal(read(two, "new.txt"), "updated\n")
  write(two, "revised\n", "new.txt")
  await captureIsolation(state, "two", 1)
  await syncIsolation(state, "one", [a, b])
  assert.equal(read(one, "new.txt"), "revised\n")
  await captureIsolation(state, "one", 2)
  assert.deepEqual((await previewIsolation(state)).conflicts, [])
  assert.equal(read(state.integration, "new.txt"), "revised\n")
  write(one, "upstream\n", "new.txt")
  await captureIsolation(state, "one", 0)
  await assert.rejects(syncIsolation(state, "two", [a]), /冲突/)
  assert.equal(read(two, "new.txt"), "revised\n")
})

test("工作区目录下唯一嵌套 Git 仓库根可用于 Git 隔离", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "nested-isolation-"))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const workspace = join(root, "workspace")
  const repo = join(workspace, "game")
  mkdirSync(repo, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repo, windowsHide: true, encoding: "utf8" },
    )
  git("init", "-q")
  writeFileSync(join(repo, "demo.txt"), "base\n")
  git("add", ".")
  git("commit", "-qm", "base")
  const state = await createIsolation(workspace, join(root, "worktrees"), ["one"])
  assert.equal(state.project, realpathSync(repo))
  assert.ok(existsSync(join(state.integration, "demo.txt")))
  writeFileSync(join(state.dirs.one, "demo.txt"), "changed\n")
  const preview = await previewIsolation(state)
  assert.deepEqual(preview.conflicts, [])
  assert.deepEqual(preview.files, ["demo.txt"])
  assert.equal(readFileSync(join(repo, "demo.txt"), "utf8").replaceAll("\r", ""), "base\n")
  await applyIsolation(state, preview.digest)
  assert.equal(readFileSync(join(repo, "demo.txt"), "utf8").replaceAll("\r", ""), "changed\n")
  await cleanupIsolation(state)
  assert.equal(existsSync(state.dirs.one), false)
})
