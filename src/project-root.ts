import { lstatSync, readdirSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"

export const PROJECT_MARKERS = [
  ".git",
  "project.godot",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "composer.json",
  "Gemfile",
  "pubspec.yaml",
  "CMakeLists.txt",
]
const SCAN_SKIP = new Set([
  "node_modules",
  "dist",
  "build",
  "builds",
  "target",
  "vendor",
  "__pycache__",
  "artifacts",
  ".tmp",
  ".godot",
])
type Root = { path: string; real: string }

function contained(rel: string) {
  return !!rel && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../") && !isAbsolute(rel)
}
function exists(path: string) {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
function scanNested(directory: string, match: (child: string) => boolean) {
  const root = resolve(directory)
  let realRoot = root
  try {
    realRoot = realpathSync(root)
  } catch {}
  const roots: Root[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  let visited = 0
  while (queue.length && visited < 300 && roots.length < 16) {
    const current = queue.shift()!
    visited++
    let entries
    try {
      entries = readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SCAN_SKIP.has(entry.name)) continue
      const child = join(current.dir, entry.name)
      if (match(child)) {
        try {
          const real = realpathSync(child)
          if (contained(relative(realRoot, real))) roots.push({ path: child, real })
        } catch {}
        continue
      }
      if (current.depth + 1 < 3) queue.push({ dir: child, depth: current.depth + 1 })
    }
  }
  return { root, realRoot, roots }
}
function projectMatch(child: string) {
  return PROJECT_MARKERS.some((name) => exists(join(child, name)))
}
export function nestedProjectRoots(directory: string) {
  return scanNested(directory, projectMatch).roots.map((root) => root.path)
}
export function gitProjectRoot(directory: string) {
  const root = resolve(directory)
  if (exists(join(root, ".git"))) return root
  const found = scanNested(directory, (child) => exists(join(child, ".git"))).roots
  return found.length === 1 ? found[0].path : ""
}
export function executionProjectRoot(directory: string) {
  const repo = gitProjectRoot(directory)
  if (repo) return repo
  const root = resolve(directory)
  if (PROJECT_MARKERS.some((name) => exists(join(root, name)))) return root
  const nested = nestedProjectRoots(directory)
  return nested.length === 1 ? nested[0] : root
}
export function resolveDeclaredFiles(directory: string, files: unknown[]) {
  if (!directory) return { files: [] as string[], directories: [] as string[], missing: [] as string[] }
  const scan = scanNested(directory, projectMatch)
  const roots = [{ path: scan.root, real: scan.realRoot }, ...scan.roots]
  const resolved: string[] = []
  const directories: string[] = []
  const missing: string[] = []
  for (const raw of files.slice(0, 32)) {
    if (typeof raw !== "string") continue
    const rel = raw.replaceAll("\\", "/").trim().replace(/\/+$/, "")
    const invalid =
      !rel ||
      rel.length > 350 ||
      rel.startsWith("/") ||
      /^[A-Za-z]:/.test(rel) ||
      rel.split("/").some((part) => !part || part === "." || part === "..") ||
      /[\x00-\x1f\x7f*?"<>|]/.test(rel)
    if (invalid) {
      if (rel) {
        missing.push(rel.slice(0, 120))
        resolved.push(rel)
      }
      continue
    }
    let found = ""
    let directory = false
    for (const candidate of roots) {
      const target = resolve(candidate.path, rel)
      const inside = relative(candidate.path, target)
      if (!contained(inside)) continue
      try {
        const stat = lstatSync(target)
        if (!stat.isFile() && !stat.isDirectory()) continue
        const real = realpathSync(target)
        if (!contained(relative(candidate.real, real))) continue
        found = relative(scan.root, target).replaceAll("\\", "/")
        directory = stat.isDirectory()
        break
      } catch {}
    }
    if (found) {
      if (directory) directories.push(found)
      else resolved.push(found)
    } else {
      missing.push(rel)
      resolved.push(rel)
    }
  }
  return { files: resolved, directories, missing }
}
export function mapFilesToRoot(directory: string, targetRoot: string, files: string[]) {
  let from = resolve(directory || targetRoot || ".")
  let to = resolve(targetRoot || directory || ".")
  try {
    from = realpathSync(from)
  } catch {}
  try {
    to = realpathSync(to)
  } catch {}
  const out: string[] = []
  for (const file of files) {
    if (typeof file !== "string") continue
    const rel = relative(to, resolve(from, file))
    if (contained(rel)) out.push(rel.replaceAll("\\", "/"))
  }
  return out
}
