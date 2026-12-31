import { fetchApiModels } from "./api.ts"

let raw = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  raw += chunk
  if (raw.length > 256 * 1024) process.exit(1)
})
process.stdin.on("end", async () => {
  try {
    const input = JSON.parse(raw)
    const models = await fetchApiModels({
      protocol: input.protocol === "anthropic" ? "anthropic" : "openai",
      baseUrl: input.baseUrl,
      apiKey: typeof input.apiKey === "string" ? input.apiKey : "",
    })
    process.stdout.write(JSON.stringify({ models }))
  } catch (err) {
    process.stdout.write(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
    process.exitCode = 1
  }
})
