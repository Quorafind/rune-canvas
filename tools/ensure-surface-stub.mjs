// node tools/ensure-surface-stub.mjs
// 当本地尚未构建 Rune WASM 表面时，生成轻量 stub 以便纯 Node 单元测试直接运行。
// 若 web/generated/surface.js 已存在（含真实 WASM 产物），则保持原样不覆盖。
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = resolve(root, 'web/generated/surface.js')

if (!existsSync(target)) {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(
    target,
    '// 由 tools/ensure-surface-stub.mjs 生成的纯测试占位模块，正式 Web 构建请运行 npm run build:surface。\n'
      + 'export async function initSurface() {}\n'
      + 'export const compressedSurface = "";\n'
      + 'export class RuneCpu {}\n'
      + 'export class RuneGpu {}\n',
    'utf8',
  )
}
