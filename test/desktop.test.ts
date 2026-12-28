import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer, createConnection } from "node:net"
import { once } from "node:events"
import { ownsConnection } from "../src/desktop.ts"

test("桌面窗口校验要求 TCP 端点和启动进程同时匹配", { skip: process.platform !== "win32" }, async (t) => {
  const server = createServer()
  t.after(() => {
    server.close()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const client = createConnection(address.port, "127.0.0.1")
  t.after(() => {
    client.destroy()
  })
  await once(client, "connect")
  assert.ok(client.localPort)
  assert.equal(await ownsConnection(process.pid, client.localPort, address.port), true)
  assert.equal(await ownsConnection(process.pid, client.localPort, 0), false)
  assert.equal(await ownsConnection(process.ppid, client.localPort, address.port), false)
})
