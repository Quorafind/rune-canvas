// bun tools/build-core.mjs。生成 Web 与 Obsidian 共用的离线 WASM 模块。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const local = join(root, 'target/rust-1.100.1/bin/cargo.exe')
const configured = existsSync(local) && existsSync(join(root, 'target/local.toml'))
const cargo = configured ? local : 'cargo'
const args = configured ? ['--config', 'target/local.toml', '--offline'] : []
const run = (cmd, argv, capture = false) => execFileSync(cmd, argv, {
  cwd: root,
  windowsHide: true,
  stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  encoding: 'utf8',
})
const manifest = readFileSync(join(root, 'crates/web-core/Cargo.toml'), 'utf8')
const version = manifest.match(/^wasm-bindgen\s*=\s*"=([\d.]+)"/m)?.[1]
const cli = 'wasm-bindgen'
if (!version || run(cli, ['--version'], true).trim() !== 'wasm-bindgen ' + version) {
  throw new Error('需要 wasm-bindgen-cli ' + version + '，请保持 CLI 和 Rust 依赖的版本一致')
}
const metadata = run(cargo, [...args, 'metadata', '--locked', '--format-version', '1', '--no-deps'], true)
// 区分 WASM 与桌面目标的宿主构建目录，允许两端同时发布。
const target = join(JSON.parse(metadata).target_directory, 'web-target')
const stage = join(target, 'web-bindgen')
const output = join(root, 'web/generated')
run(cargo, [...args, 'build', '--locked', '-p', 'web-core', '--target-dir', target,
  '--target', 'wasm32-unknown-unknown', '--release'])
run(cli, ['--target', 'web', '--out-dir', stage, '--out-name', 'core', '--no-typescript',
  '--omit-default-module-path', '--remove-name-section', '--remove-producers-section',
  join(target, 'wasm32-unknown-unknown/release/web_core.wasm')])

// 只导出同步初始化，打包时去掉下载模块的默认加载器。线程间共享已编译的 Module。
const binding = join(stage, 'bindings.js')
writeFileSync(binding, "export * from './core.js'\n")
const build = (entry, format) => run('bun', ['build', entry, '--root=' + root,
  '--target=browser', '--format=' + format], true)
const js = build(binding, 'esm')
const bytes = readFileSync(join(stage, 'core_bg.wasm'))
const module = await WebAssembly.compile(bytes)
const exports = new Set(WebAssembly.Module.exports(module).map(item => item.name))
for (const name of [
  'canvas_json', 'from_excalidraw_md', 'to_excalidraw_md', 'parse_markdown', 'outline', 'arrange_items',
  'kit_mindmap_state', 'kit_mindmap_op', 'kit_search', 'kit_fold_cards', 'kit_fit_nodes', 'kit_auto_link',
]) {
  if (!exports.has(name)) throw new Error('WASM 缺少导出函数 ' + name)
}
mkdirSync(output, { recursive: true })
const banner = '// 由 tools/build-core.mjs 生成，修改源文件后重新构建。\n'
writeFileSync(join(output, 'bindings.js'), banner + js)
const worker = build('crates/web-core/worker.js', 'iife')
const packed = gzipSync(bytes, { level: 9 })
writeFileSync(join(output, 'module.js'), banner
  + 'export const workerSource = ' + JSON.stringify(worker) + '\n'
  + 'export const wasmGzipBase64 = ' + JSON.stringify(packed.toString('base64')) + '\n')
console.log('web/generated 已更新，内嵌 WASM ' + bytes.byteLength + ' 字节（gzip ' + packed.byteLength + ' 字节）')
