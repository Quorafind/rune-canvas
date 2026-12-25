// node tools/build-morz.mjs
// 纯 Node.js + esbuild 构建 Morz Native SDK (v1.30) 插件包，输出至 dist/morz/rune-canvas/。
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { buildSharedCss, readUtf8 } from './build-css.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const file = relativePath => resolve(root, relativePath)
const MAX_MAIN_BYTES = 5 * 1024 * 1024

const VALID_CATEGORIES = new Set([
  'editing', 'navigation', 'data', 'files', 'visualization',
  'ai', 'appearance', 'integration', 'fun', 'other',
])
const VALID_PERMISSIONS = new Set([
  'vault:read', 'vault:write', 'workspace', 'editor:insert', 'editor:highlight',
  'editor:direct', 'editor:word-segmenter', 'views', 'settings', 'http', 'tools', 'ai',
])

function morzAliasPlugin() {
  const swaps = new Map([
    [file('web/diagrams.js'), file('morz/diagrams.js')],
    [file('web/pdf-loader.js'), file('morz/pdf-loader.js')],
    [file('web/ui/rune-surface.js'), file('web/host/rune-surface-stub.js')],
  ])
  return {
    name: 'morz-runtime-aliases',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\./ }, args => {
        if (!args.resolveDir) return null
        const target = resolve(args.resolveDir, args.path)
        const replacement = swaps.get(target)
        return replacement ? { path: replacement } : null
      })
    },
  }
}

function validateMorzManifest(manifest) {
  if (manifest.sdk !== 1) throw new Error('morz/manifest.json 必须声明 "sdk": 1')
  if (!manifest.id || !manifest.name || !manifest.description) {
    throw new Error('morz/manifest.json 缺少 id/name/description')
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(manifest.version || ''))) {
    throw new Error(`morz/manifest.json 版本号不是合法 semver: ${manifest.version}`)
  }
  if (!manifest.nameI18n?.zh || !manifest.descriptionI18n?.zh) {
    throw new Error('morz/manifest.json 必须提供中文 nameI18n.zh 与 descriptionI18n.zh')
  }
  if (!VALID_CATEGORIES.has(manifest.category)) {
    throw new Error(`morz/manifest.json category 非法: ${manifest.category}`)
  }
  if (!/^0\.3\.\d+$/.test(String(manifest.minAppVersion || ''))) {
    throw new Error(`morz/manifest.json minAppVersion 必须写核心版本 0.3.x，当前为 ${manifest.minAppVersion}`)
  }
  if (manifest.main !== 'main.js' || manifest.styles !== 'styles.css') {
    throw new Error('morz/manifest.json 必须声明 main: "main.js" 和 styles: "styles.css"')
  }
  if (!Array.isArray(manifest.permissions) || !manifest.permissions.every(p => VALID_PERMISSIONS.has(p))) {
    throw new Error('morz/manifest.json permissions 含非法权限项')
  }
}

export async function buildMorz() {
  const distDir = file('dist/morz/rune-canvas')
  await mkdir(distDir, { recursive: true })

  const rootManifest = JSON.parse(await readFile(file('manifest.json'), 'utf8'))
  const morzManifest = JSON.parse(await readFile(file('morz/manifest.json'), 'utf8'))
  morzManifest.version = rootManifest.version
  validateMorzManifest(morzManifest)

  const result = await build({
    stdin: {
      contents: 'import { activate, deactivate } from "./morz/main.js"; module.exports = { activate, deactivate };',
      resolveDir: root,
      sourcefile: 'morz-entry.js',
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    define: {
      'import.meta.url': JSON.stringify('file:///rune-canvas-morz/main.js'),
    },
    plugins: [morzAliasPlugin()],
  })

  if (!result.outputFiles || result.outputFiles.length !== 1) {
    throw new Error('Morz 插件打包输出不完整')
  }
  const code = result.outputFiles[0].text
  if (!code.includes('H4sI') && !code.includes('AGFzbQ')) {
    throw new Error('Morz 插件包未嵌入核心 WASM 模块')
  }
  if (code.includes('LiberationSans-Regular.ttf')) {
    throw new Error('Morz 插件包不应内联 pdfjs-dist 资源，应复用 ctx.render.pdf()')
  }
  if (code.includes('KaTeX parse error') || code.includes('katex-mathml')) {
    throw new Error('Morz 插件包不应内联 KaTeX，应复用 ctx.render.math()')
  }
  if (code.includes('mermaidAPI') || code.includes('flowchart-elk')) {
    throw new Error('Morz 插件包不应内联 Mermaid，应复用 ctx.render.diagram()')
  }

  // 对齐 Morz 市场确定性安全校验门禁
  const forbidden = [
    [/\beval\s*\(/, '禁止使用 eval()'],
    [/\bnew\s+Function\s*\(/, '禁止使用 new Function()'],
    [/\bwindow\.app\b/, '禁止依赖 Obsidian 兼容层 window.app'],
    [/\brequire\s*\(\s*["'](?:fs|path|child_process|electron|obsidian)["']\s*\)/, '禁止引入 Node/Electron/Obsidian 模块'],
  ]
  for (const [pattern, reason] of forbidden) {
    if (pattern.test(code)) {
      throw new Error(`Morz 安全检查未通过：${reason}`)
    }
  }

  // 校验语法并验证 CJS 导出包含 activate / deactivate
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    Blob,
    Event,
    AbortController,
    AbortSignal,
    DOMException,
    atob,
    btoa,
    structuredClone,
  }
  sandbox.exports = sandbox.module.exports
  new vm.Script(code, { filename: 'morz-main.js' }).runInNewContext(sandbox)
  if (typeof sandbox.module.exports?.activate !== 'function' || typeof sandbox.module.exports?.deactivate !== 'function') {
    throw new Error('Morz 打包产物未导出 activate / deactivate 函数')
  }

  const bytes = Buffer.byteLength(code)
  if (bytes >= MAX_MAIN_BYTES) {
    throw new Error(`morz main.js 体积为 ${(bytes / 1024 / 1024).toFixed(2)} MiB，超过 5 MiB 上限`)
  }

  const styles = (await buildSharedCss(root, { includeMath: false })) + '\n' + (await readUtf8(root, 'morz/morz.css'))
  if (styles.includes('RuneKaTeX_')) {
    throw new Error('Morz 插件样式不应内联 KaTeX 字体')
  }
  if (/!important\b/.test(styles) || /\bmjx-(?:container|math)\b/.test(styles)) {
    throw new Error('Morz 插件样式不得包含 !important 或未知自定义标签选择器 mjx-*')
  }

  const manifestPath = file('morz/manifest.json')
  const existingManifest = await readFile(manifestPath, 'utf8')
  const manifestJson = JSON.stringify(morzManifest, null, 2) + '\n'
  const tasks = [
    writeFile(resolve(distDir, 'main.js'), code),
    writeFile(resolve(distDir, 'styles.css'), styles),
    writeFile(resolve(distDir, 'manifest.json'), manifestJson),
    copyFile(file('morz/icon.svg'), resolve(distDir, 'icon.svg')),
    copyFile(file('README.md'), resolve(distDir, 'README.md')),
    copyFile(file('README.zh-CN.md'), resolve(distDir, 'README.zh-CN.md')),
  ]
  if (existingManifest !== manifestJson) {
    tasks.push(writeFile(manifestPath, manifestJson))
  }
  await Promise.all(tasks)

  console.log(`morz main.js ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(2)} MiB)`)
  console.log(`morz styles.css ${Buffer.byteLength(styles)} bytes`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildMorz()
}
