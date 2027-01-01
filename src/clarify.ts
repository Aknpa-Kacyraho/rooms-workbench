import { randomUUID } from "node:crypto"
import type { RoomStore } from "./store.ts"
import { clip } from "./handoff.ts"

export type ClarifyOption = { label: string; detail?: string }
export type ClarifyQuestion = { id: string; question: string; why?: string; options: ClarifyOption[] }
export type ClarifyAnswer = { id: string; choice: "option" | "custom" | "ai"; option: number | null; text: string }
export type ClarifyPoint = { label: string; text: string }
export type ClarifySummary = { goal: string; points: ClarifyPoint[]; aiDecisions: string[]; remaining: string[] }
export type ClarifyStatus = "ask" | "summary" | "confirm" | "summary_failed" | "approved" | "cancelled"

export type Clarification = {
  id: string
  room: string
  run: string | null
  idx: number | null
  member: string
  source: "plan" | "chat"
  revision: number
  status: ClarifyStatus
  original: string
  current: number
  questions: ClarifyQuestion[]
  answers: ClarifyAnswer[]
  summary: ClarifySummary | null
  error: string
  runId: string | null
  createdAt: number
  updatedAt: number
}

type Row = {
  id: string
  room: string
  run: string | null
  idx: number | null
  member: string
  source: string
  revision: number
  status: string
  original: string
  current: number
  questions: string
  answers: string
  summary: string | null
  error: string | null
  run_id: string | null
  created_at: number
  updated_at: number
}

const ACTIVE = "('ask','summary','confirm','summary_failed')"
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

export function initClarify(db: RoomStore) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS clarifications(" +
      "id TEXT PRIMARY KEY, room TEXT REFERENCES rooms(id), run TEXT, idx INTEGER, member TEXT REFERENCES members(id)," +
      "source TEXT NOT NULL DEFAULT 'chat', revision INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, original TEXT NOT NULL," +
      "current INTEGER NOT NULL DEFAULT 0, questions TEXT NOT NULL DEFAULT '[]', answers TEXT NOT NULL DEFAULT '[]'," +
      "summary TEXT, error TEXT, run_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS clarify_room ON clarifications(room, created_at);",
  )
}

function map(row: Row | undefined): Clarification | undefined {
  if (!row) return undefined
  let questions: ClarifyQuestion[] = []
  let answers: ClarifyAnswer[] = []
  let summary: ClarifySummary | null = null
  try {
    questions = JSON.parse(row.questions || "[]")
  } catch {}
  try {
    answers = JSON.parse(row.answers || "[]")
  } catch {}
  try {
    summary = row.summary ? JSON.parse(row.summary) : null
  } catch {}
  return {
    id: row.id,
    room: row.room,
    run: row.run || null,
    idx: row.idx === null || row.idx === undefined ? null : Number(row.idx),
    member: row.member,
    source: row.source === "plan" ? "plan" : "chat",
    revision: Number(row.revision) || 0,
    status: (row.status as ClarifyStatus) || "ask",
    original: row.original || "",
    current: Number(row.current) || 0,
    questions: Array.isArray(questions) ? questions : [],
    answers: Array.isArray(answers) ? answers : [],
    summary: summary && typeof summary.goal === "string" ? summary : null,
    error: row.error || "",
    runId: row.run_id || null,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  }
}

export function getClarification(db: RoomStore, id: string): Clarification | undefined {
  return map(db.get<Row>("SELECT * FROM clarifications WHERE id=?", id))
}

export function activeClarification(db: RoomStore, roomId: string): Clarification | undefined {
  return map(
    db.get<Row>(
      `SELECT * FROM clarifications WHERE room=? AND status IN ${ACTIVE} ORDER BY created_at DESC LIMIT 1`,
      roomId,
    ),
  )
}

export function recoverClarify(db: RoomStore, now = Date.now()) {
  db.run(
    "UPDATE clarifications SET status='summary_failed', error=?, updated_at=? WHERE status='summary'",
    "应用已重启，请重新生成需求复述",
    now,
  )
}

function normalizeQuestions(raw: unknown): ClarifyQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: ClarifyQuestion[] = []
  const used = new Set<string>()
  for (const item of raw) {
    if (out.length >= 5) break
    if (!item || typeof item !== "object") continue
    const value = item as Record<string, unknown>
    const question = clip(text(value.question) || text(value.title) || text(value.prompt) || text(value.q), 240)
    if (!question) continue
    const options: ClarifyOption[] = []
    if (Array.isArray(value.options)) {
      for (const entry of value.options) {
        if (options.length >= 5) break
        if (typeof entry === "string") {
          const label = clip(entry.trim(), 100)
          if (label) options.push({ label })
          continue
        }
        if (!entry || typeof entry !== "object") continue
        const option = entry as Record<string, unknown>
        const label = clip(text(option.label) || text(option.text) || text(option.value), 100)
        if (!label) continue
        const detail = clip(text(option.detail) || text(option.description), 200)
        options.push(detail ? { label, detail } : { label })
      }
    }
    if (!options.length) continue
    const why = clip(text(value.why) || text(value.reason), 240)
    const base = clip(text(value.id), 40) || "q" + (out.length + 1)
    let id = base
    for (let n = 2; used.has(id); n++) id = clip(base, 36) + "-" + n
    used.add(id)
    out.push({ id, question, ...(why ? { why } : {}), options })
  }
  return out
}

const fenceOnly = (line: string) => /^\s*`{3,}[a-z0-9_-]*\s*$/i.test(line)
function dropFenceBefore(kept: string[]) {
  while (kept.length && (!kept[kept.length - 1].trim() || fenceOnly(kept[kept.length - 1]))) kept.pop()
}
export function extractAsk(source: string): { text: string; questions: ClarifyQuestion[] } {
  const kept: string[] = []
  let questions: ClarifyQuestion[] = []
  let skipClosingFence = false
  for (const line of String(source || "").split(/\r?\n/)) {
    if (skipClosingFence) {
      skipClosingFence = false
      if (fenceOnly(line)) continue
    }
    const candidate = line
      .trim()
      .replace(/^`{1,3}(?:json)?\s*/i, "")
      .replace(/\s*`{1,3}$/, "")
    const hit = candidate.match(/^ASK\s+(\{.*\})$/)
    if (!hit || questions.length) {
      kept.push(line)
      continue
    }
    try {
      const value = JSON.parse(hit[1])
      const parsed = normalizeQuestions(value?.questions ?? value?.items ?? (Array.isArray(value) ? value : []))
      if (!parsed.length) throw Error()
      questions = parsed
      dropFenceBefore(kept)
      skipClosingFence = true
    } catch {
      kept.push(line)
    }
  }
  return { text: kept.join("\n").trim(), questions }
}

export function openClarification(
  db: RoomStore,
  input: {
    roomId: string
    memberId: string
    source: "plan" | "chat"
    original: string
    questions: ClarifyQuestion[]
    run?: string | null
    idx?: number | null
    revision?: number
  },
  now = Date.now(),
): Clarification {
  if (!input.questions.length) throw Error("没有有效的澄清问题")
  const existing = activeClarification(db, input.roomId)
  if (existing) throw Error("当前已有待确认的需求澄清")
  const id = "clar_" + randomUUID().replaceAll("-", "").slice(0, 16)
  db.run(
    "INSERT INTO clarifications(id,room,run,idx,member,source,revision,status,original,current,questions,answers,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    id,
    input.roomId,
    input.run ?? null,
    input.idx ?? null,
    input.memberId,
    input.source,
    input.revision ?? 0,
    "ask",
    clip(input.original.trim(), 20000),
    0,
    JSON.stringify(input.questions),
    "[]",
    now,
    now,
  )
  return getClarification(db, id)!
}

function normalizeSummary(value: unknown, fallback: string): ClarifySummary | null {
  const goal = clip(text((value as any)?.goal) || fallback, 5000)
  if (!goal) return null
  const points: ClarifyPoint[] = []
  const rawPoints = (value as any)?.points
  if (Array.isArray(rawPoints)) {
    for (const item of rawPoints) {
      if (points.length >= 8) break
      if (typeof item === "string" && item.trim()) {
        points.push({ label: "要点", text: clip(item.trim(), 1000) })
        continue
      }
      if (!item || typeof item !== "object") continue
      const label = clip(text(item.label) || text(item.name), 40) || "要点"
      const body = clip(text(item.text) || text(item.value), 1000)
      if (body) points.push({ label, text: body })
    }
  }
  if (!points.length) points.push({ label: "我的理解", text: clip(goal, 1200) })
  const list = (raw: unknown) =>
    Array.isArray(raw)
      ? raw
          .map((item) => clip(text(item), 500))
          .filter(Boolean)
          .slice(0, 8)
      : []
  return {
    goal,
    points,
    aiDecisions: list((value as any)?.aiDecisions ?? (value as any)?.decisions ?? (value as any)?.assumptions),
    remaining: list((value as any)?.remaining ?? (value as any)?.openQuestions),
  }
}

export function extractRestate(source: string): { text: string; summary: ClarifySummary | null } {
  const raw = String(source || "")
  const kept: string[] = []
  let summary: ClarifySummary | null = null
  let skipClosingFence = false
  for (const line of raw.split(/\r?\n/)) {
    if (skipClosingFence) {
      skipClosingFence = false
      if (fenceOnly(line)) continue
    }
    const candidate = line
      .trim()
      .replace(/^`{1,3}(?:json)?\s*/i, "")
      .replace(/\s*`{1,3}$/, "")
    const hit = candidate.match(/^RESTATE\s+(\{.*\})$/)
    if (!hit || summary) {
      kept.push(line)
      continue
    }
    try {
      const parsed = normalizeSummary(JSON.parse(hit[1]), "")
      if (!parsed) throw Error()
      summary = parsed
      dropFenceBefore(kept)
      skipClosingFence = true
    } catch {
      kept.push(line)
    }
  }
  if (!summary) {
    const candidate = raw.trim().replace(/^`{3}(?:json)?\s*/i, "").replace(/\s*`{3}$/i, "")
    if (candidate.startsWith("{")) {
      try {
        summary = normalizeSummary(JSON.parse(candidate), "")
      } catch {}
    }
  }
  return { text: kept.join("\n").trim(), summary }
}

function normalizeAnswer(record: Clarification, raw: any, complete: boolean): ClarifyAnswer | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const question = record.questions.find((q) => q.id === raw.id)
  if (!question) return undefined
  const choice = raw.choice === "option" || raw.choice === "custom" || raw.choice === "ai" ? raw.choice : ""
  if (!choice) return undefined
  if (choice === "ai") return { id: question.id, choice, option: null, text: "交给 AI 决定" }
  if (choice === "option") {
    const index = raw.option
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= question.options.length) {
      if (complete) throw Error("选项无效，请重新选择")
      return undefined
    }
    return { id: question.id, choice, option: index, text: question.options[index].label }
  }
  const custom = text(raw.text)
  if (!custom) {
    if (complete) throw Error("请填写自定义答案，或选择一个选项")
    return undefined
  }
  return { id: question.id, choice, option: null, text: clip(custom, 2000) }
}

export function normalizeAnswers(record: Clarification, raw: unknown, complete = true): ClarifyAnswer[] {
  const questionIds = new Set<string>()
  for (const question of record.questions) {
    if (questionIds.has(question.id)) throw Error("需求问题已失效，请取消后重新发起澄清")
    questionIds.add(question.id)
  }
  const byId = new Map<string, any>()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object" || typeof (item as any).id !== "string") continue
      const id = (item as any).id
      if (byId.has(id)) throw Error("答案格式无效，请重新作答")
      byId.set(id, item)
    }
  }
  const out: ClarifyAnswer[] = []
  for (const [index, question] of record.questions.entries()) {
    const answer = normalizeAnswer(record, byId.get(question.id), complete)
    if (!answer) {
      if (complete) throw Error("请先回答第 " + (index + 1) + " 题")
      continue
    }
    out.push(answer)
  }
  return out
}

export function saveClarifyDraft(db: RoomStore, id: string, rawAnswers: unknown, current: unknown, now = Date.now()) {
  const record = getClarification(db, id)
  if (!record) throw Error("需求确认已不存在")
  if (record.status !== "ask") throw Error("需求确认状态已更新")
  const answers = normalizeAnswers(record, rawAnswers, false)
  const index = Number(current)
  const next = Number.isInteger(index) ? Math.max(0, Math.min(record.questions.length - 1, index)) : record.current
  db.run(
    "UPDATE clarifications SET answers=?, current=?, updated_at=? WHERE id=? AND status='ask'",
    JSON.stringify(answers),
    next,
    now,
    id,
  )
  return getClarification(db, id)!
}

export function submitClarifyAnswers(db: RoomStore, id: string, rawAnswers: unknown, now = Date.now()) {
  const record = getClarification(db, id)
  if (!record) throw Error("需求确认已不存在")
  if (record.status !== "ask" && record.status !== "summary_failed") throw Error("需求确认状态已更新")
  const answers = normalizeAnswers(record, rawAnswers, true)
  db.run(
    "UPDATE clarifications SET answers=?, status='summary', summary=NULL, error=NULL, updated_at=? WHERE id=?",
    JSON.stringify(answers),
    now,
    id,
  )
  return getClarification(db, id)!
}

export function failClarifySummary(db: RoomStore, id: string, error: string, now = Date.now()) {
  db.run(
    "UPDATE clarifications SET status='summary_failed', error=?, updated_at=? WHERE id=? AND status='summary'",
    clip(error, 500),
    now,
    id,
  )
}

export function completeClarifySummary(db: RoomStore, id: string, source: string, now = Date.now()): Clarification | null {
  const record = getClarification(db, id)
  if (!record || record.status !== "summary") return null
  const parsed = extractRestate(source)
  const summary = parsed.summary
  if (!summary) {
    failClarifySummary(db, id, "没有收到有效的需求复述，请重试")
    return getClarification(db, id) || null
  }
  db.run(
    "UPDATE clarifications SET status='confirm', summary=?, error=NULL, updated_at=? WHERE id=? AND status='summary'",
    JSON.stringify(summary),
    now,
    id,
  )
  return getClarification(db, id) || null
}

export function reviseClarify(db: RoomStore, id: string, now = Date.now()) {
  const record = getClarification(db, id)
  if (!record) throw Error("需求确认已不存在")
  if (record.status !== "confirm" && record.status !== "summary_failed") throw Error("当前无需修改答案")
  db.run(
    "UPDATE clarifications SET status='ask', summary=NULL, error=NULL, updated_at=? WHERE id=?",
    now,
    id,
  )
  return getClarification(db, id)!
}

export function approveClarify(db: RoomStore, id: string, goal: string, now = Date.now()) {
  const record = getClarification(db, id)
  if (!record) throw Error("需求确认已不存在")
  if (record.status !== "confirm" || !record.summary) throw Error("请先确认需求复述")
  const nextGoal = clip(text(goal) || record.summary.goal, 5000)
  if (!nextGoal) throw Error("需求目标不能为空")
  const summary = { ...record.summary, goal: nextGoal }
  db.run(
    "UPDATE clarifications SET status='approved', summary=?, error=NULL, updated_at=? WHERE id=? AND status='confirm'",
    JSON.stringify(summary),
    now,
    id,
  )
  return getClarification(db, id)!
}

export function setClarifyRun(db: RoomStore, id: string, runId: string) {
  db.run("UPDATE clarifications SET run_id=? WHERE id=?", runId, id)
}

export function cancelClarify(db: RoomStore, id: string, now = Date.now()) {
  const record = getClarification(db, id)
  if (!record) throw Error("需求确认已不存在")
  if (record.status === "approved") throw Error("需求已确认")
  if (record.status !== "cancelled") {
    db.run("UPDATE clarifications SET status='cancelled', updated_at=? WHERE id=?", now, id)
  }
  return getClarification(db, id)!
}

export function summaryNote(summary: ClarifySummary) {
  const lines = ["用户已审核确认本轮需求复述，请据此制定执行计划，不要再次向用户提问确认，也不要重复输出 ASK。"]
  lines.push("确认目标：" + summary.goal)
  for (const point of summary.points) lines.push("- " + point.label + "：" + point.text)
  if (summary.aiDecisions.length) lines.push("用户授权 AI 自行决定：" + summary.aiDecisions.join("；"))
  if (summary.remaining.length) lines.push("仍需注意的不确定项：" + summary.remaining.join("；"))
  return clip(lines.join("\n"), 24000)
}

export function clarifySummaryPrompt(record: Clarification) {
  const answers = new Map(record.answers.map((answer) => [answer.id, answer]))
  const qa = record.questions
    .map((question, index) => {
      const answer = answers.get(question.id)
      const detail = answer?.choice === "option" ? question.options[answer.option ?? -1] : undefined
      const value = !answer
        ? "未回答"
        : answer.choice === "ai"
          ? "交给 AI 自行决定"
          : answer.choice === "option"
            ? "选择：" +
              (detail
                ? detail.label + (detail.detail ? "（" + detail.detail + "）" : "")
                : answer.text)
            : "自己填写：" + answer.text
      return `第 ${index + 1} 题：${question.question}\n回答：${value}`
    })
    .join("\n")
  return [
    "你是本轮任务的主策。用户刚回答了需求澄清问题。请只根据用户原始请求与问答，用你自己的话复述你理解的本轮要交付成果，供用户审核。",
    "不要调用任何工具，不要修改项目，不要开始派工，也不要继续追问；只输出下面这一行合法 JSON（单行，不要代码块、不要其它文字）：",
    'RESTATE {"goal":"完整的目标陈述，包含交付物、工作范围和验收标准","points":[{"label":"目标","text":"..."},{"label":"交付物","text":"..."},{"label":"工作范围","text":"..."},{"label":"验收标准","text":"..."},{"label":"明确不做","text":"..."}],"aiDecisions":["用户没有指定、授权你自行决定的细节"],"remaining":["仍未确定且会影响的点，没有则省略"]}',
    "规则：必须区分【用户明确要求的】【用户授权 AI 决定的】【仍未解决的不确定项】；不要把猜测写成用户已确认的要求；根据任务省略无关的 points；每点简洁，总字数约 150–400 字；goal 会作为后续流程目标，必须能独立表达用户想要的成果。",
    "用户原始请求：\n" + clip(record.original, 20000),
    "问答记录：\n" + clip(qa, 18000),
  ].join("\n")
}
