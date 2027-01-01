import assert from "node:assert/strict"
import { test } from "node:test"
import {
  extractAsk,
  extractRestate,
  normalizeAnswers,
  clarifySummaryPrompt,
  summaryNote,
  type Clarification,
} from "../src/clarify.ts"

function record(questions: Clarification["questions"]): Clarification {
  return {
    id: "clar_1",
    room: "room_1",
    run: null,
    idx: null,
    member: "mem_1",
    source: "chat",
    revision: 1,
    status: "ask",
    original: "优化体验",
    current: 0,
    questions,
    answers: [],
    summary: null,
    error: "",
    runId: null,
    createdAt: 0,
    updatedAt: 0,
  }
}

test("模型给出重复问题 ID 时服务端保证唯一，不共享答案且拒绝重复回答 ID", () => {
  const parsed = extractAsk(
    "ASK " +
      JSON.stringify({
        questions: [
          { id: "q1", question: "第一题", options: [{ label: "是" }, { label: "否" }] },
          { id: "q1", question: "第二题", options: [{ label: "是" }, { label: "否" }] },
        ],
      }),
  )
  assert.deepEqual(
    parsed.questions.map((q) => q.id),
    ["q1", "q1-2"],
  )
  const r = record(parsed.questions)
  assert.throws(() => normalizeAnswers(r, [{ id: "q1", choice: "option", option: 0 }], true), /第 2 题/)
  assert.equal(normalizeAnswers(r, [{ id: "q1", choice: "option", option: 0 }], false).length, 1)
  assert.throws(
    () =>
      normalizeAnswers(
        r,
        [
          { id: "q1", choice: "option", option: 0 },
          { id: "q1", choice: "option", option: 0 },
        ],
        true,
      ),
    /答案格式无效/,
  )
  assert.throws(
    () =>
      normalizeAnswers(
        r,
        [
          { id: "q1", choice: "option", option: null },
          { id: "q1-2", choice: "option", option: 0 },
        ],
        true,
      ),
    /选项无效/,
  )
  const duplicateRecord = record([
    { id: "dup", question: "旧题一", options: [{ label: "是" }] },
    { id: "dup", question: "旧题二", options: [{ label: "否" }] },
  ])
  assert.throws(
    () => normalizeAnswers(duplicateRecord, [{ id: "dup", choice: "option", option: 0 }], true),
    /问题已失效/,
  )
})

test("代码围栏包裹的 ASK 与 RESTATE 不残留空代码块", () => {
  const ask = 'ASK ' + JSON.stringify({ questions: [{ id: "q1", question: "范围？", options: ["只改视觉", "含玩法"] }] })
  const fenced = extractAsk("我先确认一下。\n```json\n" + ask + "\n```")
  assert.equal(fenced.questions.length, 1)
  assert.equal(fenced.text, "我先确认一下。")
  assert.equal(extractAsk("```json\n" + ask + "\n```").text, "")
  const restate = extractRestate('```json\nRESTATE {"goal":"只改视觉","points":[{"label":"范围","text":"只改视觉"}]}\n```')
  assert.equal(restate.summary?.goal, "只改视觉")
  assert.equal(restate.text, "")
})

test("选项 detail 进入复述上下文，长答案不被静默截断，空或损坏的 RESTATE 失败关闭", () => {
  const questions = Array.from({ length: 5 }, (_, i) => ({
    id: "q" + (i + 1),
    question: "问题 " + (i + 1),
    options: [
      { label: "方案 " + (i + 1), detail: "关键约束详情-" + (i + 1) },
      { label: "其他" },
    ],
  }))
  const answers = questions.map((q, i) => ({
    id: q.id,
    choice: (i === 1 ? "custom" : "option") as "custom" | "option",
    option: i === 1 ? null : 0,
    text: i === 1 ? "末尾答案" + "长".repeat(1990) + "END" : "方案 " + (i + 1),
  }))
  const prompt = clarifySummaryPrompt({ ...record(questions), answers })
  assert.match(prompt, /关键约束详情-1/)
  assert.match(prompt, /关键约束详情-5/)
  assert.match(prompt, /末尾答案/)
  assert.match(prompt, /END/)
  assert.equal(extractRestate("我无法生成需求复述").summary, null)
  assert.equal(extractRestate('RESTATE {"goal":}').summary, null)
  assert.equal(extractRestate('{"goal":"只改视觉"}')?.summary?.goal, "只改视觉")
  const note = summaryNote({
    goal: "目标" + "细".repeat(4990) + "GOAL_END",
    points: [
      { label: "交付物", text: "产物" + "点".repeat(990) + "POINT_END" },
      { label: "明确不做", text: "不改玩法" },
    ],
    aiDecisions: ["细节"],
    remaining: ["待确认"],
  })
  assert.match(note, /GOAL_END/)
  assert.match(note, /POINT_END/)
  assert.match(note, /不改玩法/)
})
