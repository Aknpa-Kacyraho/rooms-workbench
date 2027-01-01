type Request = { url: string; limit: number; timeout: number; installer: boolean; userAgent: string }
const PROGRESS_PREFIX = "@rooms-progress "

let raw = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  raw += chunk
  if (raw.length > 64 * 1024) process.exit(1)
})
process.stdin.on("end", async () => {
  try {
    const input = JSON.parse(raw) as Request
    const chunks: Uint8Array[] = []
    let size = 0
    let lastReport = 0
    const report = (force = false) => {
      if (!input.installer) return
      const now = Date.now()
      if (!force && now - lastReport < 100) return
      lastReport = now
      process.stderr.write(PROGRESS_PREFIX + size + " " + input.limit + "\n")
    }
    for (let attempt = 0; attempt < 24; attempt++) {
      const controller = new AbortController()
      const arm = () => {
        clearTimeout(timer)
        timer = setTimeout(() => controller.abort(), input.timeout)
      }
      let timer = setTimeout(() => controller.abort(), input.timeout)
      try {
        let url = new URL(input.url)
        for (let redirects = 0; redirects < 6; redirects++) {
          const headers: Record<string, string> = { "User-Agent": input.userAgent }
          if (size > 0) headers.Range = "bytes=" + size + "-"
          const res = await fetch(url, { signal: controller.signal, redirect: "manual", headers })
          if (input.installer && [301, 302, 303, 307, 308].includes(res.status)) {
            await res.body?.cancel()
            const dest = new URL(res.headers.get("location") || "", url)
            if (dest.protocol !== "https:" || dest.username || dest.password ||
                !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(dest.host))
              throw Error("无法下载更新，请检查 GitHub 连接")
            url = dest
            continue
          }
          if (res.status === 200 && size > 0) {
            chunks.length = 0
            size = 0
            report(true)
          } else if (res.status === 206) {
            const range = /^bytes\s+(\d+)-\d+\/(?:\d+|\*)$/i.exec(res.headers.get("content-range") || "")
            if (!range || Number(range[1]) !== size) {
              await res.body?.cancel()
              chunks.length = 0
              size = 0
              report(true)
              throw Error("retry")
            }
          } else if (res.status !== 200) {
            await res.body?.cancel()
            if (res.status === 416 && size > 0) {
              chunks.length = 0
              size = 0
              report(true)
            }
            throw Error("retry")
          }
          if (!res.body) throw Error("retry")
          const length = Number(res.headers.get("content-length"))
          if (Number.isFinite(length) && length > 0 && size + length > input.limit) {
            await res.body?.cancel()
            throw Error("更新文件过大")
          }
          const expected = Number.isFinite(length) && length > 0 ? size + length : -1
          for await (const chunk of res.body) {
            if ((size += chunk.length) > input.limit) throw Error("更新文件过大")
            chunks.push(chunk)
            arm()
            report()
          }
          if (expected >= 0 && size < expected) throw Error("retry")
          report(true)
          process.stdout.write(Buffer.concat(chunks))
          return
        }
        throw Error("无法下载更新，请检查 GitHub 连接")
      } catch (error) {
        if (error instanceof Error && error.message === "更新文件过大") throw error
        if (controller.signal.aborted) throw Error("无法下载更新，请检查 GitHub 连接")
        await new Promise((resolve) => setTimeout(resolve, 300))
      } finally {
        clearTimeout(timer)
      }
    }
    throw Error("无法下载更新，请检查 GitHub 连接")
  } catch (error) {
    process.stderr.write(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
})
