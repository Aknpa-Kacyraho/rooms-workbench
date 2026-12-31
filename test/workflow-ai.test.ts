import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { normalize, type Blueprint } from "../src/blueprint.ts"
import { Workbench } from "../src/workbench.ts"
import { buildGeneratedFlow, buildWorkflowPrompt, parseManagerWorkflow, projectBrief, workflowManager } from "../src/workflow-ai.ts"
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

test("Manager 工作流程：项目快照、提示词与 JSON 解析校验", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wf-ai-"))
  try {
    writeFileSync(join(dir, "README.md"), "# 示例项目\n入口是 index.html，构建命令 npm run build。")
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo-project", version: "1.0.0", scripts: { build: "vite build" } }))
    writeFileSync(join(dir, ".env"), "OPENAI_API_KEY=sk-must-not-leak")
    writeFileSync(join(dir, "secret.txt"), "TOKEN=must-not-leak")
    mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true })
    writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "hidden")
    const spec = teamSpec()
    const brief = await projectBrief(dir)
    assert.match(brief, /README\.md/)
    assert.match(brief, /示例项目/)
    assert.match(brief, /demo-project/)
    assert.ok(!brief.includes("sk-must-not-leak") && !brief.includes("must-not-leak"), "项目快照不得读取 .env 或敏感文件")
    assert.ok(!brief.includes("node_modules/"))
    const manager = workflowManager(spec)
    assert.equal(manager?.role.id, "lead")
    assert.equal(manager?.profile.id, "p-lead")
    const prompt = buildWorkflowPrompt(spec, manager!, brief, dir)
    assert.match(prompt, /实现界面与交互/)
    assert.match(prompt, /示例项目/)
    assert.match(prompt, /不要套用固定模板/)
    assert.match(prompt, /审查官/)

    const text = [
      "好的，这是根据团队与项目生成的工作流程：",
      "```json",
      JSON.stringify({
        steps: [
          { name: "制定方案", kind: "plan", roles: ["主策"], instruction: "读取入口与构建脚本，确定接口与文件边界", input: "goal" },
          { name: "界面实现", kind: "work", roles: ["前端"], instruction: "实现页面与交互，并自测", input: "all", dependsOn: ["制定方案"] },
          { name: "接口实现", kind: "work", roles: ["后端"], instruction: "实现数据与交互逻辑，补充测试", input: "all", dependsOn: ["制定方案"] },
          { name: "阶段确认", kind: "gate", roles: [], instruction: "确认方案后继续" },
          { name: "联调收尾", kind: "work", roles: ["前端", "后端"], instruction: "按 README 的构建命令联调并验证", input: "all", dependsOn: ["界面实现", "接口实现"] },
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
    assert.deepEqual(parsed[1].dependsOn, [parsed[0].id])
    assert.deepEqual(parsed[4].dependsOn, [parsed[1].id, parsed[2].id])
    assert.equal(parsed[4].input, "all")
    const full = buildGeneratedFlow(spec, parsed)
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
    assert.deepEqual(normalized.steps[5].roles, ["lead"])
    assert.deepEqual(normalized.steps[6].roles, ["qa"])

    assert.throws(() => parseManagerWorkflow("我不会输出 JSON", spec), /没有返回可解析/)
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
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("工作台通过主策自动生成工作流程并可直接创建自定义流程房间", async () => {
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
          { name: "界面与逻辑", kind: "work", roles: ["前端", "后端"], instruction: "实现项目功能并自测", input: "all", dependsOn: ["制定方案"] },
        ],
      }),
    }
  })
  try {
    const result = await app.action({ op: "generateWorkflow", directory: project, spec })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].briefOnly, true)
    assert.equal(calls[0].cwd, project)
    assert.equal(calls[0].session, undefined)
    assert.equal(calls[0].model, "")
    assert.equal(calls[0].runtime, "opencode")
    assert.match(calls[0].prompt, /作品项目/)
    assert.match(calls[0].prompt, /实现界面与交互/)
    assert.deepEqual(
      result.steps.map((step: any) => step.name),
      ["制定方案", "界面与逻辑", "集成构建", "最终复验", "交付验收"],
    )
    assert.match(result.steps[1].instruction, /实现项目功能并自测/)
    const created = await app.action({
      op: "createFlow",
      name: "主策自动流程",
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
