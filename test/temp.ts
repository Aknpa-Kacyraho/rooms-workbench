import { mkdirSync } from "node:fs"
import { join } from "node:path"

export function tmpdir() {
  const root = join(import.meta.dirname, "..", ".tmp")
  mkdirSync(root, { recursive: true })
  return root
}
