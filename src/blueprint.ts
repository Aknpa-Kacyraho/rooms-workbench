import { randomUUID } from "node:crypto"
import { isRuntime, validateSelection } from "./cli.ts"
import type { RoomStore } from "./store.ts"
import type { RuntimeKind } from "./types.ts"

import { normalizeSkills, type RoleSkills } from "./game-skills.ts"

export type Blueprint = {
  roles: (RoleSkills & { id: string; name: string; department: string; duty: string; parent: string | null })[]
  profiles: { id: string; runtime: RuntimeKind; model: string; effort: string }[]
  sessions: { id: string; name: string; role: string | null; profile: string | null }[]
  steps: {
    id: string
    name: string
    roles: string[]
    dependsOn?: string[]
    instruction: string
    input: "previous" | "all" | "goal"
    kind: "plan" | "work" | "summary" | "gate"
  }[]
}
export type Template = { id: string; name: string; revision: number; spec: Blueprint }

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("团队数据格式不正确")
  return value as Record<string, unknown>
}

function text(value: unknown, label: string, max: number, required = false): string {
  if (!required && value === undefined) return ""
  if (typeof value !== "string" || value.includes("\0") || value.length > max || (required && !value.trim()))
    throw Error(label + "不能为空或超过 " + max + " 字")
  return value.trim()
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw Error("团队标识格式错误")
  return value
}

function items(raw: unknown, label: string) {
  if (!Array.isArray(raw) || raw.length > 64) throw Error(label + "应为最多 64 项的列表")
  const ids = new Set<string>()
  return Array.from(raw, (item) => {
    const fields = record(item)
    const id = identifier(fields.id)
    if (ids.has(id)) throw Error(label + "标识重复")
    ids.add(id)
    return { id, fields }
  })
}

function reference(value: unknown, ids: Set<string>, label: string): string | null {
  if (value === null || value === undefined) return null
  const id = identifier(value)
  if (!ids.has(id)) throw Error(label + "不存在")
  return id
}

export function dependencies(spec: Blueprint, idx: number): number[] {
  const ids = spec.steps[idx].dependsOn
  if (ids) return ids.map((id) => spec.steps.findIndex((t) => t.id === id))
  for (let i = idx - 1; i >= 0; i--) if (spec.steps[i].kind !== "gate") return [i]
  return []
}
export function ancestors(spec: Blueprint, idx: number) {
  const parents = new Set(dependencies(spec, idx))
  for (const i of parents) for (const parent of dependencies(spec, i)) parents.add(parent)
  return parents
}

export function normalize(raw: unknown, runnable = false): Blueprint {
  const source = record(raw)
  const roleRows = items(source.roles, "岗位")
  const roleIds = new Set(roleRows.map((r) => r.id))
  const roles = roleRows.map(({ id, fields: r }) => {
    const name = text(r.name, "岗位名", 40, true)
    let skills
    try {
      skills = normalizeSkills(r)
    } catch (err) {
      throw Error("岗位「" + name + "」：" + (err instanceof Error ? err.message : "技能配置无效"))
    }
    return {
      id,
      name,
      department: text(r.department, "部门", 40),
      ...skills,
      duty: text(r.duty, "职责", 600),
      parent: reference(r.parent, roleIds, "上级岗位"),
    }
  })
  const positions = new Map(roles.map((r) => [r.id, r]))
  for (const role of roles) {
    const visited = new Set<string>()
    let cursor: string | null = role.id
    while (cursor !== null) {
      if (visited.has(cursor)) throw Error("岗位「" + role.name + "」的汇报关系成环")
      visited.add(cursor)
      cursor = positions.get(cursor)!.parent
    }
  }
  const profiles = items(source.profiles, "模型配置").map(({ id, fields: p }) => {
    if (typeof p.runtime !== "string" || !isRuntime(p.runtime)) throw Error("请选择有效工具")
    const runtime = p.runtime as RuntimeKind
    const model = text(p.model, "模型名称", 160)
    const effort = text(p.effort, "推理强度", 40)
    validateSelection(runtime, model, effort)
    return { id, runtime, model, effort }
  })
  const profileIds = new Set(profiles.map((p) => p.id))
  const sessions = items(source.sessions, "会话").map(({ id, fields: s }) => ({
    id,
    name: text(s.name, "会话名", 48, true),
    role: reference(s.role, roleIds, "会话的岗位"),
    profile: reference(s.profile, profileIds, "会话的模型配置"),
  }))
  if (new Set(sessions.map((s) => s.name)).size !== sessions.length) throw Error("请给同一团队的会话设置不同的名称")
  let calls = 0
  const previous = new Set<string>()
  const steps = items(source.steps, "步骤").map(({ id, fields: s }) => {
    const name = text(s.name, "步骤名", 60, true)
    const kind = s.kind
    const input = s.input
    if (kind !== "plan" && kind !== "work" && kind !== "summary" && kind !== "gate")
      throw Error("步骤「" + name + "」类型无效")
    if (input !== "previous" && input !== "all" && input !== "goal") throw Error("步骤「" + name + "」输入来源无效")
    if (!Array.isArray(s.roles) || s.roles.length > 64) throw Error("步骤「" + name + "」岗位列表无效")
    let dependsOn: string[] | undefined
    if (s.dependsOn !== undefined) {
      if (kind === "gate" || !Array.isArray(s.dependsOn) || s.dependsOn.length > 64)
        throw Error("步骤「" + name + "」依赖无效")
      dependsOn = Array.from(s.dependsOn, identifier)
      if (new Set(dependsOn).size !== dependsOn.length || dependsOn.some((dep) => !previous.has(dep)))
        throw Error("步骤「" + name + "」只能依赖排在前面的模型步骤，且不得重复")
    }
    if (kind !== "gate") previous.add(id)
    const assigned = Array.from(s.roles, identifier)
    if (kind === "gate" && assigned.length) throw Error("人工节点不分配岗位")
    if (new Set(assigned).size !== assigned.length) throw Error("步骤「" + name + "」岗位重复")
    if (runnable && kind !== "gate" && !assigned.length) throw Error("请给步骤「" + name + "」分配岗位")
    for (const rid of assigned) {
      const role = positions.get(rid)
      if (!role) throw Error("步骤「" + name + "」的岗位不存在")
      if (!runnable) continue
      const group = sessions.filter((session) => session.role === rid)
      if (!group.length) throw Error("岗位「" + role.name + "」尚未绑定会话")
      const missing = group.find((session) => !session.profile)
      if (missing) throw Error("会话「" + missing.name + "」尚未绑定模型配置")
      calls += group.length
      if (calls > 100) throw Error("流程预计超过 100 次调用，请减少步骤或并行会话")
    }
    return {
      id,
      name,
      roles: assigned,
      ...(dependsOn ? { dependsOn } : {}),
      instruction: text(s.instruction, "步骤指令", 2000),
      input,
      kind,
    } satisfies Blueprint["steps"][number]
  })
  if (runnable && !calls) throw Error("请至少添加一个由模型执行的步骤")
  return { roles, profiles, sessions, steps }
}

export function initBlueprints(store: RoomStore) {
  store.exec(`CREATE TABLE IF NOT EXISTS team_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    revision INTEGER NOT NULL,
    spec TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
}

export function listTemplates(store: RoomStore): Template[] {
  return store
    .all<{ id: string; name: string; revision: number; spec: string }>(
      "SELECT id,name,revision,spec FROM team_templates ORDER BY updated_at DESC, rowid DESC",
    )
    .map((row) => ({ ...row, spec: normalize(JSON.parse(row.spec)) }))
}

function checkRevision(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw Error("请先刷新模板版本")
}

export function saveTemplate(
  store: RoomStore,
  p: { id?: string; name: string; revision?: number; spec: unknown },
): Template {
  const name = text(p.name, "模板名", 60, true)
  const spec = normalize(p.spec)
  const creating = p.id === undefined || p.id === null || p.id === ""
  const id = creating ? randomUUID() : identifier(p.id)
  return store.transaction(() => {
    if (store.get("SELECT 1 FROM team_templates WHERE name=? AND id<>?", name, id))
      throw Error("模板名称已使用，请更换名称")
    if (creating) {
      store.run(
        "INSERT INTO team_templates(id,name,revision,spec,updated_at) VALUES(?,?,1,?,?)",
        id,
        name,
        JSON.stringify(spec),
        Date.now(),
      )
      return { id, name, revision: 1, spec }
    }
    checkRevision(p.revision)
    const updated = store.run(
      "UPDATE team_templates SET name=?,revision=revision+1,spec=?,updated_at=? WHERE id=? AND revision=?",
      name,
      JSON.stringify(spec),
      Date.now(),
      id,
      p.revision,
    )
    if (!updated.changes) throw Error("模板已更新或删除，请刷新列表")
    return { id, name, revision: p.revision + 1, spec }
  })
}

export function deleteTemplate(store: RoomStore, id: string, revision: number): void {
  checkRevision(revision)
  const removed = store.run("DELETE FROM team_templates WHERE id=? AND revision=?", identifier(id), revision)
  if (!removed.changes) throw Error("模板已更新或删除，请刷新列表")
}
