import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import type { AddressInfo } from "node:net"
import { fileURLToPath } from "node:url"
import { tmpdir } from "./temp.ts"
import { Updates, download, parseInstaller, verifySetup } from "../src/updates.ts"
import { apiProxyEnv, systemProxy } from "../src/proxy.ts"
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

test("代理环境优先读取 HTTPS_PROXY 并保留已有排除项和本地回环", () => {
  const before = { HTTPS_PROXY: process.env.HTTPS_PROXY, https_proxy: process.env.https_proxy, NO_PROXY: process.env.NO_PROXY }
  try {
    process.env.HTTPS_PROXY = "http://127.0.0.1:7990"
    delete process.env.https_proxy
    assert.equal(systemProxy(), "http://127.0.0.1:7990")
    const env: Record<string, string | undefined> = { NO_PROXY: "example.com" }
    apiProxyEnv(env)
    assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:7990")
    assert.equal(env.HTTP_PROXY, "http://127.0.0.1:7990")
    assert.match(env.NO_PROXY || "", /example\.com/)
    assert.match(env.NO_PROXY || "", /127\.0\.0\.1/)
    const kept: Record<string, string | undefined> = { HTTPS_PROXY: "http://127.0.0.1:1" }
    apiProxyEnv(kept)
    assert.equal(kept.HTTPS_PROXY, "http://127.0.0.1:1")
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("更新下载在配置代理时通过代理获取", async (t) => {
  const seen: string[] = []
  const payload = Buffer.from('{"proxied":true}')
  const split = Math.floor(payload.length / 2)
  const server = createServer((req, res) => {
    seen.push(req.method + " " + req.url)
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(payload.length) })
    res.write(payload.subarray(0, split))
    setTimeout(() => res.end(payload.subarray(split)), 150)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const proxy = "http://127.0.0.1:" + (server.address() as AddressInfo).port
  const keys = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"]
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })
  process.env.HTTPS_PROXY = proxy
  process.env.https_proxy = proxy
  process.env.HTTP_PROXY = proxy
  process.env.http_proxy = proxy
  delete process.env.ALL_PROXY
  delete process.env.all_proxy
  delete process.env.NO_PROXY
  delete process.env.no_proxy
  const progress: Array<[number, number | undefined]> = []
  const body = await download("http://update-probe.test/check.json", 1024, true, (received, total) =>
    progress.push([received, total]),
  )
  assert.equal(body.toString(), '{"proxied":true}')
  assert.deepEqual(seen, ["GET http://update-probe.test/check.json"])
  assert.ok(progress.some(([received]) => received > 0 && received < body.length), "应回报下载中的中间进度")
  assert.deepEqual(progress.at(-1), [body.length, 1024])
})

test("代理下载辅助进程使用空闲超时，持续传输可超过单个超时窗口", async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": "10" })
    let sent = 0
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer)
      if (sent >= 10) {
        clearInterval(timer)
        res.end()
        return
      }
      res.write(String(sent % 10))
      sent++
    }, 160)
    res.on("close", () => clearInterval(timer))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const port = (server.address() as AddressInfo).port
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/update-fetch.ts", import.meta.url))], {
    stdio: ["pipe", "pipe", "pipe"],
  })
  let out = "",
    err = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  child.stderr.on("data", (chunk) => (err += chunk))
  child.stdin.end(
    JSON.stringify({ url: "http://127.0.0.1:" + port + "/data", limit: 16, timeout: 400, installer: true, userAgent: "test" }),
  )
  const code = await new Promise<number | null>((resolve) => child.on("close", (value) => resolve(value)))
  assert.equal(code, 0, err)
  assert.equal(out, "0123456789")
})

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

test("软件更新状态实时回报下载进度并在失败后清理", async (t) => {
  const root = temp(t)
  let up!: Updates
  const snapshots: Array<{ applying: boolean; progress: unknown }> = []
  up = new Updates(root, true, async (url, limit, binary, onProgress) => {
    if (!binary) return json(url.includes("releases/latest") ? release : original)
    onProgress?.(bytes.length >> 1, bytes.length)
    snapshots.push({ applying: up.status().applying, progress: up.status().progress })
    onProgress?.(bytes.length, bytes.length)
    snapshots.push({ applying: up.status().applying, progress: up.status().progress })
    return bytes
  })
  await up.check()
  let checks = 0
  await assert.rejects(up.apply("app", next, () => ++checks > 1), /任务结束/)
  assert.deepEqual(snapshots, [
    { applying: true, progress: { stage: "downloading", received: bytes.length >> 1, total: bytes.length } },
    { applying: true, progress: { stage: "downloading", received: bytes.length, total: bytes.length } },
  ])
  assert.equal(up.status().applying, false)
  assert.equal(up.status().progress, null)
})
