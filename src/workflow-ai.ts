import { selectedSkills } from "./game-skills.ts"
import { randomUUID } from "node:crypto"
import type { Blueprint } from "./blueprint.ts"
import { FINAL_QA_INSTRUCTION, INTEGRATE_INSTRUCTION, isQaRole, isReviewerRole } from "./flow.ts"

type Role = Blueprint["roles"][number]
type Seat = Blueprint["sessions"][number]
type Profile = Blueprint["profiles"][number]
type Step = Blueprint["steps"][number]

export type WorkflowManager = { role: Role; seat: Seat; profile: Profile; login: boolean }

const reservedStepNames = new Set(["集成构建", "最终复验", "最终审查", "交付验收", "最终验收"])
export const SKELETON_PLAN_INSTRUCTION =
  "每轮启动时先读取当前项目的最新现状（目录与入口、构建/测试命令、已有接口与文档）和本轮用户目标，识别本轮需要完成的工作；只制定本轮执行计划，不修改文件。按下游执行岗位的职责与文件边界拆分具体任务，写清共用约定、接口、交付物与验证要求，并为每个下游执行会话输出可执行的 TASK；不要照搬上一轮计划，也不要给 QA/审查官分配 TASK。"

export const MAX_MANAGER_STEPS = 12

export function workflowManager(spec: Blueprint, logins: string[] = []): WorkflowManager | undefined {
  const profiles = new Map(spec.profiles.map((item) => [item.id, item]))
  const seats = spec.sessions.filter((seat) => seat.profile && profiles.has(seat.profile))
  const roots = spec.roles.filter((role) => role.parent === null && !isReviewerRole(role) && !isQaRole(role))
  const candidates = roots
    .map((role) => ({ role, seat: seats.find((seat) => seat.role === role.id) }))
    .filter((item): item is { role: Role; seat: Seat } => !!item.seat)
  const picked =
    candidates.find((item) => /主策|manager|项目经理|project\s*lead/i.test(item.role.name)) ||
    candidates.find((item) => /负责人|\blead\b/i.test(item.role.name)) ||
    candidates.find((item) => /主策|manager|规划|拆解|分工|管理团队/i.test(item.role.duty)) ||
    candidates[0]
  if (!picked) return undefined
  const profile = profiles.get(picked.seat.profile!)!
  return { role: picked.role, seat: picked.seat, profile, login: logins.includes(picked.seat.id) }
}

export function staffedRoles(spec: Blueprint) {
  const profiles = new Set(spec.profiles.map((item) => item.id))
  return spec.roles.filter((role) => spec.sessions.some((seat) => seat.role === role.id && seat.profile && profiles.has(seat.profile)))
}

export function buildWorkflowPrompt(spec: Blueprint, manager: WorkflowManager) {
  const staffed = staffedRoles(spec)
  const roleName = new Map(spec.roles.map((role) => [role.id, role.name]))
  const available = staffed.filter((role) => !isReviewerRole(role) && !isQaRole(role))
  const managed = staffed.filter((role) => isReviewerRole(role) || isQaRole(role))
  const roster = available
    .map((role) => {
      const seats = spec.sessions.filter((seat) => seat.role === role.id && seat.profile)
      const models = seats
        .map((seat) => {
          const profile = spec.profiles.find((item) => item.id === seat.profile)
          return seat.name + "（" + (profile ? profile.runtime + (profile.model ? " " + profile.model : "") : "未绑定模型") + "）"
        })
        .join("、")
      const department = role.department ? "｜部门：" + role.department : ""
      const skills = role.skills?.length ? "｜固定技能：" + selectedSkills(role).map((s) => s.name).join("、") : ""
      return (
        "- " + role.name + "｜上级：" + (role.parent ? roleName.get(role.parent) || "?" : "无（顶层）") +
        department + "｜职责：" + (role.duty || "未填写") + skills + "｜会话：" + models
      )
    })
    .join("\n")
  const blocked = spec.roles
    .filter((role) => !staffed.some((item) => item.id === role.id))
    .map((role) => role.name + "（未绑定会话，不可分配）")
    .join("、")
  const exampleWorkers = available.filter((role) => role.id !== manager.role.id).map((role) => role.name)
  const example = {
    steps: [
      {
        name: "执行计划",
        kind: "plan",
        roles: [manager.role.name],
        instruction: "",
        input: "goal",
      },
      {
        name: "并行实施",
        kind: "work",
        roles: exampleWorkers.length ? exampleWorkers : [manager.role.name],
        instruction: "按本轮执行计划与各岗位 TASK 实施；写清通用的文件边界、协作接口、交付与验证约定，具体文件范围由每轮执行计划确定。",
        input: "all",
        dependsOn: ["执行计划"],
      },
    ],
  }
  return [
    "你是 Rooms 工作台当前团队的主策（Manager）。请只根据下面的岗位、职责、上下级关系、固定技能与会话/模型配置，设计一套可长期复用的工作流程主骨架。它会在多轮任务、不同项目状态下反复使用，不要为某个具体项目当前状态做一次性定制，也不要假设或引用任何项目文件。",
    "",
    "【你的身份】岗位：" + manager.role.name + "；会话：" + manager.seat.name + "；工具：" + manager.profile.runtime + (manager.profile.model ? "；模型：" + manager.profile.model : "") + (manager.profile.effort ? "；推理强度：" + manager.profile.effort : ""),
    "【可分配岗位】（每个岗位都已绑定独立会话；同一步里的多个岗位并行工作）",
    roster || "（没有可分配的执行岗位）",
    blocked ? "【未绑定会话岗位】" + blocked : "",
    managed.length
      ? "【系统自动安排的岗位】" + managed.map((role) => role.name).join("、") + "：这些岗位由工作台在全部执行步骤之后自动安排「集成构建」「最终复验」或「最终审查」，不要把它们写进你生成步骤的 roles 里。"
      : "",
    "",
    "【主骨架设计要求】",
    "1. 第 1 步必须是 kind=plan、名称为「执行计划」的规划步骤，roles 只填主策岗位「" + manager.role.name + "」，input 填 goal。该步骤每轮启动时读取最新项目现状和本轮目标，产出执行计划与分给各执行岗位的 TASK、文件边界、交付物和验证要求；只做规划，不修改文件。它的 instruction 由工作台固定为内置的执行计划说明，可以留空或只写一句通用描述，不要写死任何项目的模块、文件或功能。",
    "2. 不要在步骤名称或指令中写入当前项目的具体模块名、文件路径、功能清单、缺陷或本轮任务。步骤只描述稳定的职责分工、工作阶段、协作边界与通用交付/验证约定。",
    "3. 第 1 步之后只生成可复用的 work 或 summary 步骤，可选生成 gate；不要生成「集成构建」「最终复验」「最终审查」「交付验收」等系统步骤（工作台会自动追加）。每个 work 步骤的 dependsOn 必须直接包含第 1 步的步骤名（「执行计划」），input 使用 previous 或 all，不要用 goal，这样本轮执行计划中的 TASK 才能送达该步的每个执行会话。",
    "4. roles 只能使用上面「可分配岗位」中的确切岗位名（同一步可多个），不要使用未绑定会话的岗位、审查官或 QA/测试岗位（系统会自动安排它们）。必须至少有一个 work 步骤，并且除主策外的每个可分配岗位都至少出现在一个 work 步骤中。职责可并行的团队优先把执行岗位放进同一个「并行实施」步骤，由每轮执行计划细分文件与任务边界；需要稳定阶段先后时再拆成多个 work 步骤，并尽量让每个岗位只出现在一个 work 步骤里。可按需添加 summary 步骤汇总前序交付（input 用 previous 或 all，不重新执行）。不要写只读审计、待命或空泛步骤。",
    "5. 每个步骤写清可复用的目标、职责边界、接口协作、交付物与验证要求；步骤名不超过 55 字，instruction 不超过 2000 字；主骨架共 2–12 步（含第 1 步，不含系统追加步骤）。控制调用次数：每个岗位的全部会话数 × 该岗位出现的步骤数之和（含系统追加的集成/复验）不超过 100。",
    "6. dependsOn：可选数组，只能填写排在前面步骤的名称。work 步骤无论是否有其他前置，都必须包含「执行计划」。gate 不要写 dependsOn，roles 留空。",
    "",
    "【输出格式】只输出一个 JSON 对象，不要输出解释、Markdown 代码围栏或 JSON 之外的文字。字段：steps 数组，每项包含 name、kind（plan/work/summary/gate）、roles（岗位名称数组）、instruction、input（goal/previous/all）、可选 dependsOn（步骤名称数组）。示例：",
    JSON.stringify(example),
    "",
    "【自检后再输出】确认：第 1 步是唯一的 plan 且 roles 只含主策；每个 work 步骤的 dependsOn 含「执行计划」且 input 不是 goal；除主策外全部可分配岗位都被 work 覆盖；没有出现系统步骤名、QA/审查官岗位、未绑定岗位或具体项目文件名。",
  ]
    .filter(Boolean)
    .join("\n")
}

function jsonValues(text: string): any[] {
  const values: any[] = []
  const candidates: string[] = []
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(match[1])
  candidates.push(text)
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    try {
      values.push(JSON.parse(trimmed))
      continue
    } catch {}
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] !== "{") continue
      let depth = 0
      let inString = false
      let escaped = false
      let end = -1
      for (let j = i; j < trimmed.length; j++) {
        const ch = trimmed[j]
        if (inString) {
          if (escaped) escaped = false
          else if (ch === "\\") escaped = true
          else if (ch === '"') inString = false
          continue
        }
        if (ch === '"') inString = true
        else if (ch === "{") depth++
        else if (ch === "}") {
          depth--
          if (depth === 0) {
            end = j
            break
          }
        }
      }
      if (end < 0) break
      try {
        values.push(JSON.parse(trimmed.slice(i, end + 1)))
      } catch {}
      i = end
    }
  }
  return values
}

function extractJsonValue(text: string): any {
  const values = jsonValues(text)
  const workflow = values.find((value) => Array.isArray(value?.steps) || Array.isArray(value?.workflow?.steps))
  if (workflow !== undefined) return workflow
  if (values.length) return values[0]
  throw Error("主策没有返回可解析的工作流程 JSON，请重试或补充岗位职责后再生成")
}

function clip(value: string, max: number) {
  return value.length > max ? value.slice(0, max) : value
}

export function parseManagerWorkflow(text: string, spec: Blueprint): Step[] {
  const parsed = extractJsonValue(text)
  const rawSteps = Array.isArray(parsed) ? parsed : parsed?.steps ?? parsed?.workflow?.steps
  if (!Array.isArray(rawSteps) || !rawSteps.length) throw Error("主策返回的工作流程缺少有效的 steps 数组")
  const staffed = staffedRoles(spec)
  const availableByName = new Map<string, Role>()
  const availableById = new Map<string, Role>()
  for (const role of staffed) {
    if (isReviewerRole(role) || isQaRole(role)) continue
    availableByName.set(role.name.trim(), role)
    availableById.set(role.id, role)
  }
  const systemNames = new Set(staffed.filter((role) => isReviewerRole(role) || isQaRole(role)).map((role) => role.name.trim()))
  const allByName = new Map(spec.roles.map((role) => [role.name.trim(), role]))
  const steps: Step[] = []
  const names = new Set<string>()
  const uniqueName = (value: string, index: number) => {
    const base = clip(value, 55) || "步骤 " + (index + 1)
    let name = base
    for (let n = 2; names.has(name) && n < 100; n++) name = clip(base, 55) + " " + n
    names.add(name)
    return name
  }
  for (const [index, item] of rawSteps.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("主策工作流程第 " + (index + 1) + " 步格式不正确")
    const kind = item.kind
    if (!["plan", "work", "summary", "gate"].includes(kind)) throw Error("主策工作流程第 " + (index + 1) + " 步的 kind 无效")
    const rawName = typeof item.name === "string" ? item.name.trim() : ""
    if (!rawName) throw Error("主策工作流程第 " + (index + 1) + " 步缺少名称")
    if (kind === "gate" && (rawName === "交付验收" || rawName === "最终验收")) continue
    if (reservedStepNames.has(rawName)) throw Error("步骤「" + rawName + "」是系统自动步骤，请不要生成或重命名系统步骤")
    const name = uniqueName(rawName, index)
    let roles: string[] = []
    let ignoredSystem = false
    if (kind !== "gate") {
      if (!Array.isArray(item.roles)) throw Error("步骤「" + name + "」缺少 roles 数组")
      for (const raw of item.roles) {
        if (typeof raw !== "string" || !raw.trim()) throw Error("步骤「" + name + "」包含无效的岗位名称")
        const key = raw.trim()
        const role = availableByName.get(key) || availableById.get(key)
        if (role) {
          if (!roles.includes(role.id)) roles.push(role.id)
          continue
        }
        if (systemNames.has(key) || /^(审查官|QA|测试|质量)$/i.test(key)) {
          ignoredSystem = true
          continue
        }
        const known = allByName.get(key)
        if (known) throw Error("步骤「" + name + "」引用了未绑定会话或仅用于自动复验的岗位「" + key + "」")
        throw Error("步骤「" + name + "」引用了不存在的岗位「" + key + "」")
      }
      if (!roles.length)
        throw Error(
          "步骤「" + name + "」至少需要分配一个已绑定会话的执行岗位" +
            (ignoredSystem ? "（审查官/QA 由系统自动安排，请勿写入 roles）" : ""),
        )
    }
    const instruction = typeof item.instruction === "string" ? clip(item.instruction.trim(), 2000) : ""
    const input = ["goal", "previous", "all"].includes(item.input) ? item.input : index === 0 ? "goal" : "previous"
    let dependsOn: string[] | undefined
    if (kind !== "gate" && item.dependsOn !== undefined) {
      if (!Array.isArray(item.dependsOn)) throw Error("步骤「" + name + "」的 dependsOn 必须是数组")
      const refs: string[] = []
      for (const ref of item.dependsOn) {
        let target: string | undefined
        if (typeof ref === "number" && Number.isInteger(ref) && ref >= 1 && ref <= steps.length) target = steps[ref - 1].id
        else if (typeof ref === "string") {
          const key = ref.trim()
          if (/^\d+$/.test(key) && Number(key) >= 1 && Number(key) <= steps.length) target = steps[Number(key) - 1].id
          else
            target =
              steps.find((step) => step.name === key)?.id ??
              (key === "执行计划" ? steps.find((step) => step.kind === "plan")?.id : undefined)
        }
        if (!target) throw Error("步骤「" + name + "」的依赖「" + String(ref) + "」无效：只能引用排在前面的步骤名称")
        if (steps.find((step) => step.id === target)?.kind === "gate")
          throw Error("步骤「" + name + "」不能依赖人工确认步骤「" + String(ref) + "」，请改为引用其前面的模型步骤")
        if (!refs.includes(target)) refs.push(target)
      }
      dependsOn = refs
    }
    steps.push({
      id: "wf_" + randomUUID().replaceAll("-", "").slice(0, 16),
      name,
      kind,
      roles,
      ...(dependsOn !== undefined ? { dependsOn } : {}),
      instruction,
      input,
    })
    if (steps.length > MAX_MANAGER_STEPS)
      throw Error("主策生成的工作流程步骤过多（不含系统步骤最多 " + MAX_MANAGER_STEPS + " 步），请重试")
  }
  if (!steps.some((step) => step.kind !== "gate")) throw Error("主策生成的工作流程至少需要一个模型步骤")
  return steps
}

export function workflowRepairPrompt(originalPrompt: string, output: string, reason: string) {
  const clipped = output.length > 12000 ? output.slice(0, 12000) + "\n…（其余内容已截断）" : output
  return [
    originalPrompt,
    "",
    "【上一次输出未通过校验】",
    "错误：" + reason,
    "上一次输出：",
    clipped || "（空）",
    "",
    "请针对上述错误修正工作流程，仍然只输出一个合法 JSON 对象（包含 steps 数组），不要输出解释、Markdown 代码围栏或 JSON 之外的文字。",
  ].join("\n")
}

export function buildGeneratedFlow(spec: Blueprint, managerSteps: Step[], managerRoleId?: string): Step[] {
  const staffed = staffedRoles(spec)
  const execRoles = staffed.filter((role) => !isReviewerRole(role) && !isQaRole(role))
  const qaRoles = staffed.filter((role) => !isReviewerRole(role) && isQaRole(role))
  const manager = (managerRoleId ? execRoles.find((role) => role.id === managerRoleId) : undefined) || execRoles[0]
  const steps: Step[] = managerSteps.map((step) => ({
    ...step,
    roles: [...step.roles],
    ...(step.dependsOn ? { dependsOn: [...step.dependsOn] } : {}),
  }))
  if (steps.slice(1).some((step) => step.kind === "plan"))
    throw Error("工作流程主骨架只能包含第一步「执行计划」这一个规划步骤")
  if (manager) {
    const first = steps[0]
    let plan: Step
    if (first?.kind === "plan") {
      plan = { ...first, roles: [manager.id], instruction: SKELETON_PLAN_INSTRUCTION, input: "goal" }
      steps[0] = plan
    } else {
      plan = {
        id: "wf_" + randomUUID().replaceAll("-", "").slice(0, 16),
        name: "执行计划",
        kind: "plan",
        roles: [manager.id],
        instruction: SKELETON_PLAN_INSTRUCTION,
        input: "goal",
      }
      steps.unshift(plan)
    }
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      if (step.id === plan.id || step.kind === "plan" || step.kind === "gate") continue
      if (step.input === "goal") step.input = step.kind === "summary" ? "all" : "previous"
      if (step.kind !== "work") continue
      const deps = [...(step.dependsOn ?? [])]
      if (!step.dependsOn) {
        for (let j = i - 1; j > 0; j--) {
          if (steps[j].kind !== "gate") {
            deps.push(steps[j].id)
            break
          }
        }
      }
      if (!deps.includes(plan.id)) deps.unshift(plan.id)
      step.dependsOn = deps
    }
    const workSteps = steps.filter((step) => step.kind === "work" && step.id !== plan.id)
    const required = execRoles.filter((role) => role.id !== manager.id)
    const covered = new Set(workSteps.flatMap((step) => step.roles))
    const missing = required.filter((role) => !covered.has(role.id))
    if (!workSteps.length) {
      const roles = missing.length ? missing : [manager]
      steps.splice(1, 0, {
        id: "wf_" + randomUUID().replaceAll("-", "").slice(0, 16),
        name: "并行实施",
        kind: "work",
        roles: roles.map((role) => role.id),
        instruction: "按本轮执行计划与各岗位 TASK 实施，遵守共用约定中的文件边界、接口与验证要求。",
        input: "all",
        dependsOn: [plan.id],
      })
    } else if (missing.length) {
      workSteps[0].roles.push(...missing.map((role) => role.id))
    }
  }
  if (execRoles.length) {
    const integrator = manager || execRoles[0]
    const qa = qaRoles.filter((role) => role.id !== integrator.id)
    const depend = steps.filter((step) => step.kind !== "gate").map((step) => step.id)
    steps.push({
      id: "auto-integrate",
      name: "集成构建",
      kind: "work",
      roles: [integrator.id],
      instruction: INTEGRATE_INSTRUCTION,
      input: "previous",
      ...(depend.length ? { dependsOn: depend } : {}),
    })
    steps.push({
      id: "auto-final-qa",
      name: "最终复验",
      kind: "work",
      roles: (qa.length ? qa : [integrator]).map((role) => role.id),
      instruction: FINAL_QA_INSTRUCTION,
      input: "all",
      dependsOn: ["auto-integrate"],
    })
  }
  steps.push({ id: "auto-gate", name: "交付验收", kind: "gate", roles: [], instruction: "", input: "previous" })
  return steps
}
