import { test } from "node:test"
import { rmSync } from "node:fs"
import { writeFileSync, mkdtempSync, mkdirSync, existsSync } from "node:fs"
import { resolve, join } from "node:path"
import assert from "node:assert/strict"
test(
  "Windows 便携版两种工具的受限文件写入",
  { skip: process.platform !== "win32" || !existsSync("dist/Rooms/runtime/Restricted.exe") },
  async (t) => {
    const { runCli } = await import(new URL("../dist/Rooms/src/cli.ts", import.meta.url).href)
    const root = mkdtempSync(resolve(".tmp/permission-"))
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
    process.env.ROOMS_OPENCODE = process.execPath
    const fixture = mkdtempSync(join(root, "dsh-"))
    process.env.ROOMS_DSH = join(fixture, "dsh.cmd")
    writeFileSync(process.env.ROOMS_DSH, "")
    const lib = join(fixture, "node_modules", "@deepseek-ai", "dsh", "lib")
    mkdirSync(lib, { recursive: true })
    const script = String.raw`const fs=require("fs")
let text="read"
try{fs.writeFileSync("test.txt","data"); text="write"}catch{}
try{fs.writeFileSync("../outside","data");process.exit(8)}catch{}
fs.writeFileSync(process.env.TEMP+"/scratch","ok")
if(process.argv[1].endsWith("run")){
 console.log(JSON.stringify({type:"text",sessionID:"ses_abc",part:{text}}))
 console.log(JSON.stringify({type:"step_finish",part:{reason:"stop"}}))
}else console.log(JSON.stringify({type:"final",sessionId:"session1",text,reason:{kind:"completed"}}))
`
    writeFileSync(join(lib, "bin.js"), script)
    for (const runtime of ["opencode", "deepseek-harness"]) {
      for (const access of ["read-only", "workspace-write"]) {
        const dir = mkdtempSync(join(root, "limit-"))
        const cwd = join(dir, "worker-1")
        mkdirSync(cwd)
        writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "commonjs" }))
        writeFileSync(join(cwd, "run"), script)
        const r = await runCli({
          cwd,
          runtime,
          access,
          scratch: join(dir, "scratch"),
          isolated: true,
          prompt: "test",
          signal: AbortSignal.timeout(12000),
          preview: () => {},
        })
        assert.equal(r.text, access === "read-only" ? "read" : "write")
        assert.equal(existsSync(join(cwd, "test.txt")), access === "workspace-write")
        assert.ok(!existsSync(join(dir, "outside")))
      }
    }
  },
)
