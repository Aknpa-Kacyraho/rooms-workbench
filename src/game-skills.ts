// Only ship reviewed text. No filesystem discovery, package installation or script execution.
export const gameSkills = [
  { id: "design", name: "玩法设计", en: "Game design",
    guide: "用一次完整回合说明目标、玩家选择、代价与反馈。先验证一个可重复的核心循环，再考虑扩展。列出一种可能压倒其他选择的策略及验证办法。",
    preview: "Trace one loop through goals, choices, costs and feedback. Test replayability and a potentially dominant strategy before expanding." },
  { id: "feel", name: "操作手感", en: "Game feel",
    guide: "沿输入、状态切换、动作命中、视听反馈逐帧检查延迟。对比低帧率与目标帧率下的短按、连按和中断，报告调参前后差异。",
    preview: "Trace input, state changes, impact and feedback frame by frame. Compare taps, repeats and interrupts at low and target frame rates." },
  { id: "art", name: "美术指导", en: "Art direction",
    guide: "从参考图提取明度层次、主色和材质规则。固定机位、时间与分辨率做前后截图，对照主体轮廓、交互物可读性和风格一致性。",
    preview: "Derive value, palette and material rules from references. Compare silhouettes, interaction cues and consistency in matched screenshots." },
  { id: "level", name: "关卡设计", en: "Level design",
    guide: "标出出生点到目标的视线、路线、节奏变化与返回路径。按首次游玩视角走查，记录迷路点、软锁与失败重试成本。",
    preview: "Map sightlines, routes, pacing and return paths. Walk through as a new player and log confusion, soft locks and retry costs." },
  { id: "audio", name: "游戏音频", en: "Game audio",
    guide: "按游戏事件核对声音触发、优先级、并发上限与衰减。检查快速重复、切场和暂停恢复，确认静音时关键提示仍可感知。",
    preview: "Check event triggers, priorities, voice limits and falloff. Test repeats, transitions, pause and critical cues while muted." },
  { id: "assets", name: "资产管线", en: "Asset pipeline",
    guide: "先用单个代表资产走通导入到运行时，记录授权来源、单位、轴向、色彩空间、纹理预算和依赖。检查打包后路径与缺失资源。",
    preview: "Take one asset through import and runtime. Track license, scale, axes, color space, textures, dependencies and packaged paths." },
  { id: "architecture", name: "游戏架构", en: "Game architecture",
    guide: "分离输入意图、模拟状态与渲染表现。用固定种子和输入序列验证状态转换，检查重开后计时器、事件监听和旧实体是否清理。",
    preview: "Separate input, simulation and rendering. Replay seeded inputs and check timers, listeners and stale entities after restart." },
  { id: "performance", name: "性能分析", en: "Performance",
    guide: "锁定设备、分辨率、路线和预热时间，记录帧时间中位数与 P95、内存峰值。区分 CPU、GPU 与加载瓶颈，每次只改一个变量并复测。",
    preview: "Fix hardware, resolution, route and warm-up. Track median and P95 frame time and peak memory. Isolate CPU, GPU or loading costs and retest." },
  { id: "playtest", name: "试玩验收", en: "Playtesting",
    guide: "从实际交付入口走通开始、核心操作、失败、重试和胜利，覆盖至少一个异常操作。记录环境、复现步骤、预期、实测与证据路径。无法运行的项目明确标为未验证。",
    preview: "Test the delivered build from launch to failure, retry and victory. Include an unexpected action, repro steps, expected and actual results, evidence and unverified cases." },
  { id: "three", name: "Three.js 渲染", en: "Three.js rendering",
    guide: "检查设备像素比、画布缩放、相机宽高比及色彩空间。在相同视角对比 renderer.info 的绘制调用与三角形数，反复切场后检查纹理和几何体释放。",
    preview: "Check pixel ratio, resizing, camera aspect and color space. Compare renderer.info counts and resource cleanup across scene changes." },
  { id: "godot", name: "Godot 场景", en: "Godot scenes",
    guide: "核对场景实例、节点所有权、信号连接与物理更新边界。分别从独立场景和项目入口验证，检查重复载入、导出资源路径与调试器报错。",
    preview: "Review scene instances, ownership, signals and physics ticks. Test standalone and project entry, reloads, export paths and debugger errors." },
]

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

export const skillMenu = Object.fromEntries(gameSkills.map((s) => [s.id, s.name]))

// A missing field is a legacy model response. An explicit [] opts out for this task.
export function taskSkills(raw: unknown, objective: string, job: string): string[] {
  if (Array.isArray(raw)) {
    const ids = raw.flatMap((key) => {
      const skill = gameSkills.find((s) => s.id === key || s.name === key)
      return skill ? [skill.id] : []
    })
    if (!raw.length || ids.length) return [...new Set(ids)].slice(0, 3)
  }
  if (!/游戏|玩法|关卡|打击感|试玩|gameplay|\bgames?\b|three\.?js|godot|unity|unreal/i.test(objective + " " + job)) return []
  const rules: [string, RegExp][] = [
    ["playtest", /试玩|复验|游戏测试|playtest|\bQA\b/i],
    ["feel", /手感|打击|命中|后摇|输入延迟|game feel/i],
    ["level", /关卡|地图|迷宫|level design/i],
    ["audio", /音效|音频|声音|audio|sound/i],
    ["performance", /性能|帧率|优化帧|卡顿|fps|profil/i],
    ["art", /美术|光照|材质|视觉|lighting|shader/i],
    ["assets", /资产|导入模型|贴图|asset/i],
    ["design", /玩法|策划|核心循环|game design/i],
    ["architecture", /架构|状态机|模拟层|architecture/i],
    ["three", /three\.?js/i],
    ["godot", /godot/i],
  ]
  return rules.filter(([, pattern]) => pattern.test(job)).map(([id]) => id).slice(0, 3)
}
