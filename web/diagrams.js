import katex from 'katex'
import mermaid from 'mermaid'

const svgNS = 'http://www.w3.org/2000/svg'
const font = 'Inter, Microsoft YaHei UI, PingFang SC, Noto Sans CJK SC, system-ui, sans-serif'
const mathSize = 24
const limits = {
  maxSourceLength: 32_000, maxNodes: 400, maxEdges: 600, maxDepth: 32,
  maxLayoutWork: 250_000, maxOutputLength: 2_000_000,
}
const prefix = 'rc-diagram-' + Math.random().toString(36).slice(2, 10)
let counter = 0

function formulaSource(source) {
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']]) {
    if (source.startsWith(open) && source.endsWith(close) && source.length >= open.length + close.length) {
      source = source.slice(open.length, -close.length).trim()
      break
    }
  }
  if (!source || source.length > 16_000) throw new Error('公式不能为空或超过 16000 个字符')
  if (/\\(?:href|url|includegraphics|html(?:Class|Id|Data|Style))\b/i.test(source)) {
    throw new Error('公式不允许链接、图片或 HTML 命令')
  }
  return source
}

async function formula(root, source) {
  const doc = root.ownerDocument
  const content = doc.createElement('div')
  content.className = 'rc-diagram-formula'
  // 每个节点都有独立宏表，避免一条笔记的全局宏改变其他公式。
  katex.render(formulaSource(source), content, {
    displayMode: true, output: 'htmlAndMathml', throwOnError: true,
    trust: false, macros: Object.create(null), globalGroup: false, maxExpand: 512, maxSize: 60,
    strict: code => code === 'htmlExtension' ? 'error' : 'ignore',
  })
  root.append(content)

  // 离开相机变换测一次排版。之后由容器尺寸计算字号，改变节点尺寸无需重新解析。
  root.setAttribute('data-measuring', '')
  root.style.setProperty('--rc-formula-size', mathSize + 'px')
  doc.body.append(root)
  try {
    // 先触发排版，让当前公式使用的本地字体进入加载队列。
    void content.offsetHeight
    if (doc.fonts?.status === 'loading') await doc.fonts.ready
    const width = Math.max(content.scrollWidth, content.offsetWidth)
    const height = Math.max(content.scrollHeight, content.offsetHeight)
    if (!(width > 0 && height > 0)) throw new Error('无法测量公式尺寸')
    root.style.setProperty('--rc-math-x', mathSize * 100 / width + 'cqw')
    root.style.setProperty('--rc-math-y', mathSize * 100 / height + 'cqh')
    return {width, height}
  } finally {
    root.remove()
    root.removeAttribute('data-measuring')
  }
}

function checkMermaid(source) {
  if (source.length > limits.maxSourceLength) throw new Error('Mermaid 图表超过 32000 个字符')
  // 禁止用 YAML、初始化指令覆盖离线配置，普通 %% 注释和 <br/> 换行仍可用。
  if (/%%[^\S\r\n]*\{|^[^\S\r\n]*---[^\S\r\n]*$/m.test(source)) throw new Error('图表不能覆盖 Mermaid 初始化配置')
  if (/(?:^|[;\r\n])[^\S\r\n]*(?:click|links?|href)\b|@(?:import|font-face)\b|\burl\s*\(/i.test(source) ||
      /\b(?:(?:javascript|vbscript|blob)\s*:|(?:file|https?)\s*:\s*[/\\]|data\s*:\s*(?:[\w.+-]+\/|[;,]))/i.test(source) ||
      /<\s*(?:\/\s*)?(?:script|style|image|img|iframe|object|embed|svg|foreignObject|a)\b|!\[[^\][\r\n]*\]\s*\(|\bimg\s*:/i.test(source)) {
    throw new Error('图表不允许外部资源、链接或脚本')
  }
}

// Mermaid 13 使用独立的 SVG 写入器，静态主题直接把颜色和字体写成属性。
// 只将绘图原语送入宿主，丢弃 class 和内联样式，隔离宿主主题和图内的自定义类名。
const elements = new Set('svg g path rect circle ellipse polygon polyline line text tspan title desc defs linearGradient stop'.split(' '))
const attributes = new Set([
  'xmlns', 'viewBox', 'width', 'height', 'preserveAspectRatio', 'role', 'aria-roledescription',
  'aria-label', 'aria-hidden', 'transform', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r',
  'rx', 'ry', 'dx', 'dy', 'd', 'points', 'fill-opacity', 'fill-rule', 'clip-rule',
  'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-opacity', 'opacity', 'font-family', 'font-size', 'font-weight',
  'font-style', 'text-anchor', 'dominant-baseline', 'text-decoration', 'letter-spacing',
  'xml:space', 'offset', 'stop-opacity', 'gradientUnits',
])
const paints = new Set(['fill', 'stroke', 'color', 'stop-color'])
const color = /^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?|oklch|oklab)\([+\-.,% /0-9]+\))$/i

function cleanSvg(doc, markup, id) {
  // 先拦截任何资源元素，再用独立 XML 文档校验，不向画布写入未过滤的 HTML。
  if (/<(?:!|\?|(?:image|a|use|foreignObject|script|iframe|object|embed)\b)/i.test(markup)) {
    throw new Error('图表包含不支持的嵌入资源或链接')
  }
  const parsed = new doc.defaultView.DOMParser().parseFromString(markup, 'image/svg+xml')
  const svg = parsed.documentElement
  if (svg.localName !== 'svg' || svg.namespaceURI !== svgNS) throw new Error('图表未生成有效 SVG')
  const nodes = [svg, ...svg.querySelectorAll('*')]
  const ids = new Map()
  for (const node of nodes) {
    const name = node.getAttribute('id')
    if (name) ids.set(name, node === svg ? id : id + '-' + ids.size)
  }
  for (const node of nodes) {
    if (node.namespaceURI !== svgNS || !elements.has(node.localName)) {
      node.remove()
      continue
    }
    for (const {name, value} of [...node.attributes]) {
      if (name === 'id' && ids.has(value)) {
        node.setAttribute(name, ids.get(value))
      } else if (name === 'aria-labelledby' || name === 'aria-describedby') {
        const refs = value.split(/\s+/).map(key => ids.get(key)).filter(Boolean)
        if (refs.length) node.setAttribute(name, refs.join(' '))
        else node.removeAttribute(name)
      } else if (paints.has(name)) {
        if (color.test(value)) continue
        const local = /^url\(#([\w-]+)\)$/.exec(value)
        if (!local || !ids.has(local[1])) throw new Error('图表引用了外部绘制资源')
        node.setAttribute(name, 'url(#' + ids.get(local[1]) + ')')
      } else if (!attributes.has(name) || /url\s*\(|[\\;{}]/i.test(value)) {
        node.removeAttribute(name)
      }
    }
  }
  svg.setAttribute('id', id)
  svg.setAttribute('class', 'rc-diagram-svg')
  svg.setAttribute('width', '100%')
  svg.setAttribute('height', '100%')
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  return doc.importNode(svg, true)
}

async function chart(root, source, dark) {
  checkMermaid(source)
  const id = prefix + '-' + (++counter).toString(36)
  // 独立 Web 与 Node 单元测试使用离线 Mermaid 13；Obsidian 端构建时整体替换为 obsidian/diagrams.js。
  const {svg, width, height} = await mermaid.render(id, source, {
    config: {
      startOnLoad: false, securityLevel: 'stricter', linkSchemes: [], imageLabels: false,
      limits, deterministic: true, fontFamily: font, output: {cssVariables: false, dataAst: false},
      theme: dark ? 'dark' : 'base',
      ...(!dark && {themeVariables: {
        primaryColor: '#e4f1ec', primaryTextColor: '#213130', primaryBorderColor: '#4a8178',
        lineColor: '#397469', secondaryColor: '#fff0dc', tertiaryColor: '#f3f7f5',
        noteBkgColor: '#fff2de', noteTextColor: '#4b4238', noteBorderColor: '#c59059',
      }}),
    },
  })
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Mermaid 图表尺寸无效')
  }
  root.append(cleanSvg(root.ownerDocument, svg, id))
  return {width: Math.ceil(width), height: Math.ceil(height)}
}

/** parent 专用于图形。成功后一次性替换旧内容，返回未受画布相机影响的固有尺寸。 */
export async function renderDiagram(parent, spec) {
  const {type, source} = spec ?? {}
  if (type !== 'latex' && type !== 'mermaid') throw new Error('未知的图形类型')
  if (typeof source !== 'string' || !source.trim()) throw new Error('请输入公式或图表源码')
  const doc = parent.ownerDocument
  const dark = Boolean(parent.closest?.('.theme-dark') || doc.body.classList.contains('theme-dark'))
  const root = doc.createElement('div')
  root.className = 'rc-diagram'
  root.setAttribute('data-kind', type)
  root.setAttribute('data-tone', dark ? 'dark' : 'light')
  root.dir = 'ltr'
  try {
    const size = type === 'latex'
      ? await formula(root, source.trim())
      : await chart(root, source.trim(), dark)
    parent.replaceChildren(root)
    return size
  } catch (error) {
    const kind = type === 'latex' ? '公式' : 'Mermaid 图表'
    throw new Error(kind + '渲染失败，' + String(error?.message ?? error).slice(0, 260), {cause: error})
  }
}
