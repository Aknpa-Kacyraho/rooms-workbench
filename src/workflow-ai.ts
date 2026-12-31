import { randomUUID } from "node:crypto"
import { readdir, readFile, stat } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import type { Blueprint } from "./blueprint.ts"
import { FINAL_QA_INSTRUCTION, INTEGRATE_INSTRUCTION, isReviewerRole } from "./flow.ts"

type Role = Blueprint["roles"][number]
type Seat = Blueprint["sessions"][number]
type Profile = Blueprint["profiles"][number]
type Step = Blueprint["steps"][number]

export type WorkflowManager = { role: Role; seat: Seat; profile: Profile; login: boolean }

const skipDirs = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".tmp",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "vendor",
  "coverage",
  ".idea",
  ".vscode",
])
const sensitiveName = /(^\.env|secret|token|credential|password|passwd|\.pem$|\.pfx$|\.p12$|\.key$|id_rsa|id_ed25519|\.kdbx$)/i
const keyFileNames = ["readme.md", "package.json", "pyproject.toml", "requirements.txt", "cargo.toml", "go.mod", "composer.json"]

export function isQaRole(role: Role) {
  return (
    /测试|质量|QA|质检/i.test(role.name) ||
    /^(QA|测试|质量)/i.test(role.duty.trim()) ||
    /独立测试|质量审计|回归测试|验收报告/.test(role.duty)
  )
}

export function workflowManager(spec: Blueprint, logins: string[] = []): WorkflowManager | undefined {
  const profiles = new Map(spec.profiles.map((item) => [item.id, item]))
  const seats = spec.sessions.filter((seat) => seat.profile && profiles.has(seat.profile))
  const roots = spec.roles.filter((role) => role.parent === null)
  const candidates = roots
    .map((role) => ({ role, seat: seats.find((seat) => seat.role === role.id) }))
    .filter((item): item is { role: Role; seat: Seat } => !!item.seat)
  const picked =
    candidates.find((item) => /主策|Manager|管理|负责人|lead/i.test(item.role.name + " " + item.role.duty)) || candidates[0]
  if (!picked) return undefined
  const profile = profiles.get(picked.seat.profile!)!
  return { role: picked.role, seat: picked.seat, profile, login: logins.includes(picked.seat.id) }
}

export function staffedRoles(spec: Blueprint) {
  const profiles = new Set(spec.profiles.map((item) => item.id))
  return spec.roles.filter((role) => spec.sessions.some((seat) => seat.role === role.id && seat.profile && profiles.has(seat.profile)))
}

export async function projectBrief(directory: string): Promise<string> {
  const root = resolve(directory)
  const lines: string[] = []
  let count = 0
  async function walk(dir: string, depth: number, prefix: string) {
    if (count >= 140) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "zh-CN", { numeric: true }))
    for (const entry of entries) {
      if (count >= 140) return
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory() && (skipDirs.has(entry.name) || sensitiveName.test(entry.name))) continue
      if (entry.isFile() && sensitiveName.test(entry.name)) continue
      const full = join(dir, entry.name)
      const rel = prefix ? prefix + "/" + entry.name : entry.name
      if (entry.isDirectory()) {
        lines.push(rel + "/")
        count++
        if (depth < 2) await walk(full, depth + 1, rel)
      } else if (entry.isFile()) {
        let size = 0
        try {
          size = (await stat(full)).size
        } catch {}
        lines.push(rel + " (" + size + " 字节)")
        count++
      }
    }
  }
  await walk(root, 1, "")
  const tree = lines.length ? lines.join("\n") : "（目录为空或无法读取）"
  const digests: string[] = []
  let names: string[] = []
  try {
    names = (await readdir(root)).filter((name) => !sensitiveName.test(name) && !/\.(?:lock|log)$/i.test(name))
  } catch {}
  for (const wanted of keyFileNames) {
    if (digests.length >= 2) break
    const name = names.find((item) => item.toLowerCase() === wanted)
    if (!name) continue
    try {
      const info = await stat(join(root, name))
      if (!info.isFile() || info.size > 512 * 1024) continue
      const text = (await readFile(join(root, name), "utf8")).replace(/\r\n/g, "\n").trim()
      if (text) digests.push("--- " + name + " ---\n" + text.slice(0, 1200))
    } catch {}
  }
  return "项目目录：" + root + "\n文件树（最多 140 项，已跳过依赖和构建目录）：\n" + tree + (digests.length ? "\n\n关键文件节选：\n" + digests.join("\n\n") : "")
}

export function buildWorkflowPrompt(spec: Blueprint, manager: WorkflowManager, brief: string, directory: string) {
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
      return "- " + role.name + "｜上级：" + (role.parent ? roleName.get(role.parent) || "?" : "无（顶层）") + "｜职责：" + (role.duty || "未填写") + "｜会话：" + models
    })
    .join("\n")
  const blocked = spec.roles
    .filter((role) => !staffed.some((item) => item.id === role.id))
    .map((role) => role.name + "（未绑定会话，不可分配）")
    .join("、")
  return [
    "你是 Rooms 工作台当前团队的主策（Manager）。请根据下面真实的岗位分布与项目情况，自主设计一套适合本项目的工作流程（步骤、岗位分配、并行依赖与每步指令），不要套用固定模板，也不要输出通用模板。",
    "",
    "【你的身份】岗位：" + manager.role.name + "；会话：" + manager.seat.name + "；工具：" + manager.profile.runtime + (manager.profile.model ? "；模型：" + manager.profile.model : "") + (manager.profile.effort ? "；推理强度：" + manager.profile.effort : ""),
    "【可分配岗位】（每个岗位都已绑定独立会话；同一步里的多个岗位并行工作）",
    roster || "（没有可分配的执行岗位）",
    blocked ? "【未绑定会话岗位】" + blocked : "",
    managed.length
      ? "【系统自动安排的岗位】" + managed.map((role) => role.name).join("、") + "：这些岗位由工作台在全部执行步骤之后自动安排「集成构建」「最终复验」或「最终审查」，不要把它们写进你生成步骤的 roles 里。"
      : "",
    "【项目情况（只读节选）】\n" + brief,
    "【流程设计要求】",
    "1. 只生成团队需要执行的步骤，不要生成「集成构建」「最终复验」「最终审查」「交付验收」——工作台会自动在末尾追加这些步骤（包括最终验收 gate）。",
    "2. kind 可选：plan（制定方案/共享约定，通常 1 步，由主策负责）、work（执行，必须分配至少一个可分配岗位）、summary（汇总本组交付，只归纳不重新执行，可选）、gate（人工确认节点，roles 必须为空数组，可放在关键决策点）。",
    "3. 先 plan 后执行；按项目实际模块、目录、入口与岗位专长拆分 work 步骤，写明文件范围避免多人改同一文件；确保每个可分配的执行岗位都有明确任务；确实不需要的岗位可以不分配但需在 instruction 里说明边界。",
    "4. roles 必须使用上面「可分配岗位」中的确切岗位名（可多个）；不要使用未绑定会话的岗位、审查官或 QA/测试岗位（它们由系统自动安排）。",
    "5. 每个步骤写清目标、负责范围/文件边界、接口约定、交付物与验证要求，instruction 不超过 800 字；步骤名不超过 24 字；生成的步骤总数 3–10 个（最多 12 个）；不要写只读审计、待命或空泛步骤。同时注意控制调用次数：每个岗位的全部会话数 × 该岗位出现的步骤数之和（含系统追加的集成/复验）不超过 100。",
    "6. input：goal（只看目标）、previous（目标和直接前置交付）、all（目标和全部依赖摘要）。",
    "7. dependsOn：可选，数组，填写排在前面的步骤名称；省略表示依赖紧邻上一步；空数组 [] 表示独立并行启动；gate 不要写 dependsOn。",
    "",
    "【输出格式】只输出一个 JSON 对象，不要输出解释、Markdown 代码围栏或 JSON 之外的文字：",
    '{"steps":[{"name":"步骤名","kind":"plan|work|summary|gate","roles":["岗位名"],"instruction":"本步目标、范围和验证要求","input":"goal|previous|all","dependsOn":["前置步骤名"]}]}',
  ]
    .filter(Boolean)
    .join("\n")
}

function extractJsonValue(text: string): any {
  const candidates: string[] = []
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(match[1])
  candidates.push(text)
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    try {
      return JSON.parse(trimmed)
    } catch {}
    const start = trimmed.indexOf("{")
    if (start >= 0) {
      let depth = 0
      let inString = false
      let escaped = false
      for (let i = start; i < trimmed.length; i++) {
        const ch = trimmed[i]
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
            try {
              return JSON.parse(trimmed.slice(start, i + 1))
            } catch {}
            break
          }
        }
      }
    }
  }
  throw Error("主策没有返回可解析的工作流程 JSON，请重试或补充岗位职责后再生成")
}

function clip(value: string, max: number) {
  return value.length > max ? value.slice(0, max) : value
}

export function parseManagerWorkflow(text: string, spec: Blueprint): Step[] {
  const parsed = extractJsonValue(text)
  const rawSteps = Array.isArray(parsed) ? parsed : parsed?.steps ?? parsed?.workflow?.steps
  if (!Array.isArray(rawSteps) || !rawSteps.length) throw Error("主策返回的工作流程缺少有效的 steps 数组")
  if (rawSteps.length > 24) throw Error("主策生成的工作流程步骤过多（最多 24 步），请重试")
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
    const name = uniqueName(rawName, index)
    if (kind === "gate" && /交付验收|最终验收/.test(name)) continue
    let roles: string[] = []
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
        if (systemNames.has(key) || [...systemNames].some((sys) => key === sys) || /^(审查官|QA|测试|质量)$/i.test(key)) continue
        const known = allByName.get(key)
        if (known) throw Error("步骤「" + name + "」引用了未绑定会话或仅用于自动复验的岗位「" + key + "」")
        throw Error("步骤「" + name + "」引用了不存在的岗位「" + key + "」")
      }
      if (!roles.length) throw Error("步骤「" + name + "」至少需要分配一个已绑定会话的执行岗位")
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
          else target = steps.find((step) => step.name === key)?.id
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
  }
  if (!steps.some((step) => step.kind !== "gate")) throw Error("主策生成的工作流程至少需要一个模型步骤")
  if (steps.length > 20) throw Error("主策生成的工作流程步骤过多（不含系统步骤最多 20 步），请重试")
  return steps
}

export function buildGeneratedFlow(spec: Blueprint, managerSteps: Step[]): Step[] {
  const staffed = staffedRoles(spec)
  const roots = staffed.filter((role) => role.parent === null)
  const rest = staffed.filter((role) => role.parent !== null)
  const workers = rest.filter((role) => !isReviewerRole(role) && !isQaRole(role))
  const qaRoles = rest.filter((role) => !isReviewerRole(role) && isQaRole(role))
  const steps: Step[] = [...managerSteps]
  if (workers.length) {
    const integrator = roots[0] || workers[0]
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
