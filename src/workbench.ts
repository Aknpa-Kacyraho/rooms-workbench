import { gameSkills } from "./game-skills.ts"
import { Controls, limits, wakeTopUp } from "./controls.ts"
import {
  PERSISTENT_MAX_RECOVERIES,
  PERSISTENT_SAFETY_CALLS,
  incrementPersistentRecovery,
  isPersistentTimerRecoverable,
  persistentSignalLabel,
  persistentWorldStamp,
  recordPersistentAttempt,
  resetPersistentStall,
} from "./persistent.ts"
import { cleanupIsolation, syncIsolation, captureIsolation } from "./isolation.ts"
import { ancestors, initBlueprints, normalize, listTemplates, saveTemplate, deleteTemplate } from "./blueprint.ts"
import {
  initFlow,
  design,
  flowState,
  applyDesign,
  designChatReply,
  ensureStaffingSteps,
  syncReviewer,
  flowPrompt,
  flowReply,
  normalizeReleaseNotes,
  refreshAutoInstructions,
  isFlowManager,
  pump,
  launchFlow,
  confirmFlow,
  setRunPause,
  clearRunPause,
  getRunPause,
} from "./flow.ts"
import {
  activeClarification,
  getClarification,
  initClarify,
  recoverClarify,
  saveClarifyDraft,
  submitClarifyAnswers,
  failClarifySummary,
  completeClarifySummary,
  reviseClarify,
  approveClarify,
  setClarifyRun,
  cancelClarify,
  summaryNote,
  clarifySummaryPrompt,
} from "./clarify.ts"
import { randomUUID } from "node:crypto"
import { spawn } from "node:child_process"
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, statfsSync } from "node:fs"
import { cp as copyPath, readdir as readDir, stat as statPath } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import type { AgentAdapter, DeliveryEnvelope, DeliveryReceipt } from "./adapter.ts"
import {
  availableMcp,
  apiProxyEnv,
  apiRuntimeInfo,
  configureAgents,
  configureApis,
  isRuntime,
  restrictedSupported,
  detect,
  runCli,
  TurnTimeoutError,
  runtimeList,
  runtimeName,
  selectionOptions,
  validateSelection,
  type Usage,
} from "./cli.ts"
import {
  apiRuntimeFor,
  fetchModelsRemote,
  loadApiProviders,
  normalizeBaseUrl,
  normalizeProvider,
  providersFile,
  publicProvider,
  saveApiProviders,
  type ApiProvider,
} from "./api.ts"
import { clip, position, validateTree, advance, stats, taskFor } from "./handoff.ts"
import { captureBaseline, releaseBaseline, type Baseline } from "./diff.ts"
import { gitProjectRoot, resolveDeclaredFiles } from "./project-root.ts"
import { buildPrompt, acceptReply, soloPrompt } from "./protocol.ts"
import {
  buildGeneratedFlow,
  buildWorkflowPrompt,
  parseManagerWorkflow,
  workflowManager,
  workflowRepairPrompt,
} from "./workflow-ai.ts"
import { RoomService } from "./service.ts"
import { RoomStore } from "./store.ts"
import type { RuntimeKind } from "./types.ts"

const RETRY_DELAYS = [15000, 30000, 60000, 120000, 300000]
type Link = { session: string | null; model: string; login: number }
type Job = { e: DeliveryEnvelope; controller: AbortController; preview: string; started: number; previewAt: number; done: Promise<void> }
function retryableFailure(err: unknown) {
  const message = err instanceof Error ? err.message : ""
  return (
    message === "请求受限或额度不足，请检查模型账户" ||
    message === "连接模型服务失败，请检查网络及服务地址" ||
    message.startsWith("模型服务暂时不可用（HTTP") ||
    /rate.?limit|too many requests|overloaded|temporarily unavailable/i.test(message)
  )
}
function rawPauseDetail(db: RoomStore, pause: { member?: string | null; detail?: string | null } | undefined) {
  const detail = pause?.detail ?? ""
  if (!pause?.member || !detail) return detail
  const name = db.get<{ name: string }>("SELECT name FROM members WHERE id=?", pause.member)?.name
  return name && detail.startsWith(name + " · ") ? detail.slice(name.length + 3) : detail
}
function retryPause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(Error("已停止"))
    const abort = () => {
      clearTimeout(timer)
      reject(Error("已停止"))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, Math.max(0, ms))
    signal.addEventListener("abort", abort, { once: true })
  })
}
function field(v: unknown, limit = 200, optional = false) {
  if (optional && (v === undefined || v === "")) return ""
  if (typeof v !== "string" || !v.trim() || v.length > limit) throw Error("内容为空或超过长度限制")
  return v.trim()
}
function directory(path: string) {
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw Error("请输入已存在的项目目录绝对路径")
  return realpathSync(path)
}
export class Workbench implements AgentAdapter {
  readonly runtime = "rooms"
  readonly service: RoomService
  readonly store: RoomStore
  readonly data: string
  readonly jobs = new Map<string, Job>()
  readonly execute: typeof runCli
  readonly tools: Record<string, string | undefined>
  readonly workspace: string
  readonly controls: Controls
  private readonly retryDelays: number[]
  private readonly persistentDelayMs: number
  private persistentTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private persistentDeadlineTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private operations = new Map<string, { signal: AbortController; done: Promise<unknown> }>()
  private closing = false
  private apiCache: { stamp: string; list: ApiProvider[] } | null = null
  private constructor(
    db: RoomStore,
    data: string,
    workspace: string,
    execute: typeof runCli,
    retryDelays: number[],
    persistentDelayMs = 1500,
  ) {
    this.controls = new Controls(db, data)
    this.data = data
    this.workspace = workspace
    this.store = db
    this.execute = execute
    this.retryDelays = retryDelays
    this.persistentDelayMs = Math.max(10, persistentDelayMs)
    configureAgents(join(data, "agents"))
    configureApis(this.apiProviders(), join(data, "api-sessions"))
    this.tools = Object.fromEntries(runtimeList().map((r) => [r, detect(r)]))
    this.service = new RoomService(db, this, {
      artifactsDir: join(data, "artifacts"),
      policy: { enforceBudget: true },
    })
  }
  static async open(
    data: string,
    workspace: string,
    execute = runCli,
    retryDelays = RETRY_DELAYS,
    options: { persistentDelayMs?: number } = {},
  ) {
    const db = await RoomStore.open(join(data, "workbench.sqlite"))
    db.exec(
      "CREATE TABLE IF NOT EXISTS links(member TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE, runtime TEXT NOT NULL, session TEXT, model TEXT NOT NULL, login INTEGER NOT NULL, UNIQUE(runtime,session)); CREATE TABLE IF NOT EXISTS projects(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, directory TEXT NOT NULL)",
    )
    initBlueprints(db)
    const staleFlowRuns = initFlow(db)
    initClarify(db)
    db.exec(`
      CREATE TABLE IF NOT EXISTS timeout_recovery(run TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE);
    `)
    const recoveryTrigger = db.get<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='clear_timeout_recovery'",
    )
    if (
      !recoveryTrigger?.sql ||
      !/WHEN\s+OLD\.state\s*=\s*'paused'\s+AND\s+NEW\.state\s*<>\s*'paused'/i.test(recoveryTrigger.sql)
    ) {
      db.transaction(() => {
        db.exec(`
          DROP TRIGGER IF EXISTS clear_timeout_recovery;
          CREATE TRIGGER clear_timeout_recovery AFTER UPDATE OF state ON runs
          WHEN OLD.state = 'paused' AND NEW.state <> 'paused'
          BEGIN DELETE FROM timeout_recovery WHERE run=NEW.id; END;
        `)
      })
    }
    for (const row of db.all<{ room: string; spec: string }>("SELECT room,spec FROM designs")) {
      try {
        const spec = JSON.parse(row.spec)
        const staffed = ensureStaffingSteps(spec, !!limits(db, row.room).reviewer)
        const refreshed = refreshAutoInstructions(spec)
        if (staffed || refreshed) db.run("UPDATE designs SET spec=? WHERE room=?", JSON.stringify(spec), row.room)
      } catch {}
    }
    const app = new Workbench(db, data, workspace, execute, retryDelays, options.persistentDelayMs)
    for (const row of db.all<{ room: string }>("SELECT room FROM designs")) {
      try {
        syncReviewer(app.service, row.room, !!limits(db, row.room).reviewer)
      } catch {}
    }
    const interrupted = db.all<{ id: string; room_id: string }>(
      "SELECT id,room_id FROM deliveries WHERE state IN ('queued','admitted','unknown')",
    )
    for (const row of interrupted) app.service.finishDelivery(row.id, "failed")
    recoverClarify(db)
    const staleFlowSet = new Set(staleFlowRuns)
    for (const roomId of new Set(interrupted.map((d) => d.room_id))) {
      const run = app.service.getActiveRun(roomId)
      const pause = run ? getRunPause(db, roomId, run.id) : undefined
      const persistentNotice =
        !!run?.persistent &&
        (staleFlowSet.has(run.id) || (!!pause && isPersistentTimerRecoverable(pause.kind, rawPauseDetail(db, pause))))
      if (run?.state === "running") {
        app.service.pauseRun(run.id)
        setRunPause(db, roomId, run.id, "restart", "应用重启后已暂停", "上次关闭时仍有未结束的请求，请检查工具里的会话和文件变更后再恢复。")
      }
      if (run) db.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
      if (persistentNotice) continue
      await app.service.sendMessage({
        roomId,
        senderKind: "system",
        text: "上次关闭时仍有未结束的请求。已停止自动协作，请检查工具里的会话和文件变更，再决定是否继续。",
      })
    }
    for (const runId of staleFlowRuns) {
      const row = db.get<{ id: string; room_id: string; persistent: number }>(
        "SELECT id,room_id,persistent FROM runs WHERE id=?",
        runId,
      )
      if (!row) continue
      setRunPause(
        db,
        row.room_id,
        row.id,
        "restart",
        "应用重启后已暂停",
        row.persistent
          ? "持续模式不会在重启后自动续跑；请检查工具会话、在途操作与文件变更后再手动恢复。"
          : "上次关闭时流程仍在运行，请检查工具里的会话和文件变更后再恢复。",
      )
      if (row.persistent)
        await app.service.sendMessage({
          roomId: row.room_id,
          senderKind: "system",
          text: "持续模式在应用重启后已暂停，请检查工具会话与文件变更后再手动恢复。",
        })
    }
    for (const row of db.all<{ id: string; room_id: string }>(
      "SELECT r.id,r.room_id FROM runs r JOIN flow_runs f ON f.run=r.id WHERE r.state='paused' AND r.persistent=1",
    )) {
      const run = app.service.getActiveRun(row.room_id)
      if (run?.id !== row.id) continue
      const pause = getRunPause(db, row.room_id, row.id)
      if (!pause || !isPersistentTimerRecoverable(pause.kind, rawPauseDetail(db, pause))) continue
      setRunPause(
        db,
        row.room_id,
        row.id,
        "restart",
        "应用重启后已暂停",
        "持续模式不会在自动退避等待期间跨重启续跑；请检查后手动恢复。",
      )
      db.run("DELETE FROM timeout_recovery WHERE run=?", row.id)
      await app.service.sendMessage({
        roomId: row.room_id,
        senderKind: "system",
        text: "持续模式在重启后不会继续等待自动重试或自动续跑，请检查工具会话与文件变更后手动恢复。",
      })
    }
    for (const row of db.all<{ id: string; room_id: string; persistent: number }>(
      "SELECT r.id,r.room_id,r.persistent FROM timeout_recovery t JOIN runs r ON t.run=r.id JOIN flow_runs f ON f.run=r.id WHERE r.state='paused'",
    )) {
      if (row.persistent) {
        const run = app.service.getActiveRun(row.room_id)
        const existing = getRunPause(db, row.room_id, row.id)
        const keepPause = !!existing && !isPersistentTimerRecoverable(existing.kind, rawPauseDetail(db, existing))
        if (!keepPause) {
          if (run?.id === row.id && run.state === "running") app.service.pauseRun(row.id)
          setRunPause(
            db,
            row.room_id,
            row.id,
            "restart",
            "应用重启后已暂停",
            "持续模式不会在重启后自动续跑；请检查工具会话、在途操作与文件变更后再手动恢复。",
          )
          await app.service.sendMessage({
            roomId: row.room_id,
            senderKind: "system",
            text: "持续模式在应用重启后已暂停，请检查工具会话与文件变更后再手动恢复。",
          })
        }
        db.run("DELETE FROM timeout_recovery WHERE run=?", row.id)
        continue
      }
      if (activeClarification(db, row.room_id)) continue
      try {
        const beforePause = getRunPause(db, row.room_id, row.id)
        app.service.resumeRun(row.id, "timeout-recovery")
        await pump(app.service, row.room_id)
        const current = app.service.getActiveRun(row.room_id)
        const afterPause = getRunPause(db, row.room_id, row.id)
        const stillOriginalPause =
          afterPause &&
          beforePause &&
          afterPause.kind === beforePause.kind &&
          afterPause.createdAt === beforePause.createdAt
        const progressed =
          current?.id === row.id && (current.state === "running" || current.state === "waiting_decision")
        if (progressed && (!afterPause || stillOriginalPause)) {
          clearRunPause(db, row.room_id, row.id)
          await app.service.sendMessage({
            roomId: row.room_id,
            senderKind: "system",
            text:
              "检测到上次因单轮超时暂停，已自动恢复流程并重试未完成的会话（单轮超时 " +
              (limits(db, row.room_id).timeout ?? 120) +
              " 分钟）。",
          })
        }
      } catch {
        const run = app.service.getActiveRun(row.room_id)
        if (run?.id === row.id && run.state === "running") app.service.pauseRun(row.id)
        db.run("DELETE FROM timeout_recovery WHERE run=?", row.id)
        setRunPause(db, row.room_id, row.id, "recovery_failed", "超时后自动恢复失败", "请检查流程和待决策事项后手动恢复。")
        await app.service.sendMessage({
          roomId: row.room_id,
          senderKind: "system",
          text: "超时后自动恢复失败，请检查流程和待决策事项，再手动恢复。",
        })
      }
    }
    if (!app.service.listRooms().length && !app.service.listArchivedRooms().length) {
      mkdirSync(workspace, { recursive: true })
      await app.create("协作大厅", workspace, [], "")
    }
    return app
  }
  private apiProviders(): ApiProvider[] {
    let stamp = ""
    try {
      const info = statSync(providersFile(this.data))
      stamp = info.mtimeMs + ":" + info.size
    } catch {}
    if (this.apiCache && this.apiCache.stamp === stamp) return this.apiCache.list
    const list = loadApiProviders(this.data)
    this.apiCache = { stamp, list }
    return list
  }
  private link(id: string) {
    return this.store.get<Link>("SELECT session,model,login FROM links WHERE member=?", id)!
  }
  private project(id: string) {
    return this.store.get<{ directory: string }>("SELECT directory FROM projects WHERE room=?", id)!.directory
  }
  private async create(name: string, path: string, team: RuntimeKind[], leader: string, login = false) {
    if (
      !Array.isArray(team) ||
      new Set(team).size !== team.length ||
      team.some((id) => !isRuntime(id)) ||
      (leader && !team.includes(leader as RuntimeKind))
    )
      throw Error("请检查成员与管理者选择")
    const cwd = directory(path)
    const room = await this.service.createRoom({ name })
    this.store.run("INSERT INTO projects VALUES(?,?)", room.id, cwd)
    for (const runtime of team) await this.add(room.id, { runtime, login: runtime === "deepseek-harness" && login })
    if (leader)
      await this.service.setManager(
        room.id,
        this.service.listMembers(room.id).find((m) => m.agent.runtime === leader)!.id,
      )
    return room.id
  }
  private async createRoster(p: Record<string, any>) {
    const name = field(p.name, 50)
    const cwd = directory(field(p.directory, 2048))
    const roster = p.roster,
      leader = p.leader
    if (
      !Array.isArray(roster) ||
      !roster.length ||
      roster.length > 11 ||
      !Number.isInteger(leader) ||
      leader < -1 ||
      leader >= roster.length
    )
      throw Error("请检查岗位数量和主策")
    if (p.lean)
      validateTree(
        leader,
        roster.map((m) => m.parent),
      )
    const names = new Set<string>()
    for (const m of roster) {
      if (!isRuntime(m.runtime)) throw Error("请选择有效的工具")
      const label = field(m.name, 48)
      if (names.has(label)) throw Error("成员名称不能重复")
      names.add(label)
      field(m.job, 40)
      field(m.duty, 600, true)
      validateSelection(m.runtime, field(m.model, 160, true), field(m.effort, 40, true))
    }
    const room = await this.service.createRoom({ name })
    this.store.run("INSERT INTO projects VALUES(?,?)", room.id, cwd)
    const members = []
    for (const m of roster) members.push(await this.add(room.id, { ...m, directory: cwd, session: "" }))
    if (p.lean) {
      this.store.run("INSERT INTO lean_rooms(room,share_diff) VALUES(?,?)", room.id, p.shareDiff === true ? 1 : 0)
      for (const [i, m] of roster.entries())
        this.store.run("UPDATE positions SET supervisor=? WHERE member=?", members[m.parent]?.id ?? null, members[i].id)
    }
    if (leader !== -1) await this.service.setManager(room.id, members[leader].id)
    return room.id
  }
  private async add(id: string, p: Record<string, any>) {
    const runtime = p.runtime as RuntimeKind
    if (!isRuntime(runtime)) throw Error("请选择有效的工具")
    const session = field(p.session, 160, true)
    const model = field(p.model, 160, true)
    const effort = field(p.effort, 40, true)
    const job = field(p.job, 40, true),
      duty = field(p.duty, 600, true)
    validateSelection(runtime, model, effort)
    const lean = this.service.lean(id)
    if (lean && (this.service.getActiveStage(id) || this.service.listMembers(id).length >= 11))
      throw Error("请在阶段外添加岗位，最多 10 位执行者")
    const supervisor = lean ? p.supervisor || this.service.getRoom(id).rootManagerMemberId : null
    if (supervisor && !this.service.listMembers(id).some((m) => m.id === supervisor)) throw Error("汇报对象不存在")
    if (session && !/^[a-z0-9][a-z0-9_-]+$/i.test(session)) throw Error("请检查会话 ID")
    if (session && this.store.get("SELECT member FROM links WHERE runtime=? AND session=?", runtime, session))
      throw Error("该会话已绑定，请使用独立会话")

    const cwd = directory(p.directory || this.project(id))
    const member = await this.service.addMember(
      id,
      { runtime, directory: cwd, sessionId: randomUUID() },
      { name: field(p.name, 48, true) || runtimeName(runtime) },
    )
    this.store.run(
      "INSERT INTO links VALUES (?,?,?,?,?)",
      member.id,
      runtime,
      session || null,
      model,
      p.login === true ? 1 : 0,
    )
    this.store.run(
      "INSERT INTO positions(member,job,duty,effort,supervisor) VALUES(?,?,?,?,?)",
      member.id,
      job,
      duty,
      effort,
      supervisor,
    )
    return member
  }
  private valid(e: DeliveryEnvelope) {
    if (this.closing) return false
    return !!this.store.get(
      "SELECT d.id FROM deliveries d JOIN members m ON d.member_id=m.id JOIN rooms r ON d.room_id=r.id WHERE d.id=? AND d.state IN ('queued','admitted','unknown') AND m.left_at IS NULL AND m.role_epoch=? AND r.archived_at IS NULL",
      e.deliveryId,
      e.member.roleEpoch,
    )
  }
  async deliver(e: DeliveryEnvelope): Promise<DeliveryReceipt> {
    if (!this.valid(e)) throw Error("投递已取消")
    const queue = [...this.jobs.values()].filter(
      (j) => j.e.member.id === e.member.id && !j.controller.signal.aborted,
    )
    if (queue.length >= 12) throw Error("队列已满")
    const job: Job = { e, controller: new AbortController(), preview: "", started: 0, previewAt: 0, done: Promise.resolve() }
    this.jobs.set(e.deliveryId, job)
    job.done = (queue.at(-1)?.done ?? Promise.resolve())
      .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
      .then(() => this.process(job))
      .catch(() => {
        this.service.finishDelivery(e.deliveryId, "failed")
      })
      .finally(async () => {
        this.jobs.delete(e.deliveryId)
        if (!this.closing && !job.controller.signal.aborted && (e.metadata.flow || !this.roomBusy(e.roomId))) {
          try {
            if (design(this.store, e.roomId)) await pump(this.service, e.roomId)
            else await advance(this.service, e.roomId)
          } catch {
            const flowRun = this.service.getActiveRun(e.roomId)
            if (flowRun?.state === "running" && design(this.store, e.roomId)) {
              this.service.pauseRun(flowRun.id)
              setRunPause(this.store, e.roomId, flowRun.id, "summary_failed", "汇总未能完成", "请检查任务证据后恢复协作。")
              if (flowRun.persistent) this.armPersistentRecovery(e.roomId, flowRun.id, "summary_failed")
            }
            await this.service
              .sendMessage({
                roomId: e.roomId,
                senderKind: "system",
                text: "汇总未能完成。请检查任务证据并恢复协作。",
              })
              .catch(() => {})
          }
        }
      })
    return { state: "admitted", externalMessageId: e.deliveryId }
  }
  private roomBusy(id: string) {
    return [...this.jobs.values()].some((j) => j.e.roomId === id && !j.controller.signal.aborted)
  }
  private async process(job: Job) {
    const { e, controller } = job
    const { member, deliveryId, roomId } = e
    const runtime = member.agent.runtime
    const s = this.service
    if (!this.valid(e) || controller.signal.aborted) {
      s.finishDelivery(deliveryId, "cancelled")
      return
    }
    const link = this.link(member.id)
    job.started = Date.now()
    let received = false
    const lean = s.lean(roomId)
    const clarifyId = typeof e.metadata.clarify === "string" ? e.metadata.clarify : ""
    const clarifyRecord = clarifyId ? getClarification(this.store, clarifyId) : undefined
    const purpose = clarifyId ? "clarify" : String(e.metadata.purpose ?? (lean && taskFor(s, e) ? "execute" : "chat"))
    const briefOnly = purpose === "brief" || purpose === "digest" || purpose === "clarify"
    const flowId = e.metadata.flow ? String(e.metadata.flow) : ""
    const rules = limits(this.store, roomId)
    const access = rules.seats[member.id]?.access ?? "native"
    const state = flowId ? this.controls.record(roomId) : undefined
    const isolated = state?.run === flowId ? state.isolation?.dirs[member.id] : undefined
    const restricted = runtime !== "codex" && access !== "native"
    const localOnly = !!flowId && !!rules.localOnly
    const flowDesign = design(this.store, roomId)
    const simple = e.metadata.simple === true
    const routeChat =
      !!flowDesign && !simple && !e.metadata.flow && !clarifyId && !s.getActiveRun(roomId) && isFlowManager(this.store, roomId, member.id)
    const mcp = rules.seats[member.id]?.mcp ?? []
    const separate = (!!isolated || restricted) && !briefOnly
    const persistent = !!isolated && !restricted && !briefOnly
    const storageKey = flowId || "direct-" + roomId
    const idx = Number(e.metadata.index)
    const tree = isolated && state?.syncCode && !briefOnly ? state.isolation : undefined
    const cwd = briefOnly ? join(this.data, "briefs", member.id) : isolated || member.agent.directory!
    const stored = persistent
      ? this.store.get<{ session: string; cwd: string }>(
          "SELECT session,cwd FROM control_seats WHERE member=?",
          member.id,
        )
      : undefined
    const freshFlow = !!flowId
    const session = freshFlow
      ? undefined
      : persistent
        ? stored?.cwd === cwd
          ? stored.session
          : undefined
        : separate
          ? this.store.get<{ session: string }>(
              "SELECT session FROM control_sessions WHERE run=? AND member=?",
              storageKey,
              member.id,
            )?.session
          : link.session
    const valid = () => this.valid(e) && !controller.signal.aborted
    let base: Baseline | null = null
    try {
      if (clarifyId && (!clarifyRecord || clarifyRecord.status !== "summary")) {
        s.finishDelivery(deliveryId, "cancelled")
        return
      }
      if (flowId && rules.isolated && !isolated) throw Error("隔离目录缺失，已阻止在原目录执行")
      if (restricted && access === "workspace-write" && !isolated && !briefOnly)
        throw Error("可写权限仅限隔离工作树中的流程任务")
      if (tree) {
        const spec = design(this.store, roomId)!.spec
        const upstream = ancestors(spec, idx)
        const versions: { member: string; idx: number }[] = []
        for (const result of this.store.all<{ idx: number; member: string }>(
          "SELECT idx,member FROM flow_results WHERE run=? ORDER BY idx",
          flowId,
        )) {
          if (upstream.has(result.idx) && spec.steps[result.idx].kind !== "summary") versions.push(result)
        }
        if (versions.length) await syncIsolation(tree, member.id, versions)
        if (!valid()) return
      }
      if (briefOnly) mkdirSync(cwd, { recursive: true })
      if (purpose === "execute") base = await captureBaseline(cwd)
      if (!valid()) return
      if (flowId) this.controls.reserve(roomId, flowId, member.id, deliveryId, Number(e.metadata.index))
      this.store.run(
        "INSERT INTO turn_stats(delivery,member,stage,purpose) VALUES(?,?,?,?)",
        deliveryId,
        member.id,
        s.getActiveStage(roomId)?.id ?? null,
        purpose,
      )
      const request: Parameters<typeof this.execute>[0] = {
        localOnly,
        watchDirectives: routeChat && runtime === "codex",
        timeoutMs: (rules.timeout ?? 120) * 60 * 1000,
        mcp,
        access,
        scratch: restricted
          ? join(this.data, "restricted", storageKey, member.id, briefOnly ? "summary" : runtime)
          : undefined,
        isolated: !!isolated,
        runtime,
        cwd,
        briefOnly,
        previousUsage:
          briefOnly || separate
            ? undefined
            : this.store.get<Usage>("SELECT input,output,cached FROM usage_base WHERE member=?", member.id),
        effort: position(s, member.id).effort,
        session: briefOnly ? undefined : session || undefined,
        login: !!link.login,
        model: link.model,
        prompt: clarifyId
          ? clarifySummaryPrompt(clarifyRecord!)
          : simple
            ? soloPrompt(s, e, cwd)
            : e.metadata.flow
              ? (isolated
                  ? "本轮在独立工作树中，只操作当前工作目录。禁止提交、切换分支或操作其他工作树。请以当前工作树和所附交付材料为准。\n"
                  : "") + flowPrompt(s, e)
              : flowDesign
            ? (routeChat
                ? "你是本团队的主策。你只负责路由和管理，不亲自执行任务。\n" +
                  "收到消息后，请在第一段回复里直接输出管理指令，并立即结束本轮：禁止调用任何工具或子代理，禁止修改任何文件，禁止自己把任务做完。\n" +
                  "当用户提出实际修改、实现、修复、优化、验证、继续开发等任务时，你必须输出 START 启动流程，把工作分给下属执行。只有用户明确只问问题、或明确只要你自己做时才直接回答，不输出 START。\n" +
                  "如果用户本轮派发的任务不够详细，或存在会显著改变成果、范围、成本或不可逆操作的重大歧义，而无法从现有上下文确定，请不要输出 START，改为只输出一行 ASK 指令：ASK {\"questions\":[{\"id\":\"q1\",\"question\":\"问题\",\"why\":\"为什么需要确认\",\"options\":[{\"label\":\"选项A\",\"detail\":\"说明\"},{\"label\":\"选项B\",\"detail\":\"说明\"}]}]}（1-3 道单选，每题 2-4 个选项；用户可选或自己填写）。用户回答后工作台会请你复述并让用户确认，确认前不会启动。不要问能从项目或上下文确定的问题，不要每次任务都提问。\n" +
                  "管理指令需单独占一行：\n" +
                  'STAFF {"name":"岗位名","duty":"职责","reason":"原因","count":1}\n' +
                  'WORKSPACE {"directory":"新的绝对路径"}\n' +
                  'WORKFLOW {"steps":[{"name":"步骤名","kind":"plan|work|summary|gate","roles":["岗位名"],"instruction":"指令","input":"goal|previous|all"}]}\n' +
                  'START {"goal":"本轮要交付的目标"}\n' +
                  "用户要求新增 N 个执行者时，用 count=N 或逐行 STAFF 一次性创建齐；STAFF 会立即新增岗位和独立会话并加入执行步骤（默认沿用你的工具、模型和强度，可用 runtime/model/effort 指定）。WORKSPACE 会立即切换整个房间的项目目录，仅在用户明确要求时使用。用户要求优化或调整工作流程时使用 WORKFLOW：会替换整个工作流程步骤，roles 填当前岗位名称，人工节点 roles 留空，至少保留一个模型步骤。START 会立即启动一轮完整流程，由你在规划步骤里给每个下属写 TASK 分工，下属并行执行；START 的 goal 要写清用户要求与验收标准。\n" +
                  e.text
                : "请仅回答当前消息，不触发其他会话。\n" + e.text)
            : buildPrompt(s, e),
        signal: controller.signal,
        preview: (t) => {
          const marker = t.search(/(?:^|\n)ROOMS\//)
          job.preview = marker >= 0 ? t.slice(0, marker) : t
          job.previewAt = Date.now()
        },
      }
      let result: Awaited<ReturnType<typeof runCli>>
      for (let attempt = 0; ; attempt++) {
        try {
          result = await this.execute(request)
          break
        } catch (err) {
          const delay = this.retryDelays[attempt]
          const retryable = retryableFailure(err) && !String(runtime).startsWith("api-")
          if (delay === undefined || !retryable || controller.signal.aborted || !this.valid(e)) throw err
          job.preview =
            "请求受限，等待自动重试 " +
            (attempt + 1) +
            " / " +
            this.retryDelays.length +
            "（" +
            Math.max(1, Math.round(delay / 1000)) +
            " 秒后）…"
          job.previewAt = Date.now()
          await retryPause(delay, controller.signal)
          if (!this.valid(e)) throw Error("投递已取消")
        }
      }
      if (!this.valid(e) || controller.signal.aborted) return
      const u = result.usage,
        total = result.usageTotal
      if (u)
        this.store.run(
          "UPDATE turn_stats SET input=?,output=?,cached=? WHERE delivery=?",
          u.input,
          u.output,
          u.cached,
          deliveryId,
        )
      if (separate && result.session && !freshFlow) {
        if (persistent)
          this.store.run(
            "INSERT OR REPLACE INTO control_seats(member,session,cwd) VALUES(?,?,?)",
            member.id,
            result.session,
            cwd,
          )
        else this.store.run("INSERT OR REPLACE INTO control_sessions VALUES(?,?,?)", storageKey, member.id, result.session)
      }
      if (!briefOnly && !separate && !freshFlow) {
        if (!link.session) this.store.run("UPDATE links SET session=? WHERE member=?", result.session, member.id)
        if (total)
          this.store.run(
            "INSERT OR REPLACE INTO usage_base VALUES(?,?,?,?)",
            member.id,
            total.input,
            total.output,
            total.cached,
          )
        else this.store.run("DELETE FROM usage_base WHERE member=?", member.id)
      }
      received = true
      const flowRunForCapture = e.metadata.flow ? s.getActiveRun(roomId) : undefined
      const stalePersistentResult = !!(flowRunForCapture?.persistent && flowRunForCapture.state !== "running")
      if (
        tree &&
        !stalePersistentResult &&
        !(e.metadata.purpose === "plan" && /^(?:\*{1,2})?\s*BLOCKED\b/i.test(result.text.trim()))
      )
        await captureIsolation(tree, member.id, idx)
      if (!valid()) return
      if (clarifyId) {
        const done = completeClarifySummary(this.store, clarifyId, result.text)
        if (done?.status === "confirm")
          await s.sendMessage({
            roomId,
            senderKind: "system",
            text: "主策已复述本轮需求，请在上方卡片审核确认；确认后才会开始执行。",
          })
      } else if (simple) {
        const reply = result.text.trim()
        if (reply)
          await s.sendMessage({
            roomId,
            senderMemberId: member.id,
            senderKind: "member",
            kind: "reply",
            parentMessageId: String(e.metadata.messageId),
            text: reply,
          })
      } else if (e.metadata.flow) await flowReply(s, e, result.text, base, valid, cwd)
      else if (flowDesign)
        await designChatReply(
          s,
          e,
          result.text,
          valid,
          (path) => this.changeDirectory(roomId, path, deliveryId),
          (goal) => this.startFlowFromChat(roomId, goal),
        )
      else await acceptReply(s, e, result.text, base, valid)
      if (s.finishDelivery(deliveryId, "delivered") && member.role === "manager" && !this.closing)
        await s.scheduleReconcile(roomId, "manager_idle")
    } catch (err) {
      if (!this.valid(e) || controller.signal.aborted) return
      s.finishDelivery(deliveryId, "failed")
      const detail =
        err instanceof Error && !("code" in err)
          ? err.message
          : received
            ? "回写房间时发生错误，请检查当前任务"
            : "请检查会话是否已绑定或项目目录是否可用"
      if (clarifyId) {
        failClarifySummary(this.store, clarifyId, detail)
        await s.sendMessage({
          roomId,
          senderKind: "system",
          text: "整理需求复述失败：" + clip(detail, 160) + "。请在上方卡片重试或修改答案。",
        })
        return
      }
      await s.sendMessage({
        roomId,
        senderKind: "system",
        text: member.name + " 本轮失败 · " + detail + "。可定向通知该成员重试。",
      })
      if (e.metadata.flow) {
        const run = s.getActiveRun(roomId)
        if (!received && purpose === "execute" && rules.retries && run?.state === "running") {
          const attempts = this.store.get<{ n: number }>(
            "SELECT count(*) n FROM control_calls WHERE run=? AND member=? AND idx=?",
            flowId,
            member.id,
            Number(e.metadata.index),
          )!.n
          if (
            attempts > 0 &&
            attempts <= rules.retries &&
            this.store.get("SELECT 1 FROM control_calls WHERE delivery=?", deliveryId)
          ) {
            await s.sendMessage({
              roomId,
              senderKind: "system",
              text: member.name + " 将重试 · " + attempts + " / " + rules.retries,
            })
            return
          }
        }
        const timeout = err instanceof TurnTimeoutError
        if (run?.id !== flowId) return
        const budgetFailure = /已达本轮或会话调用上限|已达 Token 或费用预算|已设置费用预算|存在用量未知的调用|无法核算预算/.test(
          detail,
        )
        const pauseKind = timeout ? "timeout" : budgetFailure ? "budget" : "call_failed"
        const pauseTitle = timeout ? "单轮等待超时" : pauseKind === "budget" ? "已达到运行预算" : "岗位调用失败"
        const recoverable = run.persistent && isPersistentTimerRecoverable(pauseKind, detail)
        const wasRunning = run.state === "running"
        let retry = false
        let overridden = false
        const pauseExtra = {
          member: member.id,
          step: Number.isInteger(Number(e.metadata.index)) ? Number(e.metadata.index) : null,
        }
        if (wasRunning) {
          this.store.transaction(() => {
            s.pauseRun(run.id)
            if (timeout) this.store.run("INSERT INTO timeout_recovery(run) VALUES(?)", run.id)
            setRunPause(s.store, roomId, run.id, pauseKind, pauseTitle, member.name + " · " + detail, pauseExtra)
          })
          retry = recoverable
        } else {
          const existing = getRunPause(s.store, roomId, run.id)
          const pausedByTimeout = existing?.kind === "timeout"
          if (!timeout && !pausedByTimeout) this.store.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
          if (run.persistent) {
            const timerPending = this.persistentTimers.has(roomId)
            const timerPause = existing && ["timeout", "call_failed", "summary_failed"].includes(existing.kind)
            if (timerPause && !recoverable) {
              this.clearPersistentTimer(roomId)
              this.store.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
              setRunPause(s.store, roomId, run.id, pauseKind, pauseTitle, member.name + " · " + detail, pauseExtra)
              overridden = true
            } else if (timerPause && recoverable && timerPending) {
              retry = true
            }
          }
        }
        if (retry && wasRunning) this.armPersistentRecovery(roomId, run.id, pauseKind)
        await s.sendMessage({
          roomId,
          senderKind: "system",
          text: retry
            ? "流程遇到可恢复错误，持续模式将自动退避重试；已保存的结果不会重跑，恢复后会重试未完成的会话。"
            : overridden
              ? "持续模式遇到需要你处理的错误，已暂停且不会自动恢复；请检查连接、额度或配置后手动恢复；已保存的结果不会重跑。"
              : run.persistent
                ? "流程已暂停，请检查连接后恢复。已保存的结果不会重跑，恢复后会重试未完成的会话。"
                : "流程已暂停，请检查连接后恢复。已成功的并行会话不会重跑。",
        })
        return
      }
      const task = s
        .listTasks(roomId)
        .find((t) => t.assignedToMemberId === member.id && t.state === "assigned" && t.chainId === e.metadata.chainId)
      if (purpose === "digest") {
        const run = s.getActiveRun(roomId)
        if (run?.state === "running") s.pauseRun(run.id)
        await s.sendMessage({
          roomId,
          senderKind: "system",
          text: "组内汇总失败，已暂停。解决连接问题后点恢复即可重试。",
        })
      }
      if (task) {
        this.store.run(
          "UPDATE tasks SET state='blocked', updated_at=? WHERE id=? AND state='assigned'",
          Date.now(),
          task.id,
        )
        s.pauseRun(task.runId)
        await s.sendMessage({
          roomId,
          senderKind: "system",
          text: "执行者启动失败，已暂停自动协作。请检查模型与登录，恢复后在任务页联系该执行者重试。",
        })
      }
    } finally {
      releaseBaseline(base)
      s.finishDelivery(deliveryId, "cancelled")
    }
  }
  private stop(roomId?: string, member?: string) {
    if (roomId) {
      this.clearPersistentTimer(roomId)
      this.clearPersistentDeadline(roomId)
    } else this.clearPersistentTimers()
    const clarifyIds = new Set<string>()
    for (const job of this.jobs.values()) {
      const { e } = job
      if ((!roomId || roomId === e.roomId) && (!member || member === e.member.id)) {
        if (typeof e.metadata.clarify === "string") clarifyIds.add(e.metadata.clarify)
        this.service.finishDelivery(e.deliveryId, "cancelled")
        job.controller.abort()
      }
    }
    for (const id of clarifyIds) failClarifySummary(this.store, id, "已停止生成需求复述")
  }
  private clearPersistentTimer(roomId: string) {
    const timer = this.persistentTimers.get(roomId)
    if (!timer) return
    clearTimeout(timer)
    this.persistentTimers.delete(roomId)
  }
  private clearPersistentTimers() {
    for (const timer of this.persistentTimers.values()) clearTimeout(timer)
    this.persistentTimers.clear()
    this.clearPersistentDeadlines()
  }
  private clearPersistentDeadline(roomId: string) {
    const timer = this.persistentDeadlineTimers.get(roomId)
    if (!timer) return
    clearTimeout(timer)
    this.persistentDeadlineTimers.delete(roomId)
  }
  private clearPersistentDeadlines() {
    for (const timer of this.persistentDeadlineTimers.values()) clearTimeout(timer)
    this.persistentDeadlineTimers.clear()
  }
  private armPersistentDeadline(roomId: string) {
    this.clearPersistentDeadline(roomId)
    if (this.closing) return
    const run = this.service.getActiveRun(roomId)
    if (!run?.persistent || !run.persistentDeadlineAt) return
    if (run.state !== "running" && run.state !== "waiting_decision") return
    const timer = setTimeout(
      () => {
        if (this.persistentDeadlineTimers.get(roomId) === timer) this.persistentDeadlineTimers.delete(roomId)
        void this.handlePersistentDeadline(roomId, run.id).catch(() => {})
      },
      Math.max(10, run.persistentDeadlineAt - Date.now()),
    )
    this.persistentDeadlineTimers.set(roomId, timer)
  }
  private async handlePersistentDeadline(roomId: string, runId: string) {
    if (this.closing) return
    const run = this.service.getActiveRun(roomId)
    if (!run || run.id !== runId || !run.persistent) return
    if (run.state === "completed" || run.state === "cancelled") return
    if (!run.persistentDeadlineAt || Date.now() < run.persistentDeadlineAt) {
      if (run.state === "running" || run.state === "waiting_decision") this.armPersistentDeadline(roomId)
      return
    }
    const existing = getRunPause(this.store, roomId, runId)
    if (run.state === "paused" && existing?.kind === "persistent_limit" && existing.title.includes("最长运行时间")) {
      this.store.run("DELETE FROM timeout_recovery WHERE run=?", runId)
      return
    }
    const hadJobs = [...this.jobs.values()].some((job) => job.e.roomId === roomId)
    this.clearPersistentTimer(roomId)
    this.stop(roomId)
    const current = this.service.getActiveRun(roomId)
    if (!current || current.id !== runId) return
    if (current.state === "running" || current.state === "waiting_decision") this.service.pauseRun(runId)
    this.store.run("DELETE FROM timeout_recovery WHERE run=?", runId)
    const cancelled = run.state === "running" || hadJobs
    setRunPause(
      this.store,
      roomId,
      runId,
      "persistent_limit",
      "持续模式已达最长运行时间",
      cancelled
        ? "已达到持续模式的安全运行窗口，正在进行的调用已取消。请检查项目后在房间菜单取消本轮流程，再重新启动新流程。"
        : "已达到持续模式的安全运行窗口；到期后不能直接恢复，请取消本轮流程后重新启动新流程。",
    )
    await this.service
      .sendMessage({
        roomId,
        senderKind: "system",
        text: cancelled
          ? "持续模式已达到最长运行时间，已暂停并取消在途调用。请取消本轮流程后重新启动新流程。"
          : "持续模式已达到最长运行时间，已暂停；请取消本轮流程后重新启动新流程。",
      })
      .catch(() => {})
  }
  private persistentPauseToken(roomId: string, runId: string, pauseKind: string) {
    const pause = getRunPause(this.store, roomId, runId)
    if (!pause || pause.kind !== pauseKind) return ""
    return [pause.kind, pause.createdAt, pause.member ?? "", pause.detail ?? ""].join("\u0000")
  }
  private armPersistentRecovery(roomId: string, runId: string, pauseKind: string) {
    if (this.closing) return
    this.clearPersistentTimer(roomId)
    const run = this.service.getActiveRun(roomId)
    if (!run || run.id !== runId || !run.persistent || run.state !== "paused") return
    const pauseToken = this.persistentPauseToken(roomId, runId, pauseKind)
    if (!pauseToken) return
    const recoveries = Number(run.persistentRecoveries ?? 0)
    const delay = Math.min(30000, this.persistentDelayMs * 2 ** Math.min(4, recoveries))
    const timer = setTimeout(() => {
      if (this.persistentTimers.get(roomId) === timer) this.persistentTimers.delete(roomId)
      void this.runPersistentRecovery(roomId, runId, pauseKind, pauseToken).catch(() => {})
    }, delay)
    this.persistentTimers.set(roomId, timer)
  }
  private async runPersistentRecovery(roomId: string, runId: string, pauseKind: string, pauseToken: string) {
    if (this.closing) return
    const run = this.service.getActiveRun(roomId)
    if (!run || run.id !== runId || !run.persistent || run.state !== "paused") return
    if (this.service.getRoom(roomId).archivedAt) return
    const pause = getRunPause(this.store, roomId, runId)
    if (!pause || pause.kind !== pauseKind || this.persistentPauseToken(roomId, runId, pauseKind) !== pauseToken) return
    if (activeClarification(this.store, roomId)) return
    if (run.persistentDeadlineAt && Date.now() >= run.persistentDeadlineAt) {
      await this.handlePersistentDeadline(roomId, runId)
      return
    }
    if (this.roomBusy(roomId) || this.operations.size) {
      this.armPersistentRecovery(roomId, runId, pauseKind)
      return
    }
    const stamp = await persistentWorldStamp(this.store, roomId, this.data)
    if (this.closing) return
    const current = this.service.getActiveRun(roomId)
    const currentPause = getRunPause(this.store, roomId, runId)
    if (
      !current ||
      current.id !== runId ||
      !current.persistent ||
      current.state !== "paused" ||
      !currentPause ||
      currentPause.kind !== pauseKind ||
      this.persistentPauseToken(roomId, runId, pauseKind) !== pauseToken
    )
      return
    if (current.persistentDeadlineAt && Date.now() >= current.persistentDeadlineAt) {
      await this.handlePersistentDeadline(roomId, runId)
      return
    }
    if (this.roomBusy(roomId) || this.operations.size) {
      this.armPersistentRecovery(roomId, runId, pauseKind)
      return
    }
    const signal = pauseKind === "timeout" ? "timeout" : pauseKind
    const attempt = stamp ? recordPersistentAttempt(this.store, runId, signal, stamp) : { count: 0, stop: false }
    if (attempt.stop) {
      this.store.run("DELETE FROM timeout_recovery WHERE run=?", runId)
      setRunPause(
        this.store,
        roomId,
        runId,
        "persistent_stalled",
        "持续模式已暂停：连续无进展",
        `连续 ${attempt.count} 次在「${persistentSignalLabel(signal)}」上未检测到项目文件变化或有效进展，已暂停等待你检查。`,
        { member: pause.member ?? null, step: pause.step ?? null },
      )
      await this.service
        .sendMessage({
          roomId,
          senderKind: "system",
          text: `持续模式已暂停：连续 ${attempt.count} 次无进展（${persistentSignalLabel(signal)}）。请检查项目与模型输出后手动恢复。`,
        })
        .catch(() => {})
      return
    }
    const currentRecoveries = Number(
      this.store.get<{ n: number }>("SELECT persistent_recoveries n FROM runs WHERE id=?", runId)?.n ?? 0,
    )
    if (currentRecoveries >= PERSISTENT_MAX_RECOVERIES) {
      this.store.run("DELETE FROM timeout_recovery WHERE run=?", runId)
      setRunPause(
        this.store,
        roomId,
        runId,
        "persistent_limit",
        "持续模式已暂停：需要你决定是否继续",
        `本轮已自动恢复 ${PERSISTENT_MAX_RECOVERIES} 次仍在继续失败，已暂停等待你决定。`,
        { member: pause.member ?? null, step: pause.step ?? null },
      )
      await this.service
        .sendMessage({
          roomId,
          senderKind: "system",
          text: `持续模式已自动恢复 ${PERSISTENT_MAX_RECOVERIES} 次，仍在继续失败，已暂停等待你决定。`,
        })
        .catch(() => {})
      return
    }
    try {
      this.service.resumeRun(runId, "persistent")
      clearRunPause(this.store, roomId, runId)
    } catch (err) {
      this.store.run("DELETE FROM timeout_recovery WHERE run=?", runId)
      setRunPause(
        this.store,
        roomId,
        runId,
        "persistent_stalled",
        "持续模式自动恢复失败",
        err instanceof Error ? err.message : "请检查后手动恢复。",
        { member: pause.member ?? null, step: pause.step ?? null },
      )
      return
    }
    const recoveries = incrementPersistentRecovery(this.store, runId)
    this.armPersistentDeadline(roomId)
    await this.service
      .sendMessage({
        roomId,
        senderKind: "system",
        text: `持续模式：自动恢复「${persistentSignalLabel(signal)}」（第 ${recoveries}/${PERSISTENT_MAX_RECOVERIES} 次自动恢复），继续未完成的步骤。`,
      })
      .catch(() => {})
    if (design(this.store, roomId)) {
      try {
        await pump(this.service, roomId)
      } catch (err) {
        const after = this.service.getActiveRun(roomId)
        if (after?.id === runId && after.state === "running") {
          this.service.pauseRun(runId)
          this.store.run("DELETE FROM timeout_recovery WHERE run=?", runId)
          setRunPause(
            this.store,
            roomId,
            runId,
            "persistent_stalled",
            "持续模式自动恢复失败",
            err instanceof Error ? err.message : "请检查后手动恢复。",
            { member: pause.member ?? null, step: pause.step ?? null },
          )
          await this.service
            .sendMessage({
              roomId,
              senderKind: "system",
              text: "持续模式自动恢复后继续调度失败，已暂停，请检查后手动恢复。",
            })
            .catch(() => {})
        }
      }
    }
  }
  updateBusy() {
    return !!(
      this.closing ||
      this.jobs.size ||
      this.operations.size ||
      this.store.get("SELECT 1 FROM runs WHERE state='running' LIMIT 1") ||
      this.store.get("SELECT 1 FROM deliveries WHERE state IN ('queued','admitted','unknown') LIMIT 1")
    )
  }
  async close() {
    this.closing = true
    const pendingRetryRooms = [...this.persistentTimers.keys()]
    this.clearPersistentTimers()
    for (const roomId of pendingRetryRooms) {
      const run = this.service.getActiveRun(roomId)
      if (!run?.persistent || run.state !== "paused") continue
      const pause = getRunPause(this.store, roomId, run.id)
      if (pause && isPersistentTimerRecoverable(pause.kind, rawPauseDetail(this.store, pause))) {
        setRunPause(
          this.store,
          roomId,
          run.id,
          "restart",
          "应用重启后已暂停",
          "持续模式不会在自动退避等待期间跨重启续跑；请检查后手动恢复。",
        )
        this.store.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
        await this.service
          .sendMessage({
            roomId,
            senderKind: "system",
            text: "持续模式在应用重启后已暂停，请检查工具会话与文件变更后再手动恢复。",
          })
          .catch(() => {})
      }
    }
    for (const op of this.operations.values()) op.signal.abort()
    await Promise.allSettled([...this.operations.values()].map((x) => x.done))
    for (const id of new Set([...this.jobs.values()].map((job) => job.e.roomId))) {
      const run = this.service.getActiveRun(id)
      if (run?.state === "running") {
        this.service.pauseRun(run.id)
        setRunPause(
          this.store,
          id,
          run.id,
          "restart",
          "应用重启后已暂停",
          run.persistent
            ? "持续模式不会在重启后自动续跑；请检查工具会话、在途操作与文件变更后再手动恢复。"
            : "上次关闭时流程仍在运行，请检查工具里的会话和文件变更后再恢复。",
        )
      }
      if (run) this.store.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
    }
    this.stop()
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done))
    this.service.dispose()
    this.store.close()
  }
  private reviewed(stage: string, createdAt: number) {
    return !!this.store.get(
      "SELECT 1 FROM turn_stats t JOIN deliveries d ON d.id=t.delivery WHERE t.purpose='brief' AND t.stage=? AND d.state='delivered' AND d.created_at>=?",
      stage,
      createdAt,
    )
  }
  snapshot(selected?: string) {
    const s = this.service
    const pending = s.listPendingDecisions()
    const counts = new Map(
      this.store.all<{ room_id: string; n: number }>(
        "SELECT room_id, COUNT(*) n FROM members WHERE left_at IS NULL GROUP BY room_id",
      ).map((row) => [row.room_id, row.n]),
    )
    const pendingCounts = new Map<string, number>()
    for (const row of this.store.all<{ room_id: string }>(
      "SELECT DISTINCT room_id FROM runs JOIN flow_runs ON flow_runs.run=runs.id WHERE state='waiting_decision'",
    )) pendingCounts.set(row.room_id, 1)
    for (const row of this.store.all<{ room: string }>(
      "SELECT DISTINCT room FROM clarifications WHERE status IN ('ask','summary','confirm','summary_failed')",
    )) pendingCounts.set(row.room, (pendingCounts.get(row.room) ?? 0) + 1)
    for (const d of pending) pendingCounts.set(d.roomId, (pendingCounts.get(d.roomId) ?? 0) + 1)
    const activeRooms = new Set(
      [...this.jobs.values()].filter((job) => !job.controller.signal.aborted).map((job) => job.e.roomId),
    )
    const rooms = [...s.listRooms(), ...s.listArchivedRooms()].map((r) => ({
      ...r,
      pending: pendingCounts.get(r.id) ?? 0,
      active: activeRooms.has(r.id),
      count: counts.get(r.id) ?? 0,
    }))
    const id = rooms.find((r) => r.id === selected)?.id ?? rooms[0]?.id
    const card = pending.find((d) => d.roomId === id && d.category === "stage_acceptance")
    const reviewed = card && this.reviewed(card.stageId!, card.createdAt) ? card.id : null
    const tools = runtimeList().map((runtime) => {
      const api = apiRuntimeInfo(runtime)
      const detected = detect(runtime) || null
      this.tools[runtime] = detected || undefined
      return {
        runtime,
        name: runtimeName(runtime),
        path: api ? "内置 API 客户端 · " + api.protocolName : detected,
        restricted: restrictedSupported(runtime),
        mcp: availableMcp(runtime),
        ...(api ? { api: true } : {}),
        ...selectionOptions(runtime),
      }
    })
    const jobs = [...this.jobs.values()]
      .filter((j) => j.e.roomId === id && !j.controller.signal.aborted)
      .map((j) => ({
        id: j.e.deliveryId,
        member: j.e.member.id,
        started: j.started,
        preview: j.preview,
        updatedAt: j.previewAt || j.started || 0,
      }))
    const members = s.listMembers(id, true).map((m) => ({ ...m, ...this.link(m.id), ...position(s, m.id) }))
    const run = s.getActiveRun(id) ?? null
    const clarification = activeClarification(this.store, id) ?? null
    return {
      tools,
      api: { providers: this.apiProviders().map(publicProvider) },
      rooms,
      activeJobs:
        [...this.jobs.values()].filter((job) => !job.controller.signal.aborted).length + this.operations.size,
      workspace: this.workspace,
      detail: {
        ...s.getRoomState(id),
        run,
        room: s.getRoom(id),
        directory: this.project(id),
        closed: !run && !!this.store.get("SELECT 1 FROM runs WHERE room_id=? LIMIT 1", id),
        flow: flowState(s, id),
        controls: this.controls.snapshot(id),
        lean: s.lean(id),
        shareDiff: !!this.store.get("SELECT 1 FROM lean_rooms WHERE room=? AND share_diff=1", id),
        reviewed,
        stats: stats(s, id),
        jobs,
        members,
        artifacts: s.listArtifacts(id),
        clarification,
        pause: run ? getRunPause(this.store, id, run.id) ?? null : null,
        reports: s.listTasks(id).flatMap((t) =>
          s.listReports(t.id).map((r) => ({
            ...r,
            ...this.store.get("SELECT summary,checks,risks,artifact FROM work_details WHERE report=?", r.id),
          })),
        ),
      },
    }
  }
  async action(p: Record<string, any>) {
    if (this.closing) throw Error("工作台正在关闭")
    const key = p.room
    if (p.op === "stopCheck") {
      this.operations.get(key)?.signal.abort()
      return this.snapshot(key)
    }
    if (p.op !== "state" && this.operations.has(key)) throw Error("该房间正在处理请求")
    if (
      ![
        "startFlow",
        "confirmFlow",
        "checkProject",
        "cleanTrees",
        "restoreTrees",
        "keepTrees",
        "generateWorkflow",
        "apiFetchModels",
        "submitClarification",
        "retryClarification",
        "reviseClarification",
        "approveClarification",
        "cancelClarification",
        "recallMessage",
      ].includes(p.op)
    )
      return this.perform(p)
    const signal = new AbortController()
    const done = Promise.resolve().then(() => this.perform(p, signal.signal))
    this.operations.set(key, { done, signal })
    let result: unknown
    try {
      result = await done
    } finally {
      this.operations.delete(key)
    }
    return p.op === "generateWorkflow" || p.op === "apiFetchModels" ? (result as Record<string, unknown>) : this.snapshot(key)
  }
  private browseDirectory(input: string) {
    if (input.length > 2048) throw Error("路径过长")
    let current = input && isAbsolute(input) ? resolve(input) : this.workspace
    try {
      while (!(existsSync(current) && statSync(current).isDirectory())) {
        const parent = dirname(current)
        if (parent === current) break
        current = parent
      }
    } catch {}
    if (!existsSync(current) || !statSync(current).isDirectory()) current = this.workspace
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      throw Error("无法读取此目录，请检查访问权限")
    }
    const dirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: join(current, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }))
    const parentPath = dirname(current)
    const drives =
      process.platform === "win32"
        ? "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
            .split("")
            .filter((letter) => existsSync(letter + ":\\"))
            .map((letter) => ({ name: letter + ":\\", path: letter + ":\\" }))
        : [{ name: "/", path: "/" }]
    return {
      path: current,
      parent: parentPath && parentPath !== current ? parentPath : null,
      dirs: dirs.slice(0, 500),
      hidden: Math.max(0, dirs.length - 500),
      drives,
    }
  }
  private deliverables(id: string): {
    items: { path: string; full: string; kind: string; size: number; mtime: number }[]
    source: "ai" | "scan"
    notes: { updated: string[]; fixed: string[]; changed: string[] } | null
  } {
    const root = this.project(id)
    const latest = this.store.get<{ id: string; objective: string; created_at: number }>(
      "SELECT id, objective, created_at FROM runs WHERE room_id=? ORDER BY created_at DESC LIMIT 1",
      id,
    )
    let notes: { updated: string[]; fixed: string[]; changed: string[] } | null = null
    if (latest) {
      const rawNotes = this.store.get<{ notes: string | null }>(
        "SELECT notes FROM flow_results WHERE run=? AND notes IS NOT NULL AND notes<>'' ORDER BY idx DESC, rowid DESC LIMIT 1",
        latest.id,
      )?.notes
      if (rawNotes) {
        try {
          notes = normalizeReleaseNotes(JSON.parse(rawNotes))
        } catch {}
      }
    }
    if (latest) {
      const declared = this.store.get<{ deliverables: string | null }>(
        "SELECT deliverables FROM flow_results WHERE run=? AND deliverables IS NOT NULL AND deliverables<>'' ORDER BY idx DESC, rowid DESC LIMIT 1",
        latest.id,
      )?.deliverables
      if (declared) {
        let paths: unknown = null
        try {
          paths = JSON.parse(declared)
        } catch {}
        if (Array.isArray(paths)) {
          const checked = resolveDeclaredFiles(root, paths)
          let rootReal = root
          try {
            rootReal = realpathSync(root)
          } catch {}
          const items: { path: string; full: string; kind: string; size: number; mtime: number }[] = []
          const seen = new Set<string>()
          for (const rel of checked.files) {
            if (items.length >= 8) break
            const normalized = rel.replaceAll("\\", "/")
            if (
              !normalized ||
              normalized.startsWith("/") ||
              /^[A-Za-z]:/.test(normalized) ||
              normalized.split("/").some((part) => !part || part === "." || part === "..")
            )
              continue
            const dedupe = normalized.toLowerCase()
            if (seen.has(dedupe)) continue
            seen.add(dedupe)
            const full = resolve(root, normalized)
            const inside = relative(root, full)
            if (!inside || inside.startsWith("..") || isAbsolute(inside)) continue
            try {
              const info = lstatSync(full)
              if (!info.isFile()) continue
              const realRel = relative(rootReal, realpathSync(full))
              if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) continue
              const lower = normalized.toLowerCase()
              const kind = lower.endsWith(".tar.gz")
                ? "tar.gz"
                : lower.includes(".")
                  ? lower.slice(lower.lastIndexOf(".") + 1)
                  : "file"
              items.push({ path: normalized, full, kind, size: info.size, mtime: Math.round(info.mtimeMs) })
            } catch {}
          }
          if (items.length) return { items, source: "ai", notes }
        }
      }
    }
    const objective = latest?.objective || ""
    const hasObjective = !!objective.trim()
    const mentioned = new Set<string>()
    if (latest) {
      const rows = this.store.all<{ body: string }>(
        "SELECT body FROM flow_results WHERE run=? ORDER BY idx DESC, rowid DESC LIMIT 6",
        latest.id,
      )
      for (const row of rows)
        for (const match of (row.body || "").replaceAll("\\", "/").toLowerCase().matchAll(
          /[a-z0-9_.\-\u4e00-\u9fa5]+(?:\/[a-z0-9_.\-\u4e00-\u9fa5]+)*\.(?:exe|msi|apk|zip|7z|rar|tgz|html?|bat|cmd)/gi,
        ))
          mentioned.add(match[0])
    }
    const skip = new Set([
      ".git", "node_modules", ".tmp", "__pycache__", ".venv", "venv", "assets", "tools", "tool", "scripts",
      "scripts", "tests", "test", "capture", "android-sdk", "sdk", "build-tools", "platform-tools", "platforms",
      "ndk", "ndk-bundle", "vendor", "third_party", "deps", "cache", ".cache", "obj", "incremental", "intermediates",
    ])
    const exts = new Set([".exe", ".msi", ".html", ".htm", ".bat", ".cmd", ".zip", ".7z", ".rar", ".tgz", ".apk", ".appx", ".msix"])
    const found: { path: string; full: string; kind: string; size: number; mtime: number; depth: number }[] = []
    const walk = (dir: string, rel: string, depth: number) => {
      if (found.length >= 300 || depth > 7) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const lowerName = entry.name.toLowerCase()
        if (entry.name.startsWith(".")) continue
        if (entry.isDirectory()) {
          if (skip.has(lowerName) || /^cmake-build-/.test(lowerName)) continue
          walk(join(dir, entry.name), rel ? rel + "/" + entry.name : entry.name, depth + 1)
          continue
        }
        if (!entry.isFile()) continue
        let kind = ""
        if (lowerName.endsWith(".tar.gz")) kind = "tar.gz"
        else {
          const dot = lowerName.lastIndexOf(".")
          const ext = dot >= 0 ? lowerName.slice(dot) : ""
          if (exts.has(ext)) kind = ext.slice(1)
        }
        if (!kind) continue
        const full = join(dir, entry.name)
        try {
          const info = statSync(full)
          found.push({ path: rel ? rel + "/" + entry.name : entry.name, full, kind, size: info.size, mtime: info.mtimeMs, depth })
        } catch {}
      }
    }
    walk(root, "", 0)
    const asksApk = /\bapk\b|android|安卓/i.test(objective)
    const asksArchiveExplicit = /\bzip\b|压缩|归档|发布包|分发包|\b7z\b|\brar\b|tar\.gz/i.test(objective)
    const asksArchive = asksArchiveExplicit || /打包/i.test(objective)
    const asksInstaller = /安装包|安装程序|可安装|installer|setup|\bmsi\b/i.test(objective)
    const asksDesktop = /\bexe\b|桌面|电脑端|电脑版|电脑客户端|\bdesktop\b|\bwindows\b|\bwin(?:32|64|x64)\b|可执行文件/i.test(objective)
    const categoryOf = (x: (typeof found)[number]) => {
      if (x.kind === "apk") return "apk"
      if (["zip", "7z", "rar", "tgz", "tar.gz"].includes(x.kind)) return "archive"
      if (x.kind === "msi") return "installer"
      if (x.kind === "exe") return /setup|install|安装|installer/.test(basename(x.full).toLowerCase()) ? "installer" : "exe"
      if (x.kind === "html" || x.kind === "htm") return "html"
      if (x.kind === "bat" || x.kind === "cmd") return "script"
      return "other"
    }
    const isMentioned = (path: string) => {
      if (!mentioned.size) return false
      const p = path.toLowerCase()
      const base = basename(p)
      for (const token of mentioned)
        if (token === p || token.endsWith("/" + p) || p.endsWith("/" + token) || token === base || token.endsWith("/" + base))
          return true
      return false
    }
    const versionOf = (name: string) => {
      const hit = name.match(/(?:^|[-_ .])v?(\d+(?:\.\d+){1,3})(?=[-_. ]|$)/i)
      return hit ? hit[1].split(".").map(Number) : []
    }
    const cmpVersion = (a: number[], b: number[]) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++)
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0)
      return 0
    }
    const scored = found.map((x) => {
      const lower = x.path.toLowerCase()
      const category = categoryOf(x)
      let score = 0
      if (!hasObjective) {
        if (["exe", "script"].includes(category)) score += 200
        if (category === "archive" || category === "apk") score += 180
        if (/^index\.html?$/i.test(basename(x.full))) score += 80
      } else if (category === "apk") score += asksApk ? 520 : 60
      else if (category === "archive") score += asksArchive ? 430 : 120
      else if (category === "installer") score += asksInstaller ? 420 : asksArchive ? 200 : 120
      else if (category === "exe") score += asksDesktop ? 520 : asksApk ? 80 : asksArchive ? 120 : 340
      else if (category === "html") score += asksApk || asksArchive ? 40 : /^index\.html?$/i.test(basename(x.full)) ? 320 : 200
      else score += 50
      if (!lower.includes("/")) score += 60
      else if (/^(dist|build|builds|release|out)\//.test(lower)) score += 70
      else if (/(^|\/)(dist|build|builds|release|out)\//.test(lower)) score += 45
      if (hasObjective && isMentioned(x.path)) score += 280
      if (latest && x.mtime >= latest.created_at - 5 * 60 * 1000) score += 100
      if (category === "exe" && x.size < 32 * 1024) score -= 80
      if ((category === "archive" || category === "apk") && x.size > 1024 * 1024) score += 30
      score += Math.max(0, 30 - x.depth * 5)
      return { ...x, category, score, version: versionOf(basename(x.full)) }
    })
    const explicit: string[] = []
    if (hasObjective) {
      if (asksApk) explicit.push("apk")
      if (asksInstaller) explicit.push("installer")
      if (asksArchiveExplicit || (asksArchive && !asksApk && !asksInstaller && !asksDesktop)) explicit.push("archive")
      if (asksDesktop) explicit.push("exe")
    }
    const legacy = asksApk
      ? ["apk", "installer", "archive", "exe", "html", "script"]
      : asksInstaller
        ? ["installer", "archive", "exe", "html", "apk", "script"]
        : asksArchive
          ? ["archive", "installer", "exe", "html", "apk", "script"]
          : ["exe", "html", "archive", "installer", "apk", "script"]
    const effective = explicit.filter((category) => scored.some((x) => x.category === category))
    if (
      hasObjective &&
      asksDesktop &&
      !effective.includes("exe") &&
      !effective.includes("installer") &&
      scored.some((x) => x.category === "installer")
    )
      effective.push("installer")
    let pool = scored
    if (hasObjective) {
      if (effective.length) pool = scored.filter((x) => effective.includes(x.category))
      else {
        const category = legacy.find((item) => scored.some((x) => x.category === item))
        if (category) pool = scored.filter((x) => x.category === category)
      }
    }
    const stripVersion = (name: string) => name.replace(/[-_ ]v?\d+(?:\.\d+){1,3}(?=[-_. ]|$)/gi, "")
    const rank = (a: (typeof scored)[number], b: (typeof scored)[number]) =>
      b.score - a.score || cmpVersion(b.version, a.version) || b.mtime - a.mtime
    const groups = new Map<string, (typeof pool)[number]>()
    for (const item of pool) {
      const base = basename(item.full).toLowerCase()
      const key =
        item.category === "html" || item.category === "script" ? item.path.toLowerCase() : item.category + ":" + stripVersion(base)
      const prev = groups.get(key)
      if (!prev || rank(item, prev) < 0) groups.set(key, item)
    }
    const ranked = [...groups.values()].sort(rank)
    const picked = ranked.slice(0, hasObjective ? 4 : 20)
    if (hasObjective && effective.length > 1) {
      for (const category of effective) {
        if (picked.some((x) => x.category === category)) continue
        const best = ranked.find((x) => x.category === category)
        if (!best) continue
        let replace = -1
        for (let i = picked.length - 1; i >= 0; i--)
          if (!effective.includes(picked[i].category)) {
            replace = i
            break
          }
        if (replace < 0)
          for (let i = picked.length - 1; i >= 0; i--)
            if (picked.filter((x) => x.category === picked[i].category).length > 1) {
              replace = i
              break
            }
        if (replace >= 0) picked[replace] = best
      }
      picked.sort(rank)
    }
    return {
      items: picked.map((x) => ({ path: x.path, full: x.full, kind: x.kind, size: x.size, mtime: Math.round(x.mtime) })),
      source: "scan",
      notes,
    }
  }
  private async startFlowFromChat(id: string, goal: string, note = "", clarifyId = "") {
    const s = this.service
    const active = activeClarification(this.store, id)
    if (active && active.id !== clarifyId) throw Error("请先完成或取消当前需求澄清")
    if (s.getActiveRun(id)) throw Error("已有流程运行中")
    const flow = design(this.store, id)
    if (!flow) throw Error("房间没有团队设计")
    if (clarifyId) {
      const record = getClarification(this.store, clarifyId)
      if (
        !record ||
        record.room !== id ||
        record.source !== "chat" ||
        record.status !== "confirm" ||
        !record.summary
      )
        throw Error("请先确认需求复述")
      if (record.revision && flow.revision !== record.revision)
        throw Error("团队配置已更新，请取消本次澄清后重新开始")
    }
    const check = this.preflight(id)
    if (!check.ok) throw Error(check.checks.find((item) => item.level === "block")?.detail || "启动前检查未通过")
    const text = field(goal, 5000)
    normalize(flow.spec, true)
    const members = s.listMembers(id)
    const isolation = await this.controls.prepare(
      id,
      this.project(id),
      members.map((m) => ({ id: m.id, runtime: m.agent.runtime })),
    )
    try {
      await launchFlow(s, id, text, flow.revision, note, clarifyId)
    } finally {
      const started = s.getActiveRun(id)
      if (started) this.controls.write(id, { run: started.id, isolation, syncCode: !!isolation })
      else if (isolation) await cleanupIsolation(isolation)
    }
    this.armPersistentDeadline(id)
  }
  private preflight(id: string) {
    const checks: Array<{ id: string; level: "ok" | "warn" | "block"; title: string; detail: string }> = []
    const add = (key: string, level: "ok" | "warn" | "block", title: string, detail = "") =>
      checks.push({ id: key, level, title, detail })
    const project = this.project(id)
    try {
      if (!statSync(project).isDirectory()) throw Error("不是目录")
      accessSync(project, constants.W_OK)
      add("directory", "ok", "项目目录可写", project)
    } catch (err) {
      add("directory", "block", "项目目录不可用", "目录不存在、不是文件夹或不可写：" + project)
    }
    try {
      const info = statfsSync(project)
      const free = Number(info.bavail) * Number(info.bsize)
      const mb = Math.round(free / 1024 / 1024)
      if (free < 100 * 1024 * 1024) add("disk", "block", "磁盘空间不足", "项目盘剩余约 " + mb + " MB，至少保留 100 MB")
      else if (free < 500 * 1024 * 1024) add("disk", "warn", "磁盘空间偏紧", "项目盘剩余约 " + mb + " MB")
      else add("disk", "ok", "磁盘空间充足", "项目盘剩余约 " + mb + " MB")
    } catch {}
    const flow = design(this.store, id)
    const providers = this.apiProviders()
    if (flow) {
      const missing = new Set<string>()
      for (const seat of flow.spec.sessions) {
        const profile = flow.spec.profiles.find((item) => item.id === seat.profile)
        if (!profile) continue
        if (profile.runtime.startsWith("api-")) {
          if (!providers.some((provider) => apiRuntimeFor(provider.id) === profile.runtime)) missing.add(runtimeName(profile.runtime))
        } else if (!detect(profile.runtime)) {
          missing.add(runtimeName(profile.runtime))
        }
      }
      if (missing.size) add("tools", "warn", "有会话的工具未检测到", [...missing].join("、") + "。请确认已安装，或在团队里改选工具。")
      else add("tools", "ok", "参与会话的工具已检测到")
      const prefs = limits(this.store, id)
      if (prefs.isolated && !gitProjectRoot(project)) add("git", "warn", "未发现 Git 仓库", "已开启 Git 隔离，但项目目录下没有 .git。")
      const controlsState = this.controls.record(id)
      if (controlsState?.isolation && !controlsState.cleaned)
        add("isolation", "block", "上一轮工作树尚未处理", "请先在运行设置中清理或保留上一轮工作树，再启动新流程。")
    }
    const active = activeClarification(this.store, id)
    if (active) add("clarify", "warn", "有待确认的需求澄清", "请先完成或取消当前澄清。")
    return { ok: !checks.some((item) => item.level === "block"), checks }
  }
  private async dirStats(path: string) {
    let bytes = 0,
      files = 0
    const stack = [path]
    while (stack.length) {
      const dir = stack.pop()!
      let entries
      try {
        entries = await readDir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) stack.push(full)
        else if (entry.isFile()) {
          try {
            bytes += (await statPath(full)).size
            files++
          } catch {}
        }
      }
    }
    return { bytes, files }
  }
  private async backupData() {
    const busy =
      !!this.jobs.size ||
      !!this.operations.size ||
      !!this.store.get("SELECT 1 FROM runs WHERE state='running' LIMIT 1") ||
      !!this.store.get("SELECT 1 FROM deliveries WHERE state IN ('queued','admitted','unknown') LIMIT 1")
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)
    const dir = join(this.data, "backups", "rooms-" + stamp + "-" + randomUUID().slice(0, 4))
    mkdirSync(dir, { recursive: true })
    const dbFile = join(dir, "workbench.sqlite")
    this.store.exec("VACUUM INTO '" + dbFile.replaceAll("'", "''") + "'")
    const skipped = new Set(["backups", "workbench.sqlite", "workbench.sqlite-wal", "workbench.sqlite-shm"])
    const warnings: string[] = []
    let failed = false
    if (busy) warnings.push("有任务正在运行，数据库与项目文件可能不是同一时刻的快照。")
    for (const entry of await readDir(this.data, { withFileTypes: true })) {
      if (skipped.has(entry.name)) continue
      try {
        await copyPath(join(this.data, entry.name), join(dir, entry.name), { recursive: true })
      } catch (err) {
        failed = true
        warnings.push("未能完整复制 " + entry.name + "：" + (err instanceof Error ? err.message : "未知错误"))
      }
    }
    const projectsDir = dirname(this.workspace)
    if (basename(projectsDir) === "projects" && existsSync(projectsDir)) {
      try {
        await copyPath(projectsDir, join(dir, "projects"), { recursive: true })
      } catch {
        failed = true
        warnings.push("projects 文件夹未能完整复制，请手动备份。")
      }
    } else {
      warnings.push("未发现默认 projects 文件夹；外部路径的项目请自行备份。")
    }
    const stats = await this.dirStats(dir)
    return { ok: !failed, path: dir, bytes: stats.bytes, files: stats.files, warnings }
  }
  private async cleanupCache() {
    const removed: string[] = []
    let bytes = 0
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    const clean = async (dir: string, prefix: string) => {
      if (!existsSync(dir)) return
      let entries
      try {
        entries = await readDir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue
        const full = join(dir, entry.name)
        try {
          const info = await statPath(full)
          if (info.mtimeMs >= cutoff) continue
          const stats = await this.dirStats(full)
          rmSync(full, { recursive: true, force: true })
          bytes += stats.bytes
          removed.push(entry.name)
        } catch {}
      }
    }
    await clean(join(this.data, "briefs"), "workflow-")
    if (basename(this.data) === "data") await clean(join(dirname(this.data), ".tmp"), "rooms-update-")
    return { ok: true, removed, bytes }
  }
  private abortClarifyJob(clarifyId: string) {
    for (const job of this.jobs.values()) {
      if (job.e.metadata.clarify !== clarifyId) continue
      this.service.finishDelivery(job.e.deliveryId, "cancelled")
      job.controller.abort()
    }
  }
  private async queueClarifySummary(roomId: string, record: ReturnType<typeof getClarification>) {
    if (!record) throw Error("需求确认已不存在")
    const manager = this.service.listMembers(roomId).find((m) => m.id === record.member)
    if (!manager || manager.leftAt !== null) {
      failClarifySummary(this.store, record.id, "主策会话已不存在")
      throw Error("主策会话已不存在，无法整理需求复述")
    }
    let sent: Awaited<ReturnType<RoomService["sendMessage"]>>
    try {
      sent = await this.service.sendMessage({
        roomId,
        senderKind: "system",
        text: "已收到你的回答，正在整理需求复述，请稍候…",
        targets: [manager.id],
        wakeOrigin: "system_clarify",
        metadata: { clarify: record.id, purpose: "clarify" },
      })
    } catch (err) {
      failClarifySummary(this.store, record.id, err instanceof Error ? err.message : "无法启动需求复述")
      throw err
    }
    if (!sent.deliveries.queued) {
      failClarifySummary(this.store, record.id, "主策会话暂时无法启动")
      throw Error("无法启动主策整理需求复述，请检查主策会话后重试")
    }
  }
  private changeDirectory(id: string, path: string, ignoreDelivery?: string) {
    const cwd = directory(field(path, 2048))
    const old = this.project(id)
    if (cwd === old) return
    const otherJobs = [...this.jobs.values()].some(
      (j) => j.e.roomId === id && (!ignoreDelivery || j.e.deliveryId !== ignoreDelivery),
    )
    if (this.service.getActiveRun(id) || otherJobs || this.service.getActiveStage(id))
      throw Error("请先结束当前流程或阶段再更改项目目录")
    const state = this.controls.record(id)
    if (state?.isolation && !state.cleaned)
      throw Error("请先在运行设置中清理上一轮工作树，再更改项目目录")
    const moved = this.store.all<{ id: string }>(
      "SELECT id FROM members WHERE room_id=? AND left_at IS NULL AND directory=?",
      id,
      old,
    )
    this.store.transaction(() => {
      this.store.run(
        "INSERT INTO projects(room,directory) VALUES(?,?) ON CONFLICT(room) DO UPDATE SET directory=excluded.directory",
        id,
        cwd,
      )
      this.store.run(
        "UPDATE members SET directory=? WHERE room_id=? AND left_at IS NULL AND directory=?",
        cwd,
        id,
        old,
      )
      for (const member of moved) {
        this.store.run("UPDATE links SET session=NULL WHERE member=?", member.id)
        this.store.run("DELETE FROM control_seats WHERE member=?", member.id)
      }
    })
  }
  private async perform(p: Record<string, any>, signal?: AbortSignal) {
    const s = this.service
    if (p.op === "preflight") {
      const roomId = field(p.room)
      s.getRoom(roomId)
      return this.preflight(roomId)
    }
    if (p.op === "backupData") return this.backupData()
    if (p.op === "cleanupCache") return this.cleanupCache()
    if (p.op === "browseDirectory") return this.browseDirectory(typeof p.path === "string" ? p.path : "")
    if (p.op === "templates") return { gameSkills, templates: listTemplates(this.store) }
    if (p.op === "saveTemplate")
      return { template: saveTemplate(this.store, { id: p.id, name: p.name, spec: p.spec, revision: p.revision }) }
    if (p.op === "deleteTemplate") {
      deleteTemplate(this.store, p.id, p.revision)
      return { templates: listTemplates(this.store) }
    }
    if (p.op === "apiFetchModels") {
      const providers = this.apiProviders()
      const existing = typeof p.providerId === "string" ? providers.find((x) => x.id === p.providerId) : undefined
      const protocol = p.protocol === "anthropic" ? "anthropic" : "openai"
      const baseUrl = normalizeBaseUrl(typeof p.baseUrl === "string" && p.baseUrl.trim() ? p.baseUrl : existing?.baseUrl)
      const key = typeof p.apiKey === "string" && p.apiKey.trim() ? p.apiKey.trim() : existing?.apiKey || ""
      if (key.length > 500 || /[\r\n]/.test(key)) throw Error("API Key 格式不正确")
      const env: Record<string, string | undefined> = { ...process.env }
      apiProxyEnv(env)
      const models = await fetchModelsRemote({ protocol, baseUrl, apiKey: key }, env, 40000, signal)
      return { models }
    }
    if (p.op === "apiSaveProvider") {
      const providers = this.apiProviders()
      const raw = p.provider && typeof p.provider === "object" && !Array.isArray(p.provider) ? p.provider : {}
      const existing = typeof raw.id === "string" && raw.id ? providers.find((x) => x.id === raw.id) : undefined
      if (typeof raw.id === "string" && raw.id && !existing) throw Error("要编辑的 API 接入不存在，请刷新后重试")
      if (!existing && providers.length >= 20) throw Error("最多保存 20 个 API 接入")
      const taken = new Set(providers.filter((x) => x.id !== existing?.id).map((x) => x.id))
      const provider = normalizeProvider(raw, existing, taken)
      const next = existing ? providers.map((x) => (x.id === provider.id ? provider : x)) : [...providers, provider]
      saveApiProviders(this.data, next)
      this.apiCache = null
      configureApis(this.apiProviders(), join(this.data, "api-sessions"))
      return this.snapshot(typeof p.room === "string" && p.room ? p.room : undefined)
    }
    if (p.op === "apiDeleteProvider") {
      const id = field(p.id, 32)
      const providers = this.apiProviders()
      const existing = providers.find((x) => x.id === id)
      if (!existing) throw Error("API 接入不存在，请刷新后重试")
      const runtime = apiRuntimeFor(id)
      const marker = '"runtime":"' + runtime + '"'
      const used =
        this.store.get("SELECT id FROM members WHERE runtime=? AND left_at IS NULL LIMIT 1", runtime) ||
        this.store.get("SELECT room FROM designs WHERE instr(spec, ?) > 0 LIMIT 1", marker) ||
        this.store.get("SELECT id FROM team_templates WHERE instr(spec, ?) > 0 LIMIT 1", marker)
      if (used) throw Error("仍有成员或团队设计在使用该 API 接入，请先移除相关成员或把设计改用其他工具")
      const next = providers.filter((x) => x.id !== id)
      saveApiProviders(this.data, next)
      this.apiCache = null
      configureApis(this.apiProviders(), join(this.data, "api-sessions"))
      return this.snapshot(typeof p.room === "string" && p.room ? p.room : undefined)
    }
    if (p.op === "generateWorkflow") {
      const raw = p.spec && typeof p.spec === "object" && !Array.isArray(p.spec) ? p.spec : {}
      const spec = normalize({ ...raw, steps: [] })
      const logins = Array.isArray(p.logins) ? p.logins.filter((x: unknown): x is string => typeof x === "string") : []
      const manager = workflowManager(spec, logins)
      if (!manager) throw Error("请先为顶层主策岗位绑定会话和模型，再生成工作流程主骨架")
      if (signal?.aborted) throw Error("工作流程生成已取消")
      const prompt = buildWorkflowPrompt(spec, manager)
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener("abort", abort, { once: true })
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 246000)
      mkdirSync(join(this.data, "briefs"), { recursive: true })
      const scratch = mkdtempSync(join(this.data, "briefs", "workflow-"))
      let nextPrompt = prompt
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          let result: Awaited<ReturnType<typeof runCli>>
          try {
            result = await this.execute({
              localOnly: false,
              watchDirectives: false,
              mcp: [],
              access: "native",
              runtime: manager.profile.runtime,
              cwd: scratch,
              briefOnly: true,
              model: manager.profile.model,
              effort: manager.profile.effort,
              login: manager.login,
              prompt: nextPrompt,
              signal: controller.signal,
              preview: () => {},
              timeoutMs: 240000,
            })
          } catch (err) {
            if (signal?.aborted) throw Error("工作流程生成已取消")
            if (timedOut || err instanceof TurnTimeoutError) throw Error("主策生成工作流程主骨架超时（4 分钟），请重试")
            throw err
          }
          if (signal?.aborted) throw Error("工作流程生成已取消")
          if (timedOut || controller.signal.aborted) throw Error("主策生成工作流程主骨架超时（4 分钟），请重试")
          try {
            const managerSteps = parseManagerWorkflow(result.text, spec)
            const full = buildGeneratedFlow(spec, managerSteps, manager.role.id)
            const finalSpec = normalize({ ...spec, steps: full }, true)
            return { steps: finalSpec.steps, manager: manager.role.name }
          } catch (err) {
            if (attempt >= 1) throw err
            nextPrompt = workflowRepairPrompt(prompt, result.text, err instanceof Error ? err.message : "输出格式无效")
          }
        }
        throw Error("主策没有返回有效的工作流程主骨架")
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        try {
          rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        } catch {}
      }
    }
    if (p.op === "createFlow") {
      const spec = normalize(p.spec)
      const cwd = directory(field(p.directory, 2048))
      const room = await s.createRoom({ name: field(p.name, 50) })
      this.store.run("INSERT INTO projects VALUES(?,?)", room.id, cwd)
      applyDesign(s, room.id, spec, 0, p.logins)
      return this.snapshot(room.id)
    }
    if (p.op === "state") return this.snapshot(p.room)
    if (p.op === "create" && p.roster) return this.snapshot(await this.createRoster(p))
    if (p.op === "create")
      return this.snapshot(
        await this.create(field(p.name, 50), field(p.directory, 2048), p.team, p.leader, p.login === true),
      )
    const id = field(p.room)
    const room = s.getRoom(id)
    if (room.archivedAt && !["restore", "artifact", "deleteRoom"].includes(p.op)) throw Error("房间已归档")
    const run = s.getActiveRun(id)
    const members = s.listMembers(id)
    const member = members.find((m) => m.id === p.member)
    const busy = (mid?: string) =>
      [...this.jobs.values()].some((j) => j.e.roomId === id && (!mid || j.e.member.id === mid))
    const lean = s.lean(id)
    const flow = design(this.store, id)
    if (p.op === "deleteRoom") {
      if (!this.store.get("SELECT 1 FROM rooms WHERE id<>? LIMIT 1", id)) throw Error("至少保留一个房间")
      this.stop(id)
      if (!room.archivedAt) await s.archiveRoom(id)
      await s.deleteRoom(id, "human", () => {
        if (!this.store.get("SELECT 1 FROM rooms WHERE id<>? LIMIT 1", id)) throw Error("至少保留一个房间")
        const members = "SELECT id FROM members WHERE room_id=?"
        const runs = "SELECT id FROM runs WHERE room_id=?"
        for (const table of ["flow_results", "flow_revisions", "flow_corrections"]) {
          this.store.run(`DELETE FROM ${table} WHERE member IN (${members}) OR run IN (${runs})`, id, id)
        }
        this.store.run(`DELETE FROM flow_review_rounds WHERE run IN (${runs})`, id)
        this.store.run(`DELETE FROM flow_runs WHERE run IN (${runs})`, id)
        for (const table of ["seats", "designs", "staffing", "control_runs", "control_settings"])
          this.store.run(`DELETE FROM ${table} WHERE room=?`, id)
        for (const table of ["control_calls", "control_sessions"])
          this.store.run(`DELETE FROM ${table} WHERE member IN (${members}) OR run IN (${runs})`, id, id)
        this.store.run(`DELETE FROM control_history WHERE run IN (${runs})`, id)
        this.store.run(`DELETE FROM control_seats WHERE member IN (${members})`, id)
        this.store.run("DELETE FROM clarifications WHERE room=?", id)
        this.store.run("DELETE FROM run_pauses WHERE room=?", id)
      })
      return this.snapshot()
    }
    if (p.op === "listDeliverables") return this.deliverables(id)
    if (p.op === "launchDeliverable" || p.op === "revealDeliverable") {
      const item = this.deliverables(id).items.find((x) => x.path === p.path)
      if (!item) throw Error("验收程序不存在或已变更，请重新打开验收页")
      const reveal = p.op === "revealDeliverable"
      const open: [string, string[]] =
        process.platform === "win32"
          ? reveal
            ? [join(process.env.SystemRoot || "C:\\Windows", "explorer.exe"), ["/select,", item.full]]
            : [join(process.env.SystemRoot || "C:\\Windows", "explorer.exe"), [item.full]]
          : process.platform === "darwin"
            ? ["open", reveal ? ["-R", item.full] : [item.full]]
            : ["xdg-open", reveal ? [dirname(item.full)] : [item.full]]
      await new Promise<void>((resolve, reject) => {
        const child = spawn(open[0], open[1], { detached: true, stdio: "ignore" })
        child.once("error", () =>
          reject(Error(reveal ? "无法打开所在文件夹，请复制路径后手动打开" : "无法启动系统打开工具，请复制路径后手动打开")),
        )
        child.once("spawn", () => {
          child.unref()
          resolve()
        })
      })
      return { ok: true, path: item.full }
    }
    if (p.op === "setDirectory") {
      this.changeDirectory(id, p.directory)
      return this.snapshot(id)
    }
    if (p.op === "saveClarification") {
      const record = getClarification(this.store, field(p.id, 80))
      if (!record || record.room !== id) throw Error("需求确认已不存在")
      saveClarifyDraft(this.store, record.id, p.answers, p.current)
      return { ok: true }
    }
    if (p.op === "submitClarification") {
      const record = getClarification(this.store, field(p.id, 80))
      if (!record || record.room !== id) throw Error("需求确认已不存在")
      const updated = submitClarifyAnswers(this.store, record.id, p.answers)
      await this.queueClarifySummary(id, updated)
      return
    }
    if (p.op === "retryClarification") {
      const record = getClarification(this.store, field(p.id, 80))
      if (!record || record.room !== id) throw Error("需求确认已不存在")
      if (record.status !== "summary_failed") throw Error("当前无需重试需求复述")
      const updated = submitClarifyAnswers(this.store, record.id, record.answers)
      await this.queueClarifySummary(id, updated)
      return
    }
    if (p.op === "reviseClarification") {
      const record = getClarification(this.store, field(p.id, 80))
      if (!record || record.room !== id) throw Error("需求确认已不存在")
      reviseClarify(this.store, record.id)
      return
    }
    if (p.op === "cancelClarification") {
      const record = getClarification(this.store, field(p.id, 80))
      if (!record || record.room !== id) throw Error("需求确认已不存在")
      const wasPlan = record.source === "plan" && !!record.run
      cancelClarify(this.store, record.id)
      this.abortClarifyJob(record.id)
      if (wasPlan) {
        const activeRun = s.getActiveRun(id)
        if (activeRun && activeRun.id === record.run) {
          this.stop(id)
          s.cancelRun(activeRun.id)
        }
        clearRunPause(this.store, id, record.run)
      }
      return
    }
    if (p.op === "approveClarification") {
      const record = getClarification(this.store, field(p.id, 80))
      if (!record || record.room !== id) throw Error("需求确认已不存在")
      if (!record.summary) throw Error("需求复述尚未生成")
      if (record.status !== "confirm") throw Error("请先确认需求复述")
      const goal = p.goal === undefined ? record.summary.goal : field(p.goal, 5000)
      const summary = { ...record.summary, goal }
      const note = summaryNote(summary)
      if (record.run) {
        const linked = s.getActiveRun(id)
        if (!linked || linked.id !== record.run || linked.state !== "paused")
          throw Error("本轮流程状态已变化，请重新开始")
        if (s.listDecisions({ roomId: id, state: "pending" }).length) throw Error("请先处理待决定事项")
        this.store.transaction(() => {
          const prior = (this.store.get<{ note: string }>("SELECT note FROM flow_runs WHERE run=?", linked.id)?.note || "").trim()
          const merged = prior && prior !== note ? clip(note + "\n\n此前流程意见（仍需遵守）：\n" + prior, 24000) : note
          approveClarify(this.store, record.id, goal)
          setClarifyRun(this.store, record.id, linked.id)
          this.store.run("UPDATE runs SET objective=?, updated_at=? WHERE id=?", goal, Date.now(), linked.id)
          this.store.run("UPDATE flow_runs SET note=?, version=version+1 WHERE run=?", merged, linked.id)
          if (record.idx !== null)
            this.store.run("DELETE FROM flow_revisions WHERE run=? AND idx=? AND member=?", linked.id, record.idx, record.member)
          clearRunPause(this.store, id, linked.id)
        })
        s.resumeRun(linked.id)
        await pump(s, id)
        await s.sendMessage({ roomId: id, senderKind: "system", text: "已确认本轮需求，继续执行计划。" })
      } else {
        const flow = design(this.store, id)
        if (!flow) throw Error("房间没有团队设计")
        if (record.revision && flow.revision !== record.revision)
          throw Error("团队配置已更新，请取消本次澄清后重新开始")
        if (s.getActiveRun(id)) throw Error("已有流程运行中")
        await this.startFlowFromChat(id, goal, note, record.id)
      }
      return
    }
    if (p.op === "recallMessage") {
      const messageId = field(p.messageId, 80)
      const message = this.store.get<{ id: string; room_id: string; sender_kind: string }>(
        "SELECT id,room_id,sender_kind FROM messages WHERE id=?",
        messageId,
      )
      if (!message || message.room_id !== id || message.sender_kind !== "human")
        throw Error("只能撤回自己发送的消息")
      const pendingDeliveries = this.store.all<{ id: string; state: string }>(
        "SELECT id,state FROM deliveries WHERE message_id=? AND state IN ('queued','admitted','unknown','delivered')",
        messageId,
      )
      const cancellable = pendingDeliveries.filter((row) => {
        if (row.state === "queued") return true
        if (row.state !== "admitted" && row.state !== "unknown") return false
        const job = this.jobs.get(row.id)
        return !!job && job.started === 0
      })
      if (!cancellable.length || cancellable.length !== pendingDeliveries.length)
        throw Error("消息已被处理，无法撤回")
      for (const row of cancellable) {
        const job = this.jobs.get(row.id)
        if (job) job.controller.abort()
        s.finishDelivery(row.id, "cancelled")
      }
      this.store.transaction(() => {
        this.store.run("DELETE FROM deliveries WHERE message_id=?", messageId)
        this.store.run("DELETE FROM messages WHERE id=?", messageId)
      })
      return
    }
    if (flow) {
      const seats = members.map((m) => ({ id: m.id, runtime: m.agent.runtime }))
      if (
        activeClarification(this.store, id) &&
        ["saveFlow", "saveControls", "startFlow", "confirmFlow", "checkProject", "pause", "resume", "archive", "renameMember"].includes(p.op)
      )
        throw Error("请先完成或取消当前需求澄清")
      if (p.op === "saveControls") {
        if (busy() || p.revision !== flow.revision) throw Error("请等待任务结束并刷新团队设置")
        if (typeof p.settings?.directory === "string" && p.settings.directory !== this.project(id))
          this.changeDirectory(id, p.settings.directory)
        this.controls.save(id, p.settings, seats, !!run)
        syncReviewer(s, id, p.settings?.reviewer === true)
        return this.snapshot(id)
      }
      if (p.op === "checkProject") {
        const f = flowState(s, id)!
        if (busy() || !f.waiting || !run || p.run !== run.id || p.version !== f.version)
          throw Error("请在当前验收点执行检查")
        await this.controls.review(id, this.project(id), run.id, f.version!, signal!)
        return this.snapshot(id)
      }
      if (["cleanTrees", "restoreTrees", "keepTrees"].includes(p.op)) {
        if (run || busy()) throw Error("请先结束当前流程")
        await this.controls.finish(id, field(p.run), p.op === "restoreTrees", p.op === "keepTrees")
        return this.snapshot(id)
      }
      if (
        ![
          "dismissProposal",
          "saveFlow",
          "startFlow",
          "confirmFlow",
          "send",
          "stop",
          "cancel",
          "pause",
          "resume",
          "archive",
          "restore",
          "artifact",
          "login",
          "renameMember",
          "models",
        ].includes(p.op)
      )
        throw Error("请在团队设计器中修改岗位、模型和会话")
      if (p.op === "send" && activeClarification(this.store, id) && p.target !== "note")
        throw Error(p.simple === true ? "请先完成或取消当前需求澄清，再使用简单模式" : "请先完成或取消当前需求澄清，或使用仅记录")
      if (p.op === "send" && p.simple === true && p.target !== "note") {
        if (run) throw Error("当前有流程或阶段正在进行，请等待结束或停止后再使用简单模式")
      } else if (p.op === "send" && (p.target === "all" || (run && p.target !== "note")))
        throw Error("流程运行时请使用仅记录，空闲时可单独联系会话")
      if (
        ["pause", "resume", "cancel", "stop"].includes(p.op) &&
        (!run || (run.state === "waiting_decision" && p.op !== "cancel")) &&
        !(p.op === "stop" && p.member)
      )
        throw Error("请检查当前流程状态")
      if (p.op === "resume" && (busy() || run?.state !== "paused")) throw Error("请等待当前会话结束后再恢复")
      if (["saveFlow", "startFlow", "confirmFlow"].includes(p.op) && busy()) throw Error("请等待会话结束")
    } else if (["saveFlow", "startFlow", "confirmFlow"].includes(p.op)) throw Error("该房间没有自定义流程")
    const active = s.getActiveStage(id)
    if (lean && ["manage", "flat", "remove", "add"].includes(p.op) && (busy() || active))
      throw Error("请先结束当前阶段，再调整汇报关系")
    switch (p.op) {
      case "dismissProposal":
        this.store.run("DELETE FROM staffing WHERE id=? AND room=?", field(p.proposal), id)
        break
      case "saveFlow":
        applyDesign(s, id, p.spec, p.revision, p.logins)
        syncReviewer(s, id, !!limits(this.store, id).reviewer)
        if (typeof p.proposal === "string") this.store.run("DELETE FROM staffing WHERE id=? AND room=?", p.proposal, id)
        break
      case "startFlow": {
        if (run || flow!.revision !== p.revision) throw Error("已有流程或团队已更新")
        const goal = field(p.goal, 5000)
        const check = this.preflight(id)
        if (!check.ok) throw Error(check.checks.find((item) => item.level === "block")?.detail || "启动前检查未通过")
        normalize(flow!.spec, true)
        const isolation = await this.controls.prepare(
          id,
          this.project(id),
          members.map((m) => ({ id: m.id, runtime: m.agent.runtime })),
        )
        try {
          await launchFlow(s, id, goal, p.revision)
        } finally {
          const started = s.getActiveRun(id)
          if (started) this.controls.write(id, { run: started.id, isolation, syncCode: !!isolation })
          else if (isolation) await cleanupIsolation(isolation)
        }
        this.armPersistentDeadline(id)
        break
      }
      case "confirmFlow":
        {
          this.clearPersistentTimer(id)
          const f = flowState(s, id)!
          if (!run || !f.waiting || p.run !== run.id || p.version !== f.version) throw Error("验收信息已更新")
          if (p.back === undefined && f.idx >= f.spec.steps.length - 1)
            await this.controls.accept(id, run.id, f.version!, p.apply === true)
          await confirmFlow(s, id, p)
          this.armPersistentDeadline(id)
        }
        break
      case "enableLean": {
        if (
          lean ||
          busy() ||
          active ||
          s.listDecisions({ roomId: id, state: "pending" }).length ||
          s.listTasks(id).some((t) => !["done", "failed", "cancelled"].includes(t.state))
        )
          throw Error("请在本轮任务和决策结束后切换")
        if (!member || members.length < 2 || members.length > 11)
          throw Error("请选择主策，精简协作需要 1 至 10 位执行者")
        if (room.rootManagerMemberId !== member.id) await s.setManager(id, member.id)
        this.store.transaction(() => {
          this.store.run("INSERT INTO lean_rooms(room,share_diff) VALUES(?,0)", id)
          for (const m of members)
            this.store.run(
              "INSERT INTO positions(member,supervisor) VALUES(?,?) ON CONFLICT(member) DO UPDATE SET supervisor=excluded.supervisor",
              m.id,
              m.id === member.id ? null : member.id,
            )
        })
        break
      }
      case "models": {
        const updates = p.updates
        if (!Array.isArray(updates) || !updates.length || updates.length > members.length)
          throw Error("请选择需要修改的会话")
        this.store.transaction(() => {
          for (const change of updates) {
            const m = members.find((x) => x.id === change.member)
            if (!m || busy(m.id)) throw Error("请在会话空闲时修改，或刷新会话列表")
            const model = field(change.model, 160, true),
              effort = field(change.effort, 40, true)
            validateSelection(m.agent.runtime, model, effort)
            const pos = position(s, m.id)
            if (change.previousModel !== this.link(m.id).model || change.previousEffort !== pos.effort)
              throw Error("模型已发生变化，请重新打开设置")
            this.store.run("UPDATE links SET model=? WHERE member=?", model, m.id)
            this.store.run(
              "INSERT INTO positions(member,effort) VALUES(?,?) ON CONFLICT(member) DO UPDATE SET effort=excluded.effort",
              m.id,
              effort,
            )
          }
        })
        break
      }
      case "renameMember": {
        if (!member) throw Error("成员不存在")
        const label = field(p.name, 48)
        if (members.some((m) => m.id !== member.id && m.name === label)) throw Error("名称已使用")
        if (flow) {
          if (run || busy()) throw Error("请先结束当前流程或任务再重命名")
          const binding = this.store.get<{ sid: string }>(
            "SELECT sid FROM seats WHERE room=? AND member=?",
            id,
            member.id,
          )
          const spec = structuredClone(flow.spec)
          const seat = spec.sessions.find((s) => s.id === binding?.sid)
          if (!seat) throw Error("未找到该成员对应的会话")
          if (spec.sessions.some((s) => s.id !== seat.id && s.name === label)) throw Error("会话名已使用")
          seat.name = label
          this.store.transaction(() => {
            this.store.run("UPDATE members SET name=? WHERE id=?", label, member.id)
            this.store.run("UPDATE designs SET revision=revision+1,spec=? WHERE room=?", JSON.stringify(spec), id)
          })
        } else {
          if (busy(member.id)) throw Error("请等待该成员空闲")
          this.store.run("UPDATE members SET name=? WHERE id=?", label, member.id)
        }
        break
      }
      case "configure": {
        if (!member || busy(member.id)) throw Error("请等待该成员空闲")
        const model = field(p.model, 160, true),
          effort = field(p.effort, 40, true)
        validateSelection(member.agent.runtime, model, effort)
        const job = field(p.job, 40, true),
          duty = field(p.duty, 600, true)
        const label = p.name === undefined ? member.name : field(p.name, 48)
        if (members.some((m) => m.id !== member.id && m.name === label)) throw Error("会话名已使用")
        const parent = lean && member.role !== "manager" ? p.supervisor || room.rootManagerMemberId : null
        if (lean && member.role !== "manager") {
          if (active && parent !== position(s, member.id).supervisor) throw Error("阶段进行中不能改变汇报关系")
          validateTree(
            members.findIndex((m) => m.role === "manager"),
            members.map((m) =>
              members.findIndex((x) => x.id === (m.id === member.id ? parent : position(s, m.id).supervisor)),
            ),
          )
        }
        this.store.transaction(() => {
          if (label !== member.name) this.store.run("UPDATE members SET name=? WHERE id=?", label, member.id)
          this.store.run("UPDATE links SET model=?,login=? WHERE member=?", model, p.login === true ? 1 : 0, member.id)
          this.store.run(
            "INSERT OR REPLACE INTO positions(member,job,duty,effort,supervisor) VALUES(?,?,?,?,?)",
            member.id,
            job,
            duty,
            effort,
            parent,
          )
        })
        break
      }
      case "brief": {
        if (!lean || !active || !room.rootManagerMemberId || busy()) throw Error("请等待团队完成本轮汇总")
        const card = s
          .listDecisions({ roomId: id, state: "pending" })
          .find((d) => d.category === "stage_acceptance" && d.stageId === active.id)
        if (!card || card.id !== p.decision) throw Error("请打开最新的交付简报")
        if (this.reviewed(active.id, card.createdAt)) throw Error("本次交付已评议，不再重复调用")
        await s.sendMessage({
          roomId: id,
          senderKind: "human",
          text: "仅根据交付简报提出建议。",
          targets: [room.rootManagerMemberId],
          origin: "human_brief",
          metadata: { purpose: "brief", brief: card.summary },
        })
        break
      }
      case "send": {
        if (lean && p.target === "all") throw Error("精简协作请指定一个收件人或选择仅记录")
        const passive = p.target === "note"
        if (!passive && !members.length) throw Error("请先添加成员")
        if (!passive && p.target !== "all" && !members.some((m) => m.id === p.target)) throw Error("请重新选择收件人")
        const simple = p.simple === true && !passive
        if (simple) {
          if (s.getActiveRun(id)) throw Error("当前有流程或阶段正在进行，请等待结束或停止后再使用简单模式")
          if (activeClarification(this.store, id)) throw Error("请先完成或取消当前需求澄清，再使用简单模式")
          if (p.target === "all" || !members.some((m) => m.id === p.target)) throw Error("简单模式请选择一位成员")
        }
        await s.sendMessage({
          roomId: id,
          senderKind: "human",
          text: field(p.text, 64000),
          passive,
          targets: passive || p.target === "all" ? [] : [p.target],
          ...(simple ? { metadata: { simple: true } } : {}),
        })
        break
      }
      case "add":
        await this.add(id, p)
        break
      case "login":
        if (!member || member.agent.runtime !== "deepseek-harness" || busy(member.id))
          throw Error("请等待 DeepSeek 成员空闲后再设置")
        this.store.run("UPDATE links SET login=? WHERE member=?", p.login === true ? 1 : 0, member.id)
        break
      case "remove":
        if (!member) throw Error("成员已离开")
        if (lean && member.role === "manager") throw Error("请先换一位主策，或退出精简协作")
        if (lean)
          this.store.run("UPDATE positions SET supervisor=? WHERE supervisor=?", room.rootManagerMemberId, member.id)
        this.stop(id, member.role === "manager" ? undefined : member.id)
        await s.removeMember(id, member.id)
        this.store.run("UPDATE links SET session=NULL WHERE member=?", member.id)
        break
      case "manage":
        if (busy()) throw Error("请等待本轮结束或先停止，再更换管理者")
        if (
          s
            .listTasks(id)
            .some((t) => t.assignedToMemberId === p.member && !["done", "failed", "cancelled"].includes(t.state))
        )
          throw Error("该成员尚有未结束的任务")
        if (room.rootManagerMemberId !== p.member) {
          if (!member) throw Error("请重新选择主策会话")
          if (p.previous && p.previous !== room.rootManagerMemberId) throw Error("主策已变更，请重新选择")
          const old = members.find((m) => m.id === room.rootManagerMemberId)
          if (lean && old && p.previous) {
            const label = field(p.outName, 48)
            const job = field(p.outJob, 40, true),
              duty = field(p.outDuty, 600, true)
            if (members.some((m) => m.id !== old.id && m.name === label)) throw Error("会话名已使用")
            this.store.transaction(() => {
              this.store.run("UPDATE members SET name=? WHERE id=?", label, old.id)
              this.store.run("UPDATE positions SET job=?,duty=? WHERE member=?", job, duty, old.id)
            })
          }
          await s.setManager(id, member.id)
        }
        break
      case "flat":
        this.stop(id)
        await s.setRoomMode(id, "flat")
        this.store.run("DELETE FROM lean_rooms WHERE room=?", id)
        break
      case "stage":
        if (busy()) throw Error("请等待当前回复结束后再启动阶段")
        if (p.planner && p.planner !== room.rootManagerMemberId) throw Error("主策已更换，请重新确认本阶段的主策")
        if (lean && members.length < 2) throw Error("请添加执行者")
        if (run && run.state !== "running") throw Error("请先处理待决策事项或恢复自动协作")
        await s.startStage({ roomId: id, goal: field(p.goal, 5000) })
        break
      case "resumeStage":
        await s.resumeStage(id)
        break
      case "pause":
        this.clearPersistentTimer(id)
        this.clearPersistentDeadline(id)
        if (flow && activeClarification(this.store, id)) throw Error("请先完成或取消当前需求澄清")
        if (run) {
          s.pauseRun(run.id)
          this.store.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
          setRunPause(
            this.store,
            id,
            run.id,
            "manual",
            "已手动暂停",
            run.persistent ? "已手动暂停持续模式；点击恢复继续未完成的步骤。" : "点击恢复继续未完成的步骤。",
          )
        } else s.pauseRun(s.startRun(id, "").id)
        break
      case "resume": {
        this.clearPersistentTimer(id)
        if (run) {
          if (run.persistent && run.persistentDeadlineAt && Date.now() >= run.persistentDeadlineAt)
            throw Error("持续模式的安全运行时间已到，请取消本轮流程后重新启动")
          if (run.usedWakes >= run.maxAutoWakes) {
            if (s.listDecisions({ roomId: id, state: "pending" }).length) throw Error("请先处理待决策事项")
            s.addBudget(run.id, run.persistent ? PERSISTENT_SAFETY_CALLS : wakeTopUp(limits(this.store, id)))
          }
          if (run.persistent) {
            resetPersistentStall(this.store, run.id)
            this.store.run("UPDATE runs SET persistent_recoveries=0 WHERE id=?", run.id)
          }
          s.resumeRun(run.id)
          clearRunPause(this.store, id, run.id)
        } else s.startRun(id, "")
        if (lean && !busy()) await advance(s, id)
        if (flow && !busy()) await pump(s, id)
        if (run?.persistent) this.armPersistentDeadline(id)
        break
      }
      case "stop":
        if (flow) {
          if (!p.member) {
            const targetRun = run?.id ?? s.startRun(id, "").id
            s.pauseRun(targetRun)
            this.store.run("DELETE FROM timeout_recovery WHERE run=?", targetRun)
            setRunPause(this.store, id, targetRun, "manual", "已手动暂停", "已停止正在进行的任务与排队请求，可稍后恢复。")
          } else if (run) {
            s.pauseRun(run.id)
            this.store.run("DELETE FROM timeout_recovery WHERE run=?", run.id)
            setRunPause(this.store, id, run.id, "manual", "已手动暂停", "已停止选中成员的任务与排队请求，可稍后恢复。")
          }
        } else if (!p.member) {
          s.pauseRun(run?.id ?? s.startRun(id, "").id)
        }
        this.stop(id, p.member)
        break
      case "cancel":
        this.stop(id)
        if (flow) {
          const active = activeClarification(this.store, id)
          if (active) {
            cancelClarify(this.store, active.id)
            this.abortClarifyJob(active.id)
          }
          clearRunPause(this.store, id)
        }
        if (run) s.cancelRun(run.id)
        break
      case "resolve":
        const decision = s.getDecision(field(p.decision))
        if (decision.roomId !== id) throw Error("决策不属于当前房间")
        const redo = lean && decision.category === "stage_acceptance" && p.option === "rework"
        if (lean && decision.category === "stage_acceptance" && busy()) throw Error("请先等待当前回复完成")
        if (redo && (!decision.taskIds.includes(p.task) || !field(p.note, 2000)))
          throw Error("请选择返工任务并填写修改要求")
        await s.resolveDecision({
          decisionId: p.decision,
          kind: "select_option",
          selectedOptionId: field(p.option),
          instruction: field(p.note, 2000, true),
          idempotencyKey: "human-" + p.decision,
        })
        if (redo && !decision.resolvedAt)
          await s.reviewTask({
            taskId: p.task,
            managerMemberId: room.rootManagerMemberId!,
            decision: "rework",
            human: true,
            note: p.note,
          })
        if (lean && !busy()) await advance(s, id)
        break
      case "archive":
        this.stop(id)
        await s.archiveRoom(id)
        break
      case "restore":
        await s.unarchiveRoom(id)
        break
      case "artifact": {
        const a = s.getArtifact(field(p.artifact))
        if (a.roomId !== id || !/^[a-f0-9]{64}$/.test(a.sha256)) throw Error("产物不可用")
        const path = join(this.data, "artifacts", "blobs", a.sha256)
        if (!existsSync(path)) throw Error("产物文件不存在")
        return { text: readFileSync(path, "utf8") }
      }
      default:
        throw Error("未知操作")
    }
    for (const j of this.jobs.values()) if (!this.valid(j.e)) j.controller.abort()
    return this.snapshot(id)
  }
}
