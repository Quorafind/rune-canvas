import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const CSS_MODULES = [
  'studio',
  'media',
  'notes',
  'diagrams',
  'embedded-editor',
  'embedded',
  'arrange',
  'mindmap',
  'quick-settings',
  'history',
  'layers',
  'backlinks',
  'nested',
  'minimap',
  'context-menu',
  'tooltips',
  'rune',
]

export function readUtf8(root, relativePath) {
  return readFile(resolve(root, relativePath), 'utf8')
}

// 字体仅用于本应用，避免在 Obsidian 中替换其它插件的 KaTeX 样式。
export async function buildMathCss(root) {
  let src = await readUtf8(root, 'node_modules/katex/dist/katex.css')
  for (const [rule, name] of src.matchAll(/src: url\(fonts\/([\w-]+\.woff2)\)[^;]*;/g)) {
    const data = await readFile(resolve(root, 'node_modules/katex/dist/fonts/' + name))
    src = src.replace(rule, 'src: url(data:font/woff2;base64,' + data.toString('base64') + ') format("woff2");')
  }
  if (src.includes('url(fonts/')) throw new Error('KaTeX 字体未完整打包')
  return src
    .replaceAll('KaTeX_', 'RuneKaTeX_')
    .replace(/^(\s*)(\.katex|body\b)/gm, (_, space, selector) =>
      space + '.rc-diagram' + (selector === 'body' ? '' : ' ' + selector))
}

export async function buildSharedCss(root, { includeMath = true } = {}) {
  const parts = await Promise.all([
    ...(includeMath ? [buildMathCss(root)] : []),
    ...CSS_MODULES.map(name => readUtf8(root, 'web/' + name + '.css')),
  ])
  return parts.join('\n')
}
