import { spawnSync } from "node:child_process"

const win = process.platform === "win32"

export function systemProxy(): string {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy
  if (env) return env
  if (!win) return ""
  try {
    const result = spawnSync(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      { encoding: "utf8", windowsHide: true, timeout: 3000 },
    )
    const text = result.stdout || ""
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(text)) return ""
    const raw = text.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)?.[1]?.trim()
    if (!raw) return ""
    const picked = raw.includes("=")
      ? (raw.split(";").find((x) => /^https=/i.test(x)) || raw.split(";").find((x) => /^http=/i.test(x)) || "")
          .split("=")
          .slice(1)
          .join("=")
      : raw
    if (!picked) return ""
    return /^https?:\/\//i.test(picked) ? picked : "http://" + picked
  } catch {
    return ""
  }
}

export function apiProxyEnv(env: Record<string, string | undefined>) {
  const existing = env.HTTPS_PROXY || env.https_proxy || ""
  if (!existing) {
    const proxy = systemProxy()
    if (proxy) {
      env.HTTPS_PROXY = proxy
      env.HTTP_PROXY = proxy
    }
  }
  const no = String(env.NO_PROXY || env.no_proxy || "")
  const items = no
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  for (const host of ["localhost", "127.0.0.1", "::1"]) if (!items.includes(host)) items.push(host)
  env.NO_PROXY = items.join(",")
}
