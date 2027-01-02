import { createHash } from "node:crypto"
import { lstat, readdir } from "node:fs/promises"
import type { RoomStore } from "./store.ts"
import { validateAccess, type Access } from "./cli.ts"
import { validateCommand, verifyProject } from "./verification.ts"
import { executionProjectRoot } from "./project-root.ts"
import {
  createIsolation,
  previewIsolation,
  applyIsolation,
  restoreIsolation,
  checkIsolation,
  cleanupIsolation,
  type Isolation,
  type Preview,
} from "./isolation.ts"
import type { RuntimeKind } from "./types.ts"
import { join } from "node:path"

export async function projectStamp(project: string, data: string) {
  const hash = createHash("sha256")
  const skip = new Set([".git", "node_modules", ".tmp", "__pycache__", ".venv"])
  let count = 0
  async function scan(dir: string) {
    const entries = await readdir(dir)
    for (const entry of entries.sort()) {
      const path = join(dir, entry)
      if (path === data || skip.has(entry)) continue
      if (++count > 100000) throw Error("共享目录文件过多，请缩小项目范围或使用 Git 隔离")
      const meta = await lstat(path, { bigint: true })
      if (meta.isDirectory()) await scan(path)
      else
        hash.update(
          JSON.stringify([path, String(meta.size), String(meta.mtimeNs), String(meta.ctimeNs), String(meta.ino)]),
        )
    }
  }
  await scan(project)
  return hash.digest("hex")
}
type Seat = { id: string; runtime: RuntimeKind }
type Settings = {
  localOnly: boolean
  isolated: boolean
  command: string
  parallel: number
  tokens: number
  calls: number
  retries: number
  timeout: number
  reviewer: boolean
  reviewRounds: number
  wakeBudget: number
  persistent: boolean
  persistentHours: number
  seats: Record<string, { access: Access; calls: number; input: number; output: number; mcp: string[] }>
  cost: number
}
type Evidence = Awaited<ReturnType<typeof verifyProject>>
type RecordState = {
  run: string
  syncCode?: boolean
  isolation?: Isolation
  preview?: Preview
  version?: number
  stamp?: string
  check?: Evidence
  applied?: string
  restored?: boolean
  cleaned?: boolean
}
const defaults: Settings = {
  localOnly: false,
  isolated: false,
  command: "",
  parallel: 4,
  tokens: 0,
  calls: 0,
  retries: 0,
  timeout: 120,
  reviewer: false,
  reviewRounds: 3,
  wakeBudget: 0,
  persistent: false,
  persistentHours: 24,
  seats: {},
  cost: 0,
}
export function limits(db: RoomStore, id: string): Settings {
  const row = db.get<{ settings: string }>("SELECT settings FROM control_settings WHERE room=?", id)
  return row ? JSON.parse(row.settings) : defaults
}
export function wakeTopUp(rules?: { wakeBudget?: number }) {
  const custom = Number(rules?.wakeBudget ?? 0)
  return Number.isInteger(custom) && custom >= 30 ? Math.min(1000, custom) : 100
}
function amount(value: unknown, max = 1e9, integer = true) {
  const x = Number(value ?? 0)
  if (!Number.isFinite(x) || x < 0 || x > max || (integer && !Number.isInteger(x)))
    throw Error("预算、重试和并发数超出范围")
  return x
}
export class Controls {
  readonly db: RoomStore
  readonly data: string
  constructor(db: RoomStore, data: string) {
    this.db = db
    this.data = data
    db.exec(
      "CREATE TABLE IF NOT EXISTS control_settings(room TEXT PRIMARY KEY,settings TEXT NOT NULL); CREATE TABLE IF NOT EXISTS control_runs(room TEXT PRIMARY KEY,state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS control_calls(delivery TEXT PRIMARY KEY,run TEXT,member TEXT,idx INTEGER); CREATE INDEX IF NOT EXISTS control_by_run ON control_calls(run); CREATE TABLE IF NOT EXISTS control_sessions(run TEXT,member TEXT,session TEXT,PRIMARY KEY(run,member)); CREATE TABLE IF NOT EXISTS control_seats(member TEXT PRIMARY KEY,session TEXT NOT NULL,cwd TEXT NOT NULL); CREATE TABLE IF NOT EXISTS control_history(run TEXT,version INTEGER,created INTEGER,result TEXT);",
    )
  }
  save(id: string, input: any, seats: Seat[], active: boolean) {
    const current = limits(this.db, id)
    const command = String(input.command ?? "").trim()
    if (command) validateCommand(command)
    const wakeBudget = input.wakeBudget === undefined || input.wakeBudget === "" ? 0 : Number(input.wakeBudget)
    const persistentHours =
      input.persistentHours === undefined || input.persistentHours === "" ? 24 : Number(input.persistentHours)
    const settings: Settings = {
      localOnly: input.localOnly === true,
      isolated: input.isolated === true,
      command,
      parallel: amount(input.parallel ?? 4, 8),
      tokens: amount(input.tokens),
      calls: amount(input.calls, 10000),
      cost: amount(input.cost, 1e9, false),
      retries: amount(input.retries, 3),
      timeout: input.timeout === undefined || input.timeout === "" ? 120 : Number(input.timeout),
      reviewer: input.reviewer === true,
      reviewRounds: input.reviewRounds === undefined || input.reviewRounds === "" ? 3 : Number(input.reviewRounds),
      wakeBudget,
      persistent: input.persistent === true,
      persistentHours,
      seats: {},
    }
    if (!settings.parallel) throw Error("并发数应为 1 至 8")
    if (!Number.isInteger(wakeBudget) || (wakeBudget !== 0 && (wakeBudget < 30 || wakeBudget > 1000)))
      throw Error("自动唤醒预算应为 0（自动）或 30 至 1000 次")
    if (!Number.isInteger(persistentHours) || persistentHours < 1 || persistentHours > 48)
      throw Error("持续运行时长应为 1 至 48 小时")
    if (!Number.isInteger(settings.timeout) || settings.timeout < 1 || settings.timeout > 720)
      throw Error("单轮超时时间应为 1 至 720 分钟")
    if (!Number.isInteger(settings.reviewRounds) || settings.reviewRounds < 1 || settings.reviewRounds > 12)
      throw Error("审查轮数应为 1 至 12")
    if (active && settings.reviewer !== !!current.reviewer) throw Error("请在下一轮开始前切换最终审查官")
    if (active && settings.reviewRounds !== (current.reviewRounds ?? 3)) throw Error("运行期间不能修改审查轮数")
    if (active && settings.persistent !== !!current.persistent) throw Error("请在下一轮开始前切换持续模式")
    if (active && settings.persistentHours !== (current.persistentHours ?? 24)) throw Error("运行期间不能修改持续运行时长")
    if (active && settings.localOnly !== !!current.localOnly) throw Error("请在下一轮开始前切换工具范围")
    if (active && (command !== current.command || settings.isolated !== current.isolated))
      throw Error("运行期间不能切换隔离方式或验证命令")
    for (const seat of seats) {
      const raw = input.seats?.[seat.id] ?? {}
      const access = raw.access ?? "native"
      if (!["native", "read-only", "workspace-write"].includes(access)) throw Error("权限无效")
      if (seat.runtime !== "codex" && access === "workspace-write" && !settings.isolated)
        throw Error("工作区写入需要先开启 Git 隔离")
      validateAccess(seat.runtime, access)
      if (active && access !== (current.seats[seat.id]?.access ?? "native")) throw Error("运行期间不能切换权限")
      const rawMcp = raw.mcp ?? []
      if (
        !Array.isArray(rawMcp) ||
        rawMcp.length > 32 ||
        rawMcp.some((name: unknown) => typeof name !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name))
      )
        throw Error("MCP 名称格式不正确")
      const mcp = [...new Set(rawMcp as string[])]
      if (active && JSON.stringify(mcp) !== JSON.stringify(current.seats[seat.id]?.mcp ?? []))
        throw Error("运行期间不能切换 MCP")
      settings.seats[seat.id] = {
        access,
        calls: amount(raw.calls, 10000),
        input: amount(raw.input, 1e7, false),
        output: amount(raw.output, 1e7, false),
        mcp,
      }
    }
    this.db.run("INSERT OR REPLACE INTO control_settings VALUES(?,?)", id, JSON.stringify(settings))
  }
  record(id: string): RecordState | undefined {
    const row = this.db.get<{ state: string }>("SELECT state FROM control_runs WHERE room=?", id)
    return row ? JSON.parse(row.state) : undefined
  }
  write(id: string, state: RecordState) {
    this.db.run("INSERT OR REPLACE INTO control_runs VALUES(?,?)", id, JSON.stringify(state))
  }
  async prepare(id: string, project: string, seats: Seat[]) {
    const rules = limits(this.db, id)
    for (const seat of seats) validateAccess(seat.runtime, rules.seats[seat.id]?.access ?? "native")
    const last = this.record(id)
    if (last?.isolation && !last.cleaned) throw Error("请先在运行设置中处理上一轮的工作树，再开启新流程")
    if (rules.isolated)
      return createIsolation(
        project,
        join(this.data, "worktrees"),
        seats.map((s) => s.id),
        id,
      )
  }
  usage(run: string, rules: Settings) {
    const rows = this.db.all<{
      member: string
      calls: number
      missing: number
      input: number
      output: number
      cached: number
    }>(
      "SELECT c.member,count(*) calls,sum(CASE WHEN d.state NOT IN ('queued','admitted','unknown') AND (t.input IS NULL OR t.output IS NULL) THEN 1 ELSE 0 END) missing, coalesce(sum(t.input),0) input,coalesce(sum(t.output),0) output, coalesce(sum(t.cached),0) cached FROM control_calls c JOIN deliveries d ON d.id=c.delivery LEFT JOIN turn_stats t ON t.delivery=c.delivery WHERE c.run=? GROUP BY c.member",
      run,
    )
    let calls = 0,
      tokens = 0,
      cost = 0,
      missing = 0,
      unpriced = false
    for (const row of rows) {
      const price = rules.seats[row.member]
      calls += row.calls
      tokens += row.input + row.output
      missing += row.missing
      if (!price?.input || !price?.output) unpriced = true
      cost += (row.input * (price?.input || 0) + row.output * (price?.output || 0)) / 1e6
    }
    return {
      calls,
      tokens,
      cached: rows.reduce((n, r) => n + r.cached, 0),
      output: rows.reduce((n, r) => n + r.output, 0),
      cost,
      missing,
      unpriced,
      rows,
    }
  }
  reserve(id: string, run: string, member: string, delivery: string, idx: number) {
    const rules = limits(this.db, id)
    const u = this.usage(run, rules)
    const seat = rules.seats[member]
    if (
      (rules.calls && u.calls >= rules.calls) ||
      (seat?.calls && (u.rows.find((x) => x.member === member)?.calls ?? 0) >= seat.calls)
    )
      throw Error("已达本轮或会话调用上限，请在运行设置调整")
    if (rules.cost && (!seat?.input || !seat?.output || u.unpriced)) throw Error("已设置费用预算，请先填写各会话单价")
    if ((rules.tokens || rules.cost) && u.missing) throw Error("存在用量未知的调用，无法核算预算，请检查运行设置")
    if ((rules.tokens && u.tokens >= rules.tokens) || (rules.cost && u.cost >= rules.cost))
      throw Error("已达 Token 或费用预算，请调整后再恢复")
    this.db.run("INSERT INTO control_calls VALUES(?,?,?,?)", delivery, run, member, idx)
  }
  snapshot(id: string) {
    const settings = limits(this.db, id)
    const state = this.record(id)
    return { settings, state, usage: state ? this.usage(state.run, settings) : null }
  }
  async review(id: string, project: string, run: string, version: number, signal: AbortSignal) {
    const state = this.record(id) ?? { run }
    if (state.run !== run || state.applied) throw Error("当前交付已变更")
    const { command } = limits(this.db, id)
    state.check = undefined
    state.preview = undefined
    state.version = version
    this.write(id, state)
    if (state.isolation) {
      state.preview = await previewIsolation(state.isolation)
      this.write(id, state)
      if (state.preview.conflicts.length) return
    }
    if (command && !signal.aborted) {
      const result = await verifyProject(
        state.isolation?.integration ?? executionProjectRoot(project),
        command,
        signal,
      )
      this.db.run("INSERT INTO control_history VALUES(?,?,?,?)", run, version, Date.now(), JSON.stringify(result))
      if (state.isolation && state.preview) await checkIsolation(state.isolation, state.preview.digest)
      if (result.ok && !state.isolation) state.stamp = await projectStamp(project, this.data)
      state.check = result
      this.write(id, state)
    }
  }
  async accept(id: string, run: string, version: number, approved: boolean) {
    const settings = limits(this.db, id)
    const state = this.record(id)
    if (!settings.command && !settings.isolated) return
    if (!state || state.run !== run || state.version !== version) throw Error("请先检查本次交付")
    if (settings.command && (!state.check?.ok || state.check.command !== settings.command))
      throw Error("独立验证尚未通过")
    if (settings.command && !settings.isolated) {
      const project = this.db.get<{ directory: string }>("SELECT directory FROM projects WHERE room=?", id)!.directory
      if (!state.stamp || state.stamp !== (await projectStamp(project, this.data)))
        throw Error("共享目录已经变化，请重新验证")
    }
    if (settings.isolated) {
      if (!state.isolation || !state.preview || state.preview.conflicts.length) throw Error("请先完成无冲突的合并预览")
      if (!approved) throw Error("请明确确认应用工作树改动")
      if (!state.applied) {
        state.applied = await applyIsolation(state.isolation, state.preview.digest)
        this.write(id, state)
      }
    }
  }
  async finish(id: string, run: string, restore: boolean, keep = false) {
    const state = this.record(id)
    if (!state?.isolation || state.run !== run || state.cleaned) throw Error("工作树已更新")
    if (restore) {
      if (!state.applied || !state.preview || state.restored) throw Error("没有可恢复的改动")
      await restoreIsolation(state.isolation, state.preview.digest)
      state.restored = true
    } else {
      if (!keep) await cleanupIsolation(state.isolation)
      state.cleaned = true
    }
    this.write(id, state)
  }
}
