import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { verifyProject, validateCommand } from "../src/verification.ts"
import { tmpdir } from "./temp.ts"

function setup(t: TestContext, script: string) {
  const dir = mkdtempSync(join(tmpdir(), "verify-"))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  writeFileSync(join(dir, "项目 检查.cjs"), script)
  const controller = new AbortController()
  return {
    controller,
    run: (timeout?: number) => verifyProject(dir, 'node "项目 检查.cjs" 输入', controller.signal, timeout),
  }
}
test("命令按参数传递，拒绝 shell、管道及未受支持的 npm 操作", () => {
  for (const command of ["npm test", "npm run check:unit", "node --test test/*.test.ts", "pytest -q"])
    validateCommand(command)
  for (const command of [
    "npm test && node other",
    "npm install",
    "npm run --eval",
    "cmd /c echo",
    "node x | python y",
    'node "bad',
    'node "bad"x',
    "node x\nnode y",
  ])
    assert.throws(() => validateCommand(command))
})
test("按真实退出码判定并记录项目输出，日志脱敏、剔除不必要环境变量", async (t) => {
  const key = "ROOMS_TEST_INTERNAL"
  const saved = process.env[key]
  process.env[key] = "sensitive-marker"
  t.after(() => {
    if (saved === undefined) delete process.env[key]
    else process.env[key] = saved
  })
  const { run } = setup(
    t,
    'console.log(process.argv[2],"测试通过",process.env.ROOMS_TEST_INTERNAL);console.error("token=test-marker");process.exitCode=17',
  )
  const r = await run()
  assert.equal(r.ok, false)
  assert.equal(r.code, 17)
  assert.match(r.log, /输入 测试通过/)
  assert.match(r.log, /已隐藏/)
  assert.doesNotMatch(r.log, /marker/)
  assert.ok(r.durationMs >= 0)
})
test("通过的长日志只保留上限并标记截断", async (t) => {
  const { run } = setup(t, 'console.log("x".repeat(300000))')
  const r = await run()
  assert.ok(r.ok)
  assert.equal(r.code, 0)
  assert.ok(r.log.length < 66000)
  assert.match(r.log, /仅保留/)
})
test("超时、主动停止及预先取消均不可判定为通过", async (t) => {
  const { run, controller } = setup(t, "setTimeout(()=>{},60000)")
  assert.match((await run(150)).reason, /超时/)
  const task = run()
  setTimeout(() => controller.abort(), 150)
  assert.match((await task).reason, /停止/)
  const canceled = await run()
  assert.equal(canceled.code, null)
  assert.equal(canceled.ok, false)
})
