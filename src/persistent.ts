import { createHash } from "node:crypto"
import { projectStamp } from "./controls.ts"
import type { RoomStore } from "./store.ts"

export const PERSISTENT_SAFETY_CALLS = 1000
export const PERSISTENT_STALL_LIMIT = 3
export const PERSISTENT_MAX_RECOVERIES = 20
export const PERSISTENT_DEFAULT_HOURS = 24
export const PERSISTENT_MIN_HOURS = 1
export const PERSISTENT_MAX_HOURS = 48

export function persistentSignalLabel(signal: string) {
  if (signal === "review") return "最终审查"
  if (signal === "ask") return "规划提问"
  if (signal === "plan_incomplete") return "规划分工格式"
  if (signal.startsWith("missing_files")) return "申报文件缺失"
  if (signal === "timeout") return "单轮超时"
  if (signal === "summary_failed") return "汇总失败"
  if (signal === "call_failed") return "调用失败"
  return signal
}

export function isTransientPersistentError(text: string) {
  const value = String(text || "")
  if (
    /登录|登陆|认证|鉴权|未授权|unauthori[sz]ed|forbidden|\b401\b|\b403\b|api[ _-]?key|apikey|密钥|token.{0,12}(无效|过期|非法|invalid|expired)|额度(?:耗尽|用尽)|余额不足|配额(?:耗尽|用尽)|quota.{0,12}(?:exceeded|exhausted|insufficient|used up)|insufficient[_ ]quota|credit.{0,12}(?:exhausted|insufficient|balance)|billing|付费|账单|permission denied|eacces|eprem|只读文件系统|磁盘.{0,6}(满|空间)|no space|enospc|模型.{0,8}(?:不存在|未找到)|model.{0,8}(?:not found)|接口或模型不存在|\b404\b|缺少 API 地址|没有收到有效交付/i.test(
      value,
    )
  )
    return false
  return /timeout|timed out|超时|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|socket|fetch failed|network|网络|连接.{0,12}(?:失败|中断|重置|断开)|断开|429|rate.?limit|too many requests|overloaded|\b5\d\d\b|temporarily|暂时|暂时不可用|模型服务暂时不可用|请求受限|繁忙|stream|意外中断|额度不足|限流|速率|连接模型服务失败|请求模型超时/i.test(
    value,
  )
}

export function isPersistentTimerRecoverable(kind: string, detail = "") {
  if (kind === "timeout") return true
  if (kind === "summary_failed") return true
  if (kind === "call_failed") return isTransientPersistentError(detail)
  return false
}

export function recordPersistentAttempt(db: RoomStore, runId: string, signal: string, stamp: string) {
  const row = db.get<{ signal: string; stamp: string; count: number }>(
    "SELECT persistent_stall_signal signal,persistent_stall_stamp stamp,persistent_stall_count count FROM runs WHERE id=?",
    runId,
  )
  const count = row && row.stamp === stamp ? Number(row.count) + 1 : 1
  const now = Date.now()
  if (count === 1)
    db.run(
      "UPDATE runs SET persistent_stall_signal=?,persistent_stall_stamp=?,persistent_stall_count=1,persistent_last_progress_at=? WHERE id=?",
      signal,
      stamp,
      now,
      runId,
    )
  else
    db.run(
      "UPDATE runs SET persistent_stall_signal=?,persistent_stall_stamp=?,persistent_stall_count=? WHERE id=?",
      signal,
      stamp,
      count,
      runId,
    )
  return { count, stop: count >= PERSISTENT_STALL_LIMIT }
}

export function incrementPersistentRecovery(db: RoomStore, runId: string) {
  db.run("UPDATE runs SET persistent_recoveries=persistent_recoveries+1 WHERE id=?", runId)
  return Number(
    db.get<{ n: number }>("SELECT persistent_recoveries n FROM runs WHERE id=?", runId)?.n ?? 1,
  )
}

export function resetPersistentStall(db: RoomStore, runId: string) {
  db.run(
    "UPDATE runs SET persistent_stall_signal='',persistent_stall_stamp='',persistent_stall_count=0 WHERE id=?",
    runId,
  )
}

export async function persistentWorldStamp(db: RoomStore, roomId: string, data = "") {
  const dirs = new Set<string>()
  const project = db.get<{ directory: string }>("SELECT directory FROM projects WHERE room=?", roomId)
  if (project?.directory) dirs.add(project.directory)
  const row = db.get<{ state: string }>("SELECT state FROM control_runs WHERE room=?", roomId)
  if (row?.state) {
    try {
      const state = JSON.parse(row.state)
      if (state?.isolation && typeof state.isolation === "object") {
        for (const dir of Object.values(state.isolation.dirs ?? {})) if (typeof dir === "string") dirs.add(dir)
        if (typeof state.isolation.integration === "string") dirs.add(state.isolation.integration)
      }
    } catch {}
  }
  if (!dirs.size) return null
  const skipData = data || db.dataDir || ""
  const parts: string[] = []
  for (const dir of [...dirs].sort()) {
    try {
      parts.push(dir + "=" + (await projectStamp(dir, skipData)))
    } catch {
      return null
    }
  }
  return createHash("sha256").update(parts.join("\n")).digest("hex")
}
