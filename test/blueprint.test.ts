import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "./temp.ts"
import { RoomStore } from "../src/store.ts"
import {
  initBlueprints,
  normalize,
  listTemplates,
  saveTemplate,
  deleteTemplate,
  type Blueprint,
} from "../src/blueprint.ts"

const blank: Blueprint = { roles: [], profiles: [], sessions: [], steps: [] }
const team: Blueprint = {
  roles: [
    { id: "r1", name: "协调", department: "研发", duty: "分解目标", parent: null },
    { id: "r2", name: "开发", department: "研发", duty: "自测", parent: "r1" },
    { id: "vacant", name: "预留", department: "设计", duty: "", parent: null },
  ],
  profiles: [
    { id: "a", runtime: "deepseek-harness", model: "deepseek-v4-pro", effort: "high" },
    { id: "b", runtime: "opencode", model: "deepseek/deepseek-flash", effort: "low" },
  ],
  sessions: [
    { id: "s1", name: "协调员", role: "r1", profile: "a" },
    { id: "s2", name: "前端", role: "r2", profile: "b" },
    { id: "s3", name: "后端", role: "r2", profile: "b" },
    { id: "s4", name: "空闲", role: null, profile: null },
  ],
  steps: [
    { id: "plan", name: "拆分", roles: ["r1"], kind: "plan", input: "goal", instruction: "按接口分工" },
    { id: "work", name: "开发", roles: ["r2"], kind: "work", input: "previous", instruction: "" },
    { id: "ok", name: "核对", roles: [], kind: "gate", input: "all", instruction: "人工确认" },
  ],
}

test("模板允许空白和未绑定岗位，启动检查只针对流程使用的会话", () => {
  assert.deepEqual(normalize(blank), blank)
  assert.throws(() => normalize(blank, true), /步骤/)
  assert.deepEqual(normalize(team, true), team)
  const draft = structuredClone(team)
  draft.sessions[2].profile = null
  assert.deepEqual(normalize(draft), draft)
  assert.throws(() => normalize(draft, true), /后端/)
  draft.steps[1].roles = ["vacant"]
  assert.throws(() => normalize(draft, true), /预留/)
  draft.steps[1].roles = []
  assert.throws(() => normalize(draft, true), /分配岗位/)
  assert.throws(() => normalize({ ...team, steps: [team.steps[2]] }, true), /模型执行/)
})

test("拒绝多层环路、悬挂引用、重复会话、无效工具配置与人工节点派工", () => {
  const [r1, r2, r3] = team.roles
  assert.throws(() => normalize({ ...team, roles: [{ ...r1, parent: r3.id }, r2, { ...r3, parent: r2.id }] }), /成环/)
  assert.throws(() => normalize({ ...team, roles: [r2] }), /上级/)
  assert.throws(() => normalize({ ...team, profiles: [team.profiles[0]] }), /模型配置不存在/)
  assert.throws(() => normalize({ ...team, sessions: [...team.sessions, team.sessions[0]] }), /标识重复/)
  assert.throws(() => normalize({ ...team, profiles: [{ ...team.profiles[0], runtime: "constructor" }] }), /工具/)
  assert.throws(() => normalize({ ...team, profiles: [{ ...team.profiles[0], effort: "ultra" }] }), /推理强度/)
  assert.throws(() => normalize({ ...team, steps: [{ ...team.steps[2], roles: ["r1"] }] }), /人工节点/)
  assert.throws(() => normalize({ ...team, steps: [{ ...team.steps[1], roles: ["r1", "r1"] }] }), /岗位重复/)
  assert.throws(() => normalize({ ...team, steps: [{ ...team.steps[1], roles: ["unknown"] }] }), /岗位不存在/)
})

test("按步骤内各岗位的并行会话数计算调用，人工节点不计费", () => {
  const steps = Array.from({ length: 33 }, (_, i) => ({ ...team.steps[1], id: "m" + i, roles: ["r1", "r2"] }))
  const limit = { ...team, steps: [...steps, team.steps[0], team.steps[2]] }
  assert.deepEqual(normalize(limit, true), limit)
  assert.throws(() => normalize({ ...limit, steps: [...limit.steps, team.steps[1]] }, true), /100/)
})

test("模板持久化只保留设计字段，覆盖与删除检查版本，并阻止同名覆盖", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blueprints-"))
  const path = join(dir, "templates.sqlite")
  let db = await RoomStore.open(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  initBlueprints(db)
  const spec = {
    ...team,
    directory: "nonportable",
    roles: team.roles.map((r) => ({ ...r, extra: true })),
    profiles: team.profiles.map((p) => ({ ...p, login: true })),
    sessions: team.sessions.map((s) => ({ ...s, session: "nonportable" })),
    steps: team.steps.map((s) => ({ ...s, history: ["nonportable"] })),
  }
  const first = saveTemplate(db, { name: " 研发组 ", spec })
  assert.equal(first.name, "研发组")
  assert.equal(first.revision, 1)
  assert.deepEqual(first.spec, team)
  const row = db.get<{ spec: string }>("SELECT spec FROM team_templates WHERE id=?", first.id)
  assert.deepEqual(JSON.parse(row!.spec), team)
  db.close()
  db = await RoomStore.open(path)
  initBlueprints(db)
  assert.deepEqual(listTemplates(db), [first])
  assert.throws(() => saveTemplate(db, { name: "研发组", spec: blank }), /名称已使用/)
  const second = saveTemplate(db, { ...first, name: "新模板", spec: blank })
  assert.equal(second.revision, 2)
  assert.throws(() => saveTemplate(db, first), /刷新/)
  assert.throws(() => deleteTemplate(db, first.id, first.revision), /刷新/)
  assert.deepEqual(listTemplates(db), [second])
  deleteTemplate(db, second.id, second.revision)
  assert.deepEqual(listTemplates(db), [])
  assert.throws(() => saveTemplate(db, second), /刷新/)
})

test("流程依赖必须是有序、唯一的模型步骤，独立分支的空列表保留", () => {
  const spec = structuredClone(team)
  for (const deps of [["work"], ["missing"], ["ok"], ["plan", "plan"]]) {
    spec.steps[1].dependsOn = deps
    assert.throws(() => normalize(spec, true), /依赖/)
  }
  spec.steps[1].dependsOn = []
  assert.deepEqual(normalize(spec, true), spec)
  spec.steps[2].dependsOn = ["work"]
  assert.throws(() => normalize(spec, true), /依赖/)
})

test("岗位技能校验拒绝未知、重复、超长内容并兼容旧模板", () => {
  const role = { id: "a", name: "A", department: "", duty: "", parent: null }
  const parse = (extra: object) => normalize({ roles: [{ ...role, ...extra }], profiles: [], sessions: [], steps: [] }).roles[0]
  assert.deepEqual(parse({}), role)
  assert.deepEqual(parse({ skills: [], skillNotes: "  " }), role)
  for (const skills of [["unknown"], ["art", "art"], "playtest", null]) assert.throws(() => parse({ skills }))
  assert.throws(() => parse({ skillNotes: "x".repeat(4001) }))
})
