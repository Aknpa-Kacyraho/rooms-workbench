import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { tmpdir } from "./temp.ts"

const gatewayPath = fileURLToPath(new URL("../src/mcp-gateway.ts", import.meta.url))

function startGateway(env: Record<string, string>) {
  const child = spawn(process.execPath, [gatewayPath], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  let seq = 0
  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg?.id === undefined || !pending.has(msg.id)) return
    const item = pending.get(msg.id)!
    pending.delete(msg.id)
    clearTimeout(item.timer)
    if (msg.error) item.reject(Error(String(msg.error.message || msg.error.code)))
    else item.resolve(msg.result ?? {})
  })
  function call(method: string, params?: unknown, timeoutMs = 10000) {
    const id = ++seq
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error("gateway timeout: " + method))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }) + "\n")
    })
  }
  function notify(method: string, params?: unknown) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }) + "\n")
  }
  return { child, call, notify }
}

test("MCP 按需网关只暴露发现/调用工具，目标服务在调用前不启动", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rooms-mcp-"))
  const fake = join(dir, "fake-mcp.cjs")
  const log = join(dir, "starts.log")
  writeFileSync(
    fake,
    `const fs=require('node:fs'), readline=require('node:readline');
const log=process.argv[2];
fs.appendFileSync(log,'start\\n');
const rl=readline.createInterface({input:process.stdin});
rl.on('line',(line)=>{
  let msg; try{msg=JSON.parse(line)}catch{return}
  if(msg.method==='initialize') console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:msg.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fake',version:'1'}}}));
  else if(msg.method==='tools/list') console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{tools:[{name:'echo',description:'echo',inputSchema:{type:'object'}}]}}));
  else if(msg.method==='tools/call') console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(msg.params.arguments)}]}}));
});
`,
  )
  const g = startGateway({
    ROOMS_MCP_SERVERS: JSON.stringify([
      { name: "fake", transport: "stdio", command: process.execPath, args: [fake, log] },
    ]),
  })
  try {
    const init = await g.call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    })
    assert.equal(init.serverInfo.name, "rooms-mcp-gateway")
    g.notify("notifications/initialized", {})
    const listed = await g.call("tools/list", {})
    assert.deepEqual(
      listed.tools.map((x: any) => x.name),
      ["mcp_list", "mcp_tools", "mcp_call"],
    )
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(existsSync(log), false, "列出网关工具时不应启动目标 MCP")

    const list = await g.call("tools/call", { name: "mcp_list", arguments: {} })
    const catalog = JSON.parse(list.content[0].text)
    assert.ok(catalog.servers.some((x: any) => x.name === "fake"))
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(existsSync(log), false, "mcp_list 只读配置，不应启动目标 MCP")

    const tools = await g.call("tools/call", { name: "mcp_tools", arguments: { server: "fake" } })
    const info = JSON.parse(tools.content[0].text)
    assert.equal(info.tools[0].name, "echo")
    assert.equal(readFileSync(log, "utf8"), "start\n")

    const called = await g.call("tools/call", {
      name: "mcp_call",
      arguments: { server: "fake", tool: "echo", arguments: { message: "hi" } },
    })
    assert.deepEqual(JSON.parse(called.content[0].text), { message: "hi" })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(readFileSync(log, "utf8"), "start\n", "同一会话内复用已按需启动的服务")

    const missing = await g.call("tools/call", { name: "mcp_call", arguments: { server: "nope", tool: "x" } })
    assert.equal(missing.isError, true)
    assert.match(missing.content[0].text, /未找到 MCP 服务/)
  } finally {
    const closed = Date.now()
    g.child.stdin.end()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        g.child.kill()
        resolve()
      }, 5000)
      g.child.once("close", () => {
        clearTimeout(timer)
        resolve()
      })
    })
    assert.ok(Date.now() - closed < 3000, "关闭会话后应立即回收网关与目标 MCP 子进程")
    rmSync(dir, { recursive: true, force: true })
  }
})
