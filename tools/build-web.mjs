// node tools/build-web.mjs
// 纯 Node.js + esbuild 构建完整离线独立 Web 版（内嵌 Mermaid、PDF.js、KaTeX 与 Rune WASM 表面）。
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { buildSharedCss, readUtf8 } from './build-css.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const file = relativePath => resolve(root, relativePath)

async function pdfAssets() {
  const base = 'node_modules/pdfjs-dist/'
  const files = Object.create(null)
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    for (const name of await readdir(file(base + folder))) {
      if (!/\.(bcmap|pfb|ttf|icc)$/.test(name) && !['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm'].includes(name)) {
        continue
      }
      const ref = folder + '/' + name
      files[ref] = (await readFile(file(base + ref))).toString('base64')
    }
  }
  const worker = await readUtf8(root, base + 'legacy/build/pdf.worker.min.mjs')
  return JSON.stringify(JSON.stringify({ files, worker }))
}

async function bundledDemo(title) {
  const body = JSON.parse(await readUtf8(root, 'examples/' + title + '.canvas'))
  const embedded = Object.create(null)
  const addAssets = async (board, depth) => {
    for (const node of board.nodes) {
      if (node.type !== 'file' || embedded[node.file]) continue
      if (!/^(media\/)?[^\\/:]+$/u.test(node.file) || node.file.startsWith('.')) {
        throw new Error('示例附件必须在 examples 或 media 目录')
      }
      const data = await readFile(file('examples/' + node.file))
      const type = node.file.endsWith('.md') ? 'text/markdown'
        : node.file.endsWith('.mp4') ? 'video/mp4'
        : node.file.endsWith('.pdf') ? 'application/pdf'
        : node.file.endsWith('.canvas') ? 'application/json'
        : 'image/png'
      embedded[node.file] = 'data:' + type + ';base64,' + data.toString('base64')
      if (type === 'application/json' && depth < 5) {
        await addAssets(JSON.parse(data.toString('utf8')), depth + 1)
      }
    }
  }
  await addAssets(body, 0)
  return JSON.stringify([body, embedded, title])
}

export async function buildWeb() {
  const surfacePath = file('web/generated/surface.js')
  if (!existsSync(surfacePath)) {
    throw new Error('缺少 web/generated/surface.js，请先运行 npm run build:surface')
  }
  const surfaceCode = await readFile(surfacePath, 'utf8')
  const surfacePayload = surfaceCode.match(/export\s+const\s+compressedSurface\s*=\s*(["'])([^"']*)\1/)
  if (!surfacePayload || surfacePayload[2].trim().length === 0) {
    throw new Error('web/generated/surface.js 仅包含测试占位（compressedSurface 为空），正式 Web 构建请先运行 npm run build:surface')
  }
  const outDir = file('dist/web')
  await mkdir(outDir, { recursive: true })

  const [nav, arrange, embeds, studio, assets, sharedCss] = await Promise.all([
    bundledDemo('Navigator'),
    bundledDemo('Arrange'),
    bundledDemo('Embeds'),
    bundledDemo('Studio'),
    pdfAssets(),
    buildSharedCss(root),
  ])

  const entrySource =
    'import { start } from "./web/browser.js";\n' +
    'start(...(location.hash === "#nested" ? ' + nav +
    ' : location.hash === "#arrange" ? ' + arrange +
    ' : location.hash === "#embeds" ? ' + embeds +
    ' : ' + studio + ')).catch(e => {\n' +
    '  document.getElementById("app").textContent = "画布启动失败　" + e.message;\n' +
    '  console.error(e);\n' +
    '});\n'

  const result = await build({
    stdin: {
      contents: entrySource,
      resolveDir: root,
      sourcefile: 'browser-entry.js',
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: false,
    sourcemap: false,
    legalComments: 'none',
    logOverride: { 'duplicate-object-key': 'silent' },
    define: {
      'import.meta.url': JSON.stringify('file:///rune-canvas/main.js'),
      __RUNE_PDF_ASSETS__: assets,
    },
  })

  if (!result.outputFiles || result.outputFiles.length !== 1) {
    throw new Error('独立 Web 打包输出不完整')
  }
  const code = result.outputFiles[0].text
  if (!code.includes('H4sI') && !code.includes('AGFzbQ')) {
    throw new Error('独立 Web 包未嵌入核心 WASM 模块')
  }
  if (!code.includes('LiberationSans-Regular.ttf') || !code.includes('PDFWorker')) {
    throw new Error('独立 Web 包未嵌入 PDF 引擎')
  }
  new Function(code)

  const styles =
    'html,body,#app{width:100%;height:100%;margin:0;overflow:hidden;background:#f6f7f4;color:#213130;font:14px system-ui,sans-serif}\n' +
    sharedCss

  await Promise.all([
    writeFile(resolve(outDir, 'app.js'), code),
    writeFile(resolve(outDir, 'styles.css'), styles),
    copyFile(file('web/index.html'), resolve(outDir, 'index.html')),
  ])

  console.log(`dist/web/app.js ${Buffer.byteLength(code)} bytes`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildWeb()
}
