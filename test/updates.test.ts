import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { tmpdir } from "./temp.ts"
import { Updates, parseInstaller, verifySetup } from "../src/updates.ts"
import { activatePack, newer, skillContext, skillMenu, validatePack } from "../src/game-skills.ts"
import original from "../src/skills.json" with { type: "json" }

const next = "98.10.1"
const name = "Rooms-" + next + "-setup-x64.exe"
const bytes = Buffer.from("fixture only")
const asset = {
  name, size: bytes.length,
  digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  browser_download_url: "https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/download/v" + next + "/" + name,
}
const release = { tag_name: "v" + next, assets: [asset] }
const pack = { version: next, skills: [...original.skills, { ...original.skills[0], id: "test-new", name: "测试方法", guide: "更新后的指引" }] }
const json = (data: unknown) => Buffer.from(JSON.stringify(data))
function temp(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "updates-"))
  mkdirSync(join(path, "data"))
  t.after(() => { activatePack(original); rmSync(path, { recursive: true, force: true }) })
  return path
}

test("正式版比较、来源和文件摘要严格校验", () => {
  assert.ok(newer("1.10.0", "1.9.9"))
  assert.ok(!newer("1.10.0", "1.10.0"))
  assert.ok(!newer("2.0.0-dev", "1.0.0"))
  assert.equal(parseInstaller({ tag_name: "v0.1.0" }), undefined)
  assert.throws(() => parseInstaller({ ...release, prerelease: true }))
  for (const patch of [{ digest: "" }, { size: 999999999 }, { browser_download_url: "https://example.org/setup.exe" }])
    assert.throws(() => parseInstaller({ ...release, assets: [{ ...asset, ...patch }] }))
  const result = parseInstaller(release)!
  verifySetup(bytes, result)
  assert.throws(() => verifySetup(Buffer.alloc(bytes.length), result), /校验失败/)
})

test("自动检查合并并发请求、限制频率，关闭后重开仍可手动检查", async (t) => {
  const root = temp(t)
  let calls = 0
  const get = async (url: string) => { calls++; return json(url.includes("releases/latest") ? release : pack) }
  const up = new Updates(root, false, get)
  await Promise.all([up.check(), up.check()])
  await up.check()
  assert.equal(calls, 2)
  assert.equal(up.status().app.next, next)
  assert.equal(up.status().skills.next, next)
  await assert.rejects(up.apply("app", next, () => false))
  up.preference(false)
  const reopened = new Updates(root, false, get)
  await reopened.check()
  assert.equal(calls, 2)
  await reopened.check(true)
  assert.equal(calls, 4)
})

test("软件检查失败时技能仍可独立更新、热加载、重启保留并拒绝回退", async (t) => {
  const root = temp(t)
  const up = new Updates(root, true, async (url) => {
    if (url.includes("releases/latest")) throw Error("offline")
    return json(pack)
  })
  await up.check()
  assert.equal(up.status().app.failed, true)
  await assert.rejects(up.apply("skills", "0.0.1", () => false))
  await up.apply("skills", next, () => false)
  assert.equal(skillMenu["test-new"], "测试方法")
  assert.match(JSON.stringify(skillContext({ skills: ["test-new"] })), /更新后的指引/)
  assert.equal(JSON.parse(readFileSync(join(root, "data", "skills-cache.json"), "utf8")).version, next)
  activatePack(original)
  const restarted = new Updates(root, true, async () => json(original))
  assert.equal(restarted.status().skills.current, next)
  await restarted.check()
  assert.equal(restarted.status().skills.next, undefined)
})

test("拒绝丢失 ID、重复、非法技能包，忽略额外可执行字段", () => {
  assert.throws(() => validatePack({ ...pack, skills: [] }))
  assert.throws(() => validatePack({ ...pack, skills: [...pack.skills, pack.skills[0]] }))
  assert.throws(() => validatePack({ ...pack, version: "v9" }))
  assert.throws(() => validatePack({ ...pack, skills: [...pack.skills, { id: "../path" }] }))
  const safe = validatePack({ ...pack, skills: pack.skills.map((s) => ({ ...s, script: "bad" })) })
  assert.ok(!JSON.stringify(safe).includes('"script"'))
})

test("软件更新在下载前后均检查任务，拒绝错误摘要和重复安装", async (t) => {
  const root = temp(t)
  let valid = true
  const up = new Updates(root, true, async (url, limit, binary) =>
    binary ? (valid ? bytes : Buffer.alloc(3)) : json(url.includes("releases/latest") ? release : original))
  await up.check()
  await assert.rejects(up.apply("app", next, () => true), /任务结束/)
  let checks = 0
  const first = up.apply("app", next, () => ++checks > 1)
  await assert.rejects(up.apply("app", next, () => false), /正在检查/)
  await assert.rejects(first, /任务结束/)
  valid = false
  await assert.rejects(up.apply("app", next, () => false), /校验失败/)
  assert.equal(up.applying, false)
  assert.equal(up.status().skills.next, undefined)
})
