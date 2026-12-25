// Obsidian 与 Morz 共享的公式/图表 SVG 解析、清洗、离屏测量与容器查询缩放工具。
import { hostGlobal } from '../timers.js'

export const SVG_NS = 'http://www.w3.org/2000/svg'
export const FORMULA_BASE_SIZE = 24

export function stripFormulaDelimiters(source, emptyMessage = '公式不能为空') {
  let cleaned = source
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']]) {
    if (cleaned.startsWith(open) && cleaned.endsWith(close) && cleaned.length >= open.length + close.length) {
      cleaned = cleaned.slice(open.length, -close.length).trim()
      break
    }
  }
  if (!cleaned) throw new Error(emptyMessage)
  return cleaned
}

export function parsePositiveNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0
  if (typeof value !== 'string') return 0
  const trimmed = value.trim()
  if (!trimmed || trimmed.endsWith('%')) return 0
  const num = Number.parseFloat(trimmed)
  return Number.isFinite(num) && num > 0 ? num : 0
}

export function viewBoxSize(svg) {
  const viewBox = svg.getAttribute('viewBox')
  if (!viewBox) return { width: 0, height: 0 }
  const parts = viewBox.trim().split(/[\s,]+/).map(Number)
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
    return { width: parts[2], height: parts[3] }
  }
  return { width: 0, height: 0 }
}

export function measureSvgDimensions(svg, width, height) {
  let w = parsePositiveNumber(width)
  let h = parsePositiveNumber(height)
  if (!(w > 0 && h > 0)) {
    const vb = viewBoxSize(svg)
    w = vb.width
    h = vb.height
  }
  if (!(w > 0 && h > 0)) {
    w = parsePositiveNumber(svg.getAttribute('width'))
    h = parsePositiveNumber(svg.getAttribute('height'))
  }
  return { width: w, height: h }
}

export function addClassName(el, name) {
  if (el.classList?.add) {
    el.classList.add(name)
    return
  }
  const existing = el.getAttribute('class')?.trim() ?? ''
  const classes = existing ? existing.split(/\s+/) : []
  if (!classes.includes(name)) classes.push(name)
  el.setAttribute('class', classes.join(' '))
}

export function createDomParser(doc, unavailableMessage = '当前环境缺少 SVG 解析器') {
  const Parser = doc.defaultView?.DOMParser ?? hostGlobal().DOMParser
  if (typeof Parser !== 'function') throw new Error(unavailableMessage)
  return new Parser()
}

export function parseSanitizedHtmlFragment(doc, html, unavailableMessage) {
  const parser = createDomParser(doc, unavailableMessage)
  const parsed = parser.parseFromString(html, 'text/html')
  for (const script of parsed.querySelectorAll?.('script') ?? []) script.remove()
  const fragment = doc.createDocumentFragment()
  for (const child of Array.from(parsed.body?.childNodes ?? [])) {
    fragment.append(typeof doc.importNode === 'function' ? doc.importNode(child, true) : child)
  }
  return fragment
}

export function parseSvgElement(doc, markup, { unavailableMessage, invalidMessage = '图表未生成有效 SVG' } = {}) {
  const parser = createDomParser(doc, unavailableMessage)
  const xmlDoc = parser.parseFromString(markup, 'image/svg+xml')
  const xmlSvg = xmlDoc?.documentElement
  if (xmlSvg && xmlSvg.localName === 'svg' && xmlSvg.namespaceURI === SVG_NS &&
      !xmlDoc.querySelector?.('parsererror')) {
    return xmlSvg
  }
  const htmlDoc = parser.parseFromString(markup, 'text/html')
  const htmlSvg = htmlDoc?.body?.querySelector?.('svg') ?? htmlDoc?.querySelector?.('svg')
  if (htmlSvg && htmlSvg.localName === 'svg') return htmlSvg
  throw new Error(invalidMessage)
}

export function measureMountedElement(doc, root, target) {
  root.setAttribute('data-measuring', '')
  doc.body.append(root)
  try {
    void target.offsetHeight
    const rect = target.getBoundingClientRect?.()
    const width = Math.max(target.scrollWidth || 0, target.offsetWidth || 0, rect?.width || 0)
    const height = Math.max(target.scrollHeight || 0, target.offsetHeight || 0, rect?.height || 0)
    return { width, height }
  } finally {
    root.remove()
    root.removeAttribute('data-measuring')
  }
}

export function finalizeMountedSvg(doc, root, parsedSvg, { hintWidth, hintHeight, invalidSizeMessage = 'Mermaid 图表尺寸无效' } = {}) {
  for (const script of parsedSvg.querySelectorAll?.('script') ?? []) script.remove()
  const svg = typeof doc.importNode === 'function' ? doc.importNode(parsedSvg, true) : parsedSvg
  let { width, height } = measureSvgDimensions(svg, hintWidth, hintHeight)
  if (!(width > 0 && height > 0) && doc.body) {
    root.append(svg)
    const measured = measureMountedElement(doc, root, svg)
    width = measured.width
    height = measured.height
    svg.remove()
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(invalidSizeMessage)
  }
  if (!svg.getAttribute('viewBox')) {
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  }
  addClassName(svg, 'rc-diagram-svg')
  if (svg.style) {
    svg.style.maxWidth = ''
    svg.style.maxHeight = ''
  }
  svg.setAttribute('width', '100%')
  svg.setAttribute('height', '100%')
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  root.append(svg)
  return { width: Math.ceil(width), height: Math.ceil(height) }
}
