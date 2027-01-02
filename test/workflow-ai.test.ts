import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { normalize, type Blueprint } from "../src/blueprint.ts"
import { ensureStaffingSteps } from "../src/flow.ts"
import { Workbench } from "../src/workbench.ts"
import {
  SKELETON_PLAN_INSTRUCTION,
  buildGeneratedFlow,
  buildWorkflowPrompt,
  parseManagerWorkflow,
  workflowManager,
} from "../src/workflow-ai.ts"
import { tmpdir } from "./temp.ts"

function teamSpec(): Blueprint {
  return {
    roles: [
      { id: "lead", name: "主策", department: "产品", duty: "拆解目标、制定方案与共享约定", parent: null },
      { id: "ui", name: "前端", department: "研发", duty: "实现界面与交互", parent: "lead" },
      { id: "api", name: "后端", department: "研发", duty: "实现接口与数据逻辑", parent: "lead" },
      { id: "qa", name: "测试", department: "研发", duty: "最终复验与回归测试", parent: "lead" },
      { id: "review", name: "审查官", department: "", duty: "独立审查官：对照用户需求检查最终产物", parent: "lead" },
    ],
    profiles: [
      { id: "p-lead", runtime: "opencode", model: "", effort: "" },
      { id: "p-dev", runtime: "opencode", model: "", effort: "" },
      { id: "p-qa", runtime: "codex", model: "", effort: "" },
    ],
    sessions: [
      { id: "s-lead", name: "主策", role: "lead", profile: "p-lead" },
      { id: "s-ui", name: "前端", role: "ui", profile: "p-dev" },
      { id: "s-api", name: "后端", role: "api", profile: "p-dev" },
      { id: "s-qa", name: "测试", role: "qa", profile: "p-qa" },
      { id: "s-review", name: "审查官", role: "review", profile: "p-qa" },
    ],
    steps: [],
  }
}

test("主骨架生成：仅基于岗位职责，强制规划步骤与可复用依赖", () => {
  const spec = teamSpec()
  const manager = workflowManager(spec)
  assert.equal(manager?.role.id, "lead")
  assert.equal(manager?.profile.id, "p-lead")
  spec.roles[1].skills = ["art"]
  spec.roles[1].skillNotes = "自定义技能原文"
  const prompt = buildWorkflowPrompt(spec, manager!)
  assert.match(prompt, /美术指导/)
  assert.doesNotMatch(prompt, /明度层次|自定义技能原文/)
  assert.match(prompt, /可长期复用/)
  assert.match(prompt, /执行计划/)
  assert.match(prompt, /第 1 步必须是 kind=plan/)
  assert.match(prompt, /实现界面与交互/)
  assert.match(prompt, /不要为某个具体项目当前状态做一次性定制/)
  assert.match(prompt, /审查官/)
  assert.ok(!/README|package\.json|作品项目/.test(prompt), "主骨架提示词不得包含当前项目文件内容")

  const text = [
    "好的，这是可复用的工作流程主骨架：",
    "```json",
    JSON.stringify({
      steps: [
        { name: "制定方案", kind: "plan", roles: ["主策"], instruction: "当前项目读取 index.html 并实现页面功能", input: "all" },
        { name: "界面实现", kind: "work", roles: ["前端"], instruction: "按本轮计划实现界面并自测", input: "all", dependsOn: ["制定方案"] },
        { name: "接口实现", kind: "work", roles: ["后端"], instruction: "按本轮计划实现接口并自测", input: "goal" },
        { name: "阶段确认", kind: "gate", roles: [], instruction: "确认方案后继续" },
        { name: "联调收尾", kind: "work", roles: ["前端", "后端"], instruction: "按本轮计划联调并验证", input: "all", dependsOn: ["界面实现", "接口实现"] },
      ],
    }),
    "```",
  ].join("\n")
  const parsed = parseManagerWorkflow(text, spec)
  assert.equal(parsed.length, 5)
  assert.ok(parsed.every((step) => /^wf_[a-f0-9]{16}$/.test(step.id)))
  assert.deepEqual(parsed[1].roles, ["ui"])
  assert.deepEqual(parsed[2].roles, ["api"])
  assert.deepEqual(parsed[3].roles, [])
  assert.deepEqual(parsed[4].roles, ["ui", "api"])

  const full = buildGeneratedFlow(spec, parsed, manager!.role.id)
  const normalized = normalize({ ...spec, steps: full }, true)
  assert.deepEqual(
    normalized.steps.map((step) => [step.name, step.kind, step.roles.length]),
    [
      ["制定方案", "plan", 1],
      ["界面实现", "work", 1],
      ["接口实现", "work", 1],
      ["阶段确认", "gate", 0],
      ["联调收尾", "work", 2],
      ["集成构建", "work", 1],
      ["最终复验", "work", 1],
      ["交付验收", "gate", 0],
    ],
  )
  const plan = normalized.steps[0]
  assert.deepEqual(plan.roles, ["lead"])
  assert.equal(plan.input, "goal")
  assert.equal(plan.instruction, SKELETON_PLAN_INSTRUCTION, "规划步骤使用稳定的执行计划说明，不保留具体项目细节")
  for (const step of normalized.steps.filter((s) => s.kind === "work" && !["auto-integrate", "auto-final-qa"].includes(s.id))) {
    assert.ok(step.dependsOn?.includes(plan.id), "实施步骤必须直接依赖规划步骤，才能接收本轮执行计划的 TASK")
    assert.notEqual(step.input, "goal", "实施步骤不能只读目标而跳过本轮执行计划")
  }
  assert.deepEqual(normalized.steps[4].dependsOn, [plan.id, normalized.steps[1].id, normalized.steps[2].id])
  assert.deepEqual(normalized.steps[5].roles, ["lead"])
  assert.deepEqual(normalized.steps[6].roles, ["qa"])

  // 主策没有生成规划步骤时自动补齐第一步；work 步骤不再只读目标
  const noPlan = parseManagerWorkflow(
    JSON.stringify({ steps: [{ name: "并行实施", kind: "work", roles: ["前端"], instruction: "按职责实施", input: "goal" }] }),
    spec,
  )
  const builtNoPlan = buildGeneratedFlow(spec, noPlan, manager!.role.id)
  assert.deepEqual(
    builtNoPlan.slice(0, 2).map((step) => [step.name, step.kind, step.roles, step.input]),
    [
      ["执行计划", "plan", ["lead"], "goal"],
      ["并行实施", "work", ["ui", "api"], "previous"],
    ],
  )
  assert.deepEqual(builtNoPlan[1].dependsOn, [builtNoPlan[0].id])
  assert.equal(builtNoPlan[0].instruction, SKELETON_PLAN_INSTRUCTION)
  assert.equal(normalize({ ...spec, steps: builtNoPlan }, true).steps.length, 5)

  // 主策只生成规划步骤时自动补一个覆盖全部执行岗位的实施步骤；遗漏岗位也会补入
  const planOnly = parseManagerWorkflow(
    JSON.stringify({ steps: [{ name: "执行计划", kind: "plan", roles: ["主策"], instruction: "计划" }] }),
    spec,
  )
  const builtPlanOnly = buildGeneratedFlow(spec, planOnly, manager!.role.id)
  assert.deepEqual(
    builtPlanOnly.slice(0, 2).map((step) => [step.kind, step.roles]),
    [
      ["plan", ["lead"]],
      ["work", ["ui", "api"]],
    ],
  )
  assert.equal(builtPlanOnly[1].name, "并行实施")
  assert.deepEqual(builtPlanOnly[1].dependsOn, [builtPlanOnly[0].id])
  assert.equal(builtPlanOnly.at(-1)?.name, "交付验收")
  const partial = parseManagerWorkflow(
    JSON.stringify({
      steps: [
        { name: "执行计划", kind: "plan", roles: ["主策"], instruction: "计划" },
        { name: "前端实施", kind: "work", roles: ["前端"], instruction: "实施" },
      ],
    }),
    spec,
  )
  const builtPartial = buildGeneratedFlow(spec, partial, manager!.role.id)
  assert.deepEqual(builtPartial[1].roles, ["ui", "api"])

  // 只允许第一步是规划步骤
  const twoPlans = parseManagerWorkflow(
    JSON.stringify({
      steps: [
        { name: "执行计划", kind: "plan", roles: ["主策"], instruction: "计划" },
        { name: "再次计划", kind: "plan", roles: ["主策"], instruction: "又计划" },
      ],
    }),
    spec,
  )
  assert.throws(() => buildGeneratedFlow(spec, twoPlans, manager!.role.id), /只能包含第一步/)

  assert.throws(() => parseManagerWorkflow("我不会输出 JSON", spec), /没有返回可解析/)
  // 前面出现示例对象或无关 JSON 时，应继续寻找真正包含 steps 的工作流程
  const withExample = parseManagerWorkflow(
    '格式示例：{"ok":true}；最终流程：{"steps":[{"name":"实现","kind":"work","roles":["前端"],"instruction":"完成实现"}]}',
    spec,
  )
  assert.equal(withExample.length, 1)
  assert.equal(withExample[0].name, "实现")
  assert.throws(
    () =>
      parseManagerWorkflow(
        JSON.stringify({ steps: [{ name: "集成构建", kind: "work", roles: ["前端"], instruction: "重复系统步骤" }] }),
        spec,
      ),
    /系统自动步骤/,
  )
  assert.throws(
    () => parseManagerWorkflow(JSON.stringify({ steps: [{ name: "x", kind: "work", roles: ["不存在"], instruction: "" }] }), spec),
    /不存在的岗位/,
  )
  assert.throws(
    () => parseManagerWorkflow(JSON.stringify({ steps: [{ name: "x", kind: "work", roles: ["审查官"], instruction: "" }] }), spec),
    /至少需要分配/,
  )
  assert.throws(
    () => parseManagerWorkflow(JSON.stringify({ steps: [{ name: "x", kind: "work", roles: ["前端", "主策"], dependsOn: ["后续"], instruction: "" }, { name: "后续", kind: "work", roles: ["后端"], instruction: "" }] }), spec),
    /依赖.*无效/,
  )
  assert.throws(() => parseManagerWorkflow(JSON.stringify({ steps: [{ name: "g", kind: "gate", roles: [] }] }), spec), /至少需要一个模型步骤/)
  // 系统自动安排的交付验收不会被重复生成，QA/审查官自动从执行步骤中剔除
  const cleaned = parseManagerWorkflow(
    JSON.stringify({
      steps: [
        { name: "实现", kind: "work", roles: ["前端", "测试"], instruction: "做", input: "goal" },
        { name: "交付验收", kind: "gate", roles: [], instruction: "" },
      ],
    }),
    spec,
  )
  assert.equal(cleaned.length, 1)
  assert.deepEqual(cleaned[0].roles, ["ui"])

  // dependsOn 写「执行计划」时可映射到名称不同的规划步骤；summary 的 goal 输入回退为 all
  const aliased = parseManagerWorkflow(
    JSON.stringify({
      steps: [
        { name: "制定方案", kind: "plan", roles: ["主策"], instruction: "" },
        { name: "实施", kind: "work", roles: ["前端"], instruction: "实施", dependsOn: ["执行计划"] },
        { name: "汇总", kind: "summary", roles: ["主策"], instruction: "汇总", input: "goal", dependsOn: ["实施"] },
      ],
    }),
    spec,
  )
  assert.deepEqual(aliased[1].dependsOn, [aliased[0].id])
  const aliasedFull = buildGeneratedFlow(spec, aliased, manager!.role.id)
  assert.equal(aliasedFull.find((step) => step.name === "汇总")?.input, "all")
  assert.match(buildWorkflowPrompt(spec, manager!), /2–12 步/)
  assert.throws(
    () =>
      parseManagerWorkflow(
        JSON.stringify({
          steps: Array.from({ length: 13 }, (_, i) => ({
            name: "阶段" + (i + 1),
            kind: "work",
            roles: ["前端"],
            instruction: "实施",
          })),
        }),
        spec,
      ),
    /最多 12 步/,
  )

  // 主策选择排除 QA/审查官岗位
  const qaOnlySpec = teamSpec()
  qaOnlySpec.roles = [
    { id: "qa-only", name: "测试", department: "", duty: "最终复验与回归测试", parent: null },
    { id: "dev-only", name: "开发", department: "", duty: "实现功能", parent: "qa-only" },
  ]
  qaOnlySpec.sessions = [
    { id: "s-qa-only", name: "测试", role: "qa-only", profile: "p-qa" },
    { id: "s-dev-only", name: "开发", role: "dev-only", profile: "p-dev" },
  ]
  assert.equal(workflowManager(qaOnlySpec), undefined)

  // 多顶层岗位时仍追加系统步骤，集成构建应交给主策而不是排在最前的 QA/其他顶层岗位
  const multi = teamSpec()
  multi.roles.unshift({ id: "qa-root", name: "测试验收", department: "", duty: "质量验收", parent: null })
  multi.roles.unshift({ id: "other-root", name: "技术负责人", department: "", duty: "负责技术方案", parent: null })
  multi.profiles.push({ id: "p-extra", runtime: "opencode", model: "", effort: "" })
  multi.sessions.push({ id: "s-qa-root", name: "测试验收", role: "qa-root", profile: "p-extra" })
  multi.sessions.push({ id: "s-other-root", name: "技术负责人", role: "other-root", profile: "p-extra" })
  const picked = workflowManager(multi)
  assert.equal(picked?.role.id, "lead")
  const multiFull = buildGeneratedFlow(
    multi,
    parseManagerWorkflow(JSON.stringify({ steps: [{ name: "实现", kind: "work", roles: ["前端"], instruction: "做" }] }), multi),
    picked!.role.id,
  )
  assert.equal(multiFull[0].kind, "plan")
  assert.deepEqual(multiFull.find((step) => step.id === "auto-integrate")?.roles, ["lead"])
  assert.deepEqual(multiFull.find((step) => step.id === "auto-final-qa")?.roles, ["qa-root", "qa"])
  assert.equal(multiFull.at(-1)?.name, "交付验收")
})

test("Manager 生成纳入操作生命周期，可在关闭或停止检查时中止", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wf-abort-"))
  const project = join(dir, "project")
  mkdirSync(project)
  let releaseStart!: () => void
  const started = new Promise<void>((resolve) => (releaseStart = resolve))
  let aborted = false
  const app = await Workbench.open(dir, project, async (input) => {
    releaseStart()
    return await new Promise<never>((_, reject) => {
      input.signal.addEventListener(
        "abort",
        () => {
          aborted = true
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
        },
        { once: true },
      )
    })
  })
  try {
    const pending = app.action({ op: "generateWorkflow", room: "room_abort", spec: teamSpec() })
    await started
    assert.equal(app.snapshot().activeJobs, 1)
    await app.action({ op: "stopCheck", room: "room_abort" })
    await assert.rejects(pending, /工作流程生成已取消/)
    assert.equal(aborted, true)
    assert.equal(app.snapshot().activeJobs, 0)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("工作台生成可复用主骨架并可创建自定义流程房间", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wf-wb-"))
  const project = join(dir, "project")
  mkdirSync(project)
  writeFileSync(join(project, "README.md"), "# 作品项目\n需要通过 npm test 验证。")
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "art-project", scripts: { test: "node test.js" } }))
  const spec = teamSpec()
  const calls: any[] = []
  const app = await Workbench.open(dir, project, async (input) => {
    calls.push(input)
    return {
      session: "gen-session",
      text: JSON.stringify({
        steps: [
          { name: "制定方案", kind: "plan", roles: ["主策"], instruction: "读取 README 与脚本，确认分工边界", input: "goal" },
          { name: "界面与逻辑", kind: "work", roles: ["前端", "后端"], instruction: "按本项目当前阶段实现功能并自测", input: "all", dependsOn: ["制定方案"] },
        ],
      }),
    }
  })
  try {
    const result = await app.action({ op: "generateWorkflow", spec })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].briefOnly, true)
    assert.notEqual(calls[0].cwd, project, "生成应在独立临时目录运行，不打开项目目录")
    assert.ok(calls[0].cwd.startsWith(dir), "临时规划目录应位于工作台数据目录")
    assert.equal(calls[0].session, undefined)
    assert.equal(calls[0].model, "")
    assert.equal(calls[0].runtime, "opencode")
    assert.match(calls[0].prompt, /实现界面与交互/)
    assert.match(calls[0].prompt, /主策/)
    assert.ok(!calls[0].prompt.includes("作品项目"), "主骨架提示词不得包含当前项目文件内容")
    assert.ok(!calls[0].prompt.includes("README"), "主骨架提示词不得包含当前项目 README")
    assert.deepEqual(
      result.steps.map((step: any) => step.name),
      ["制定方案", "界面与逻辑", "集成构建", "最终复验", "交付验收"],
    )
    assert.equal(result.steps[0].kind, "plan")
    assert.equal(result.steps[0].instruction, SKELETON_PLAN_INSTRUCTION)
    assert.deepEqual(result.steps[0].roles, ["lead"])
    assert.deepEqual(result.steps[1].dependsOn, [result.steps[0].id])
    const created = await app.action({
      op: "createFlow",
      name: "主策主骨架流程",
      directory: project,
      spec: { ...spec, steps: result.steps },
      logins: [],
    })
    assert.ok(created.detail.flow.spec.steps.some((step: any) => step.name === "界面与逻辑"))
    assert.ok(created.detail.flow.spec.steps.some((step: any) => step.name === "最终复验"))
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("主策输出无效时带错误与原输出自动重试一次", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wf-repair-"))
  const project = join(dir, "project")
  mkdirSync(project)
  const prompts: string[] = []
  const app = await Workbench.open(dir, project, async (input) => {
    prompts.push(input.prompt)
    return {
      session: "gen-session",
      text:
        prompts.length === 1
          ? "抱歉，我先解释一下思路，这不是 JSON。"
          : JSON.stringify({
              steps: [
                { name: "执行计划", kind: "plan", roles: ["主策"], instruction: "" },
                { name: "界面实现", kind: "work", roles: ["前端"], instruction: "实现界面并自测", input: "all", dependsOn: ["执行计划"] },
              ],
            }),
    }
  })
  try {
    const result = await app.action({ op: "generateWorkflow", spec: teamSpec() })
    assert.equal(prompts.length, 2)
    assert.match(prompts[1], /上一次输出未通过校验/)
    assert.match(prompts[1], /主策没有返回可解析/)
    assert.match(prompts[1], /抱歉，我先解释一下思路/)
    assert.equal(result.steps[0].kind, "plan")
    assert.equal(result.steps[1].name, "界面实现")
    assert.deepEqual(result.steps.map((step: any) => step.name).slice(-3), ["集成构建", "最终复验", "交付验收"])
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("自动编排前端步骤与后端重建保持同构，并识别系统步骤为自动流程", async () => {
  const studio = readFileSync(new URL("../web/studio.js", import.meta.url), "utf8")
  const start = studio.indexOf("function autoSteps(")
  const end = studio.indexOf("function exampleTeam(", start)
  const constantsStart = studio.indexOf("const AUTO_INSTRUCTIONS = {")
  const constantsEnd = studio.indexOf("\n}\n", constantsStart) + 3
  assert.ok(start >= 0 && end > start && constantsStart >= 0 && constantsEnd > constantsStart)
  const front = new Function(
    "uiLanguage",
    studio.slice(constantsStart, constantsEnd) + "\n" + studio.slice(start, end) + "\nreturn autoSteps;",
  )({ translate: (value: string) => value }) as (spec: Blueprint, reviewer?: boolean) => Blueprint["steps"]
  const source = teamSpec()
  source.roles.push(
    { id: "lead2", name: "技术组长", department: "研发", duty: "协调前后端并汇总", parent: "lead" },
    { id: "ui2", name: "客户端", department: "研发", duty: "实现客户端", parent: "lead2" },
    { id: "api2", name: "服务端", department: "研发", duty: "实现服务端", parent: "lead2" },
  )
  source.profiles.push({ id: "p-extra", runtime: "opencode", model: "", effort: "" })
  source.sessions.push(
    { id: "s-lead2", name: "技术组长", role: "lead2", profile: "p-extra" },
    { id: "s-ui2", name: "客户端", role: "ui2", profile: "p-extra" },
    { id: "s-api2", name: "服务端", role: "api2", profile: "p-extra" },
  )
  for (const reviewer of [false, true]) {
    const backend = structuredClone(source)
    backend.steps = [
      { id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" },
    ]
    assert.equal(ensureStaffingSteps(backend, reviewer), true)
    assert.deepEqual(front(source, reviewer), backend.steps)
    assert.equal(ensureStaffingSteps(backend, reviewer), false)
  }
  // 扁平多顶层 + 顶层 QA + 质量负责人：系统步骤齐全，QA/管理岗不误分
  const flat = teamSpec()
  flat.roles = flat.roles.filter((role) => !["ui", "api"].includes(role.id))
  flat.sessions = flat.sessions.filter((seat) => !["s-ui", "s-api"].includes(seat.id))
  flat.roles.push(
    { id: "peer", name: "前端", department: "研发", duty: "实现界面", parent: null },
    { id: "qa-root", name: "测试", department: "研发", duty: "最终复验与回归测试", parent: null },
    { id: "quality-lead", name: "质量负责人", department: "管理", duty: "负责质量与效率管理，统筹验收", parent: null },
  )
  flat.profiles.push({ id: "p-extra", runtime: "opencode", model: "", effort: "" })
  flat.sessions.push(
    { id: "s-peer", name: "前端", role: "peer", profile: "p-extra" },
    { id: "s-qa-root", name: "测试", role: "qa-root", profile: "p-extra" },
    { id: "s-quality-lead", name: "质量负责人", role: "quality-lead", profile: "p-extra" },
  )
  const flatBackend = structuredClone(flat)
  flatBackend.steps = [{ id: "auto-plan", name: "制定方案", kind: "plan", roles: ["lead"], instruction: "", input: "goal" }]
  assert.equal(ensureStaffingSteps(flatBackend, false), true)
  assert.deepEqual(flatBackend.steps.map((step) => step.name), ["制定方案", "集成构建", "最终复验", "交付验收"])
  const flatPlan = flatBackend.steps[0]
  assert.ok(flatPlan.roles.includes("lead") && flatPlan.roles.includes("peer") && flatPlan.roles.includes("quality-lead"))
  assert.ok(!flatPlan.roles.includes("qa-root"))
  assert.deepEqual(flatBackend.steps.find((step) => step.name === "最终复验")?.roles, ["qa", "qa-root"])
  assert.deepEqual(front(flat, false), flatBackend.steps)
  assert.match(studio, /const isAuto = \(s\) =>[\s\S]*?auto-integrate[\s\S]*?auto-final-qa[\s\S]*?auto-review/)
})

test("主策首次输出校验失败也会重试，连续失败返回第二次错误", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wf-repair2-"))
  const project = join(dir, "project")
  mkdirSync(project)
  const prompts: string[] = []
  let second = true
  const app = await Workbench.open(dir, project, async (input) => {
    prompts.push(input.prompt)
    if (prompts.length === 1)
      return {
        session: "gen",
        text: JSON.stringify({ steps: [{ name: "实现", kind: "work", roles: ["不存在的岗位"], instruction: "做" }] }),
      }
    return {
      session: "gen",
      text: second
        ? JSON.stringify({
            steps: [
              { name: "执行计划", kind: "plan", roles: ["主策"], instruction: "" },
              { name: "实现", kind: "work", roles: ["前端"], instruction: "做", input: "all", dependsOn: ["执行计划"] },
            ],
          })
        : "仍然不是 JSON",
    }
  })
  try {
    const ok = await app.action({ op: "generateWorkflow", spec: teamSpec() })
    assert.equal(prompts.length, 2)
    assert.match(prompts[1], /引用了不存在的岗位/)
    assert.equal(ok.steps[1].name, "实现")
    second = false
    prompts.length = 0
    await assert.rejects(app.action({ op: "generateWorkflow", spec: teamSpec() }), /没有返回可解析/)
    assert.equal(prompts.length, 2)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
