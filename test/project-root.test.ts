import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  executionProjectRoot,
  gitProjectRoot,
  mapFilesToRoot,
  nestedProjectRoots,
  resolveDeclaredFiles,
} from "../src/project-root.ts"
import { tmpdir } from "./temp.ts"

test("识别工作区内的嵌套项目根与唯一 Git 根", (t) => {
  const root = mkdtempSync(join(tmpdir(), "project-root-"))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const workspace = join(root, "workspace")
  const game = join(workspace, "game")
  mkdirSync(join(game, "docs"), { recursive: true })
  writeFileSync(join(workspace, "README.md"), "workspace")
  writeFileSync(join(game, "project.godot"), "config_version=5\n")
  assert.deepEqual(nestedProjectRoots(workspace), [game])
  assert.equal(gitProjectRoot(workspace), "")
  assert.equal(gitProjectRoot(game), "") // 没有 Git 标记时只识别项目根，不当作 Git 根
  mkdirSync(join(game, ".git"))
  assert.equal(gitProjectRoot(workspace), game)
  assert.equal(gitProjectRoot(game), game)
  assert.equal(executionProjectRoot(workspace), game)
  const other = join(workspace, "other")
  mkdirSync(join(other, ".git"), { recursive: true })
  assert.equal(gitProjectRoot(workspace), "")
  assert.equal(executionProjectRoot(workspace), workspace)
})

test("申报文件按嵌套根解析并映射到 Git 基线目录", (t) => {
  const root = mkdtempSync(join(tmpdir(), "project-root-map-"))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const workspace = join(root, "workspace")
  const game = join(workspace, "game")
  mkdirSync(join(game, "docs"), { recursive: true })
  writeFileSync(join(game, "project.godot"), "config_version=5\n")
  writeFileSync(join(game, "docs", "a.md"), "x")
  const checked = resolveDeclaredFiles(workspace, ["docs/a.md", "docs\\a.md", "missing.md", "../outside.md", "."])
  assert.deepEqual(checked.files, ["game/docs/a.md", "game/docs/a.md", "missing.md", "../outside.md", "."])
  assert.deepEqual(checked.directories, [])
  assert.deepEqual(checked.missing.sort(), [".", "../outside.md", "missing.md"].sort())
  assert.deepEqual(mapFilesToRoot(workspace, game, checked.files), ["docs/a.md", "docs/a.md"])
  assert.deepEqual(mapFilesToRoot(game, game, ["docs/a.md"]), ["docs/a.md"])
  mkdirSync(join(game, "docs", "evidence", "before"), { recursive: true })
  mkdirSync(join(game, "docs", "evidence", "before", "nested"), { recursive: true })
  mkdirSync(join(game, "docs", "empty"), { recursive: true })
  writeFileSync(join(game, "docs", "evidence", "before", "a.png"), "png")
  const dirs = resolveDeclaredFiles(workspace, [
    "docs/evidence/before",
    "docs/evidence/before/",
    "docs\\evidence\\before\\nested",
    "docs/empty",
    "docs/missing",
    "docs/evidence/before/a.png",
    "../outside-dir",
  ])
  assert.deepEqual(dirs.directories, [
    "game/docs/evidence/before",
    "game/docs/evidence/before",
    "game/docs/evidence/before/nested",
    "game/docs/empty",
  ])
  assert.deepEqual(dirs.missing, ["docs/missing", "../outside-dir"])
  assert.deepEqual(dirs.files, ["docs/missing", "game/docs/evidence/before/a.png", "../outside-dir"])
})
