// node tools/build-plugin.mjs
// 纯 Node.js + esbuild 构建 Obsidian 插件，无 Bun/Rust 依赖，确保官方构建校验 100% 可复现。
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { buildSharedCss, readUtf8 } from './build-css.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const file = relativePath => resolve(root, relativePath)
const MAX_MAIN_BYTES = 5 * 1024 * 1024

function obsidianAliasPlugin() {
  const swaps = new Map([
    [file('web/diagrams.js'), file('obsidian/diagrams.js')],
    [file('web/pdf-loader.js'), file('obsidian/pdf-loader.js')],
    [file('web/ui/rune-surface.js'), file('web/host/rune-surface-stub.js')],
  ])
  return {
    name: 'obsidian-runtime-aliases',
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

export async function buildPlugin() {
  const distDir = file('dist/obsidian/rune-canvas')
  await mkdir(distDir, { recursive: true })

  const result = await build({
    stdin: {
      contents: 'import Plugin from "./obsidian/main.js"; module.exports = Plugin;',
      resolveDir: root,
      sourcefile: 'plugin-entry.js',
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
    external: ['obsidian', 'electron', '@codemirror/view', '@codemirror/state'],
    define: {
      'import.meta.url': JSON.stringify('file:///rune-canvas/main.js'),
    },
    plugins: [obsidianAliasPlugin()],
  })

  if (!result.outputFiles || result.outputFiles.length !== 1) {
    throw new Error('Obsidian 插件打包输出不完整')
  }
  const code = result.outputFiles[0].text
  if (!code.includes('H4sI') && !code.includes('AGFzbQ')) {
    throw new Error('插件包未嵌入核心 WASM 模块')
  }
  if (code.includes('LiberationSans-Regular.ttf')) {
    throw new Error('插件包不应内联 pdfjs-dist 资源，应复用 Obsidian 内置 loadPdfJs()')
  }
  if (code.includes('KaTeX parse error') || code.includes('katex-mathml')) {
    throw new Error('插件包不应内联 KaTeX，应复用 Obsidian 内置 MathJax 引擎')
  }
  if (code.includes('mermaidAPI') || code.includes('flowchart-elk')) {
    throw new Error('插件包不应内联 Mermaid，应复用 Obsidian 内置 loadMermaid()')
  }
  if (code.includes('rc-morz-') || code.includes('morz:plugin-view')) {
    throw new Error('Obsidian 插件包不得包含 Morz 专属代码或事件')
  }
  new Function(code)

  const bytes = Buffer.byteLength(code)
  if (bytes >= MAX_MAIN_BYTES) {
    throw new Error(`main.js 体积为 ${(bytes / 1024 / 1024).toFixed(2)} MiB，超过 5 MiB 同步上限`)
  }

  const styles = (await buildSharedCss(root, { includeMath: false })) + '\n' + (await readUtf8(root, 'web/note-embeds.css'))
  if (styles.includes('RuneKaTeX_')) {
    throw new Error('插件样式不应内联 KaTeX 字体，应复用 Obsidian 内置 MathJax 样式')
  }
  if (styles.includes('.rc-morz-') || styles.includes('--mz-chrome-height')) {
    throw new Error('Obsidian 插件样式不得混入 Morz 专属 CSS 变量或选择器')
  }
  if (/!important\b/.test(styles) || /\bmjx-(?:container|math)\b/.test(styles)) {
    throw new Error('Obsidian 插件样式不得包含 !important 或未知自定义标签选择器 mjx-*')
  }

  await Promise.all([
    writeFile(file('main.js'), code),
    writeFile(file('styles.css'), styles),
    writeFile(resolve(distDir, 'main.js'), code),
    writeFile(resolve(distDir, 'styles.css'), styles),
    copyFile(file('manifest.json'), resolve(distDir, 'manifest.json')),
  ])

  console.log(`main.js ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(2)} MiB)`)
  console.log(`styles.css ${Buffer.byteLength(styles)} bytes`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPlugin()
}
