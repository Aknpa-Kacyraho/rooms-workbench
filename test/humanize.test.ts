import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { tmpdir } from "./temp.ts"
import { Workbench } from "../src/workbench.ts"

test("数据备份使用 SQLite 快照并包含默认 projects，缓存清理只处理过期临时目录", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "humanize-"))
  const data = join(dir, "data")
  const workspace = join(dir, "projects", "起始空间")
  mkdirSync(data, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  const app = await Workbench.open(data, workspace, async () => ({ session: "s", text: "ok" }))
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const room = app.snapshot().rooms[0].id
  mkdirSync(join(data, "uploads"), { recursive: true })
  writeFileSync(join(data, "uploads", "note.txt"), "kept")
  writeFileSync(join(workspace, "project.txt"), "project")
  const result = await app.action({ op: "backupData", room })
  assert.equal(result.ok, true)
  assert.ok(existsSync(join(result.path, "workbench.sqlite")))
  assert.equal(readFileSync(join(result.path, "uploads", "note.txt"), "utf8"), "kept")
  assert.equal(readFileSync(join(result.path, "projects", "起始空间", "project.txt"), "utf8"), "project")
  assert.ok(result.files >= 3)

  const old = join(data, "briefs", "workflow-old")
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, "scratch.txt"), "old")
  const stale = new Date(Date.now() - 48 * 60 * 60 * 1000)
  utimesSync(old, stale, stale)
  const fresh = join(data, "briefs", "workflow-fresh")
  mkdirSync(fresh, { recursive: true })
  const rootTmp = join(dir, ".tmp", "rooms-update-old")
  mkdirSync(rootTmp, { recursive: true })
  writeFileSync(join(rootTmp, "Setup.exe"), "old")
  utimesSync(rootTmp, stale, stale)
  const cleaned = await app.action({ op: "cleanupCache", room })
  assert.equal(cleaned.ok, true)
  assert.ok(cleaned.removed.includes("workflow-old"))
  assert.ok(cleaned.removed.includes("rooms-update-old"))
  assert.equal(existsSync(old), false)
  assert.equal(existsSync(rootTmp), false)
  assert.equal(existsSync(fresh), true)
  assert.equal(existsSync(join(data, "uploads", "note.txt")), true)
  assert.equal(existsSync(join(data, "backups")), true)
})

test("Running 中排队的消息可撤回并从房间删除，不影响已投递消息与后续队列", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "humanize-queue-"))
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const app = await Workbench.open(dir, join(dir, "work"), async () => {
    calls++
    if (calls === 1) await gate
    return { session: "native-" + calls, text: "答复" }
  })
  t.after(async () => {
    release()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const created = await app.action({ op: "create", name: "队列", team: ["codex"], leader: "", directory: dir })
  const room = created.detail.room.id
  const member = app.service.listMembers(room)[0]
  const first = await app.action({ op: "send", room, target: member.id, text: "第一条" })
  for (let i = 0; i < 50 && calls === 0; i++) await wait(10)
  assert.equal(calls, 1)
  const second = await app.action({ op: "send", room, target: member.id, text: "第二条会排队" })
  const secondMessage = second.detail.messages.at(-1)
  const queued = second.detail.deliveries.find((item: any) => item.messageId === secondMessage.id)
  assert.equal(queued.state, "admitted")
  const recalled = await app.action({ op: "recallMessage", room, messageId: queued.messageId })
  assert.equal(recalled.detail.messages.some((item: any) => item.text === "第二条会排队"), false)
  assert.equal(recalled.detail.deliveries.some((item: any) => item.messageId === queued.messageId && item.state === "queued"), false)
  release()
  for (let i = 0; i < 50 && app.jobs.size; i++) await Promise.all([...app.jobs.values()].map((job) => job.done))
  assert.equal(first.detail.messages.some((item: any) => item.text === "第一条"), true)
  assert.equal(calls, 1)
})

test("撤回后已取消的排队作业不再计入运行状态，备份失败会回报并给出活动任务提示", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "humanize-recall-"))
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let calls = 0
  const app = await Workbench.open(dir, join(dir, "work"), async () => {
    calls++
    if (calls === 1) await gate
    return { session: "native-" + calls, text: "答复" }
  })
  t.after(async () => {
    release()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const created = await app.action({ op: "create", name: "队列", team: ["codex"], leader: "", directory: dir })
  const room = created.detail.room.id
  const member = app.service.listMembers(room)[0]
  await app.action({ op: "send", room, target: member.id, text: "第一条" })
  for (let i = 0; i < 50 && calls === 0; i++) await wait(10)
  const second = await app.action({ op: "send", room, target: member.id, text: "第二条会排队" })
  const secondMessage = second.detail.messages.at(-1)
  const queued = second.detail.deliveries.find((item: any) => item.messageId === secondMessage.id)
  const recalled = await app.action({ op: "recallMessage", room, messageId: queued.messageId })
  assert.equal(recalled.detail.jobs.some((job: any) => job.id === queued.id), false)
  assert.equal(recalled.detail.jobs.length, 1)
  const backup = await app.action({ op: "backupData", room })
  assert.equal(backup.ok, true)
  assert.match(backup.warnings.join(" "), /任务正在运行/)
  release()
  for (let i = 0; i < 50 && app.jobs.size; i++) await Promise.all([...app.jobs.values()].map((job) => job.done))
})
