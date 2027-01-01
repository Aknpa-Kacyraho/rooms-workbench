import bundled from "./skills.json" with { type: "json" }

export const gameSkills = [...bundled.skills]
export let skillVersion = bundled.version
export type SkillPack = typeof bundled

export function validatePack(input: unknown): SkillPack {
  const { version, skills } = (input ?? {}) as SkillPack
  if (!validVersion(version) || !Array.isArray(skills) || skills.length > 64) throw Error("技能包格式无效")
  const ids = new Set<string>()
  const names = new Set<string>()
  const clean = skills.map((item) => {
    const { id, name, en, guide, preview } = item ?? {}
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(id) || ids.has(id) || names.has(name) ||
        name === "自定义" || ![name, en, guide, preview].every((v, i) =>
          typeof v === "string" && v.trim() && v.length <= (i < 2 ? 60 : 1200) && !/[\x00-\x1f]/.test(v)))
      throw Error("技能包格式无效")
    ids.add(id)
    names.add(name)
    return { id, name, en, guide, preview }
  })
  if (!gameSkills.every((s) => ids.has(s.id))) throw Error("技能包缺少已有技能")
  return { version, skills: clean }
}

export function validVersion(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,6})(\.(0|[1-9]\d{0,6})){2}$/.test(value)
}

export function newer(next: string, current: string) {
  if (!validVersion(next) || !validVersion(current)) return false
  const parts = current.split(".").map(Number)
  for (const [i, n] of next.split(".").map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i]
  }
  return false
}

export function activatePack(pack: SkillPack) {
  gameSkills.splice(0, gameSkills.length, ...pack.skills)
  skillVersion = pack.version
  skillMenu = Object.fromEntries(gameSkills.map((s) => [s.id, s.name]))
}

export type RoleSkills = { skills?: string[]; skillNotes?: string }

export function normalizeSkills(raw: Record<string, unknown>): RoleSkills {
  const ids = raw.skills === undefined ? [] : raw.skills
  if (!Array.isArray(ids) || ids.length > gameSkills.length || new Set(ids).size !== ids.length ||
      !ids.every((id) => gameSkills.some((s) => s.id === id))) throw Error("岗位技能无效或重复")
  const notes = raw.skillNotes === undefined ? "" : raw.skillNotes
  if (typeof notes !== "string" || notes.length > 4000 || notes.includes("\0")) throw Error("自定义技能无效或超过 4000 字")
  return { ...(ids.length ? { skills: [...ids] } : {}), ...(notes.trim() ? { skillNotes: notes.trim() } : {}) }
}

export function selectedSkills(role: RoleSkills) {
  return gameSkills.filter((s) => role.skills?.includes(s.id))
}

export function skillContext(role: RoleSkills) {
  if (!role.skills?.length && !role.skillNotes) return undefined
  return {
    ...Object.fromEntries(selectedSkills(role).map((s) => [s.name, s.guide])),
    自定义: role.skillNotes,
  }
}

export let skillMenu = Object.fromEntries(gameSkills.map((s) => [s.id, s.name]))

// A missing field is a legacy model response. An explicit [] opts out for this task.
export function taskSkills(raw: unknown, objective: string, job: string): string[] {
  if (Array.isArray(raw)) {
    const ids = raw.flatMap((key) => {
      const skill = gameSkills.find((s) => s.id === key || s.name === key)
      return skill ? [skill.id] : []
    })
    if (!raw.length || ids.length) return [...new Set(ids)].slice(0, 3)
  }
  const unity = /\bunity(?:3d)?\b|\.unity\b|\.prefab\b|ProjectSettings\/ProjectVersion\.txt/i
  const unreal = /\b(?:unreal(?:\s*engine)?|ue)[45]?\b|虚幻引擎|虚幻[45]|\.uproject\b|\.uasset\b|\.umap\b/i
  const godot = /\bgodot\b|project\.godot\b|\.tscn\b|\.tres\b|\.gd\b/i
  const context = objective + " " + job
  if (!/游戏|玩法|关卡|打击感|试玩|gameplay|\bgames?\b|three\.?js|godot/i.test(context) &&
      !godot.test(context) && !unity.test(context) && !unreal.test(context)) return []
  const engines: [string, RegExp][] = [
    ["three", /three\.?js/i],
    ["godot", godot],
    ["unity", unity],
    ["unreal", unreal],
  ]
  const rules: [string, RegExp][] = [
    ["playtest", /试玩|复验|游戏测试|playtest|\bQA\b/i],
    ["feel", /手感|打击|命中|后摇|输入延迟|触控|触屏|摇杆|虚拟摇杆|game feel/i],
    ["level", /关卡|地图|迷宫|level design/i],
    ["audio", /音效|音频|声音|audio|sound/i],
    ["performance", /性能|帧率|优化帧|卡顿|fps|profil/i],
    ["art", /美术|光照|材质|视觉|lighting|shader/i],
    ["assets", /资产|导入模型|贴图|asset/i],
    ["design", /玩法|策划|核心循环|game design/i],
    ["architecture", /架构|状态机|模拟层|architecture/i],
  ]
  const engineSkills = engines.filter(([, pattern]) => pattern.test(context)).map(([id]) => id)
  const taskSkillIds = rules.filter(([, pattern]) => pattern.test(job)).map(([id]) => id)
  return [...new Set([...engineSkills, ...taskSkillIds])].slice(0, 3)
}
