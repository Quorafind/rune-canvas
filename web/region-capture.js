/**
 * 离屏高清选区截图导出器（2×–3× Retina PNG）：
 * - 形状 SVG / Mermaid / LaTeX / 笔迹文件：完整内联计算样式，按目标像素 dpr 倍高清矢量栅格化，彻底不虚；
 * - Markdown / 文本 / Bases 卡片：通过同源 data:image/svg+xml <foreignObject> 高清还原真实排版（任务复选框、
 *   标题、加粗、代码块、内嵌图片与暗色/亮色主题），并自动替换复选框为矢量 SVG、内联图片为 data URI 防止 Taint；
 * - 嵌套子画布：递归渲染子画布内部的真实卡片、图片、图形、连线与手绘笔迹；
 * - 全链路配备离屏防污染探针，杜绝 Tainted canvases may not be exported。
 */
import { bounds, clamp, colorOf, curve, gridStep } from './ui/geometry.js'
import { arrowPointsFromDir, buildEdgeGeometry, edgeDashArray, edgeWidthMultiplier } from './ui/edge-path.js'
import { isShape, renderShape } from './shapes.js'
import { specOf } from './embedded.js'
import { isCanvas } from './nested.js'
import { isDrawing } from './ui/drawing-file.js'
import { isBase, markdown } from './ui/view.js'
import { delayCall, hostGlobal } from './timers.js'

const XHTML_NS = 'http://www.w3.org/1999/xhtml'
const SVG_NS = 'http://www.w3.org/2000/svg'

const HTML_STYLE_PROPS = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'inset',
  'box-sizing', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'overflow', 'overflow-x', 'overflow-y',
  'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'gap', 'row-gap', 'column-gap',
  'flex-grow', 'flex-shrink', 'flex-basis', 'align-self',
  'grid-template-columns', 'grid-template-rows', 'place-items', 'place-content',
  'color', 'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius', 'box-shadow',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration', 'text-decoration-line', 'text-decoration-color', 'text-overflow', 'text-indent',
  'white-space', 'word-break', 'overflow-wrap', 'vertical-align',
  'list-style-type', 'list-style-position', 'opacity', 'visibility', 'transform', 'transform-origin',
  'border-collapse', 'border-spacing', 'table-layout',
]

const SVG_STYLE_PROPS = [
  'fill', 'fill-opacity', 'fill-rule',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'opacity', 'visibility', 'display', 'color',
  'font-family', 'font-size', 'font-weight', 'font-style',
  'text-anchor', 'dominant-baseline', 'letter-spacing', 'text-decoration',
]

function intersects(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.arcTo(x + w, y, x + w, y + h, rad)
  ctx.arcTo(x + w, y + h, x, y + h, rad)
  ctx.arcTo(x, y + h, x, y, rad)
  ctx.arcTo(x, y, x + w, y, rad)
  ctx.closePath()
}

function resolveCssColor(raw, fallback, tokens) {
  if (!raw || typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed.includes('var(')) return trimmed
  const replaced = trimmed.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fb) => {
    const val = tokens[name]
    return val || (fb ? fb.trim() : fallback)
  })
  return replaced || fallback
}

function createTaintProbe(doc) {
  let probeCanvas = null
  let probeCtx = null
  return function isSafeDrawable(source) {
    if (!source) return false
    if (!probeCanvas) {
      probeCanvas = doc.createElement('canvas')
      probeCanvas.width = 2
      probeCanvas.height = 2
      probeCtx = probeCanvas.getContext?.('2d') || null
    }
    if (!probeCtx || typeof probeCtx.getImageData !== 'function') return true
    try {
      probeCtx.clearRect(0, 0, 2, 2)
      probeCtx.drawImage(source, 0, 0, 1, 1)
      probeCtx.getImageData(0, 0, 1, 1)
      return true
    } catch {
      probeCanvas = null
      probeCtx = null
      return false
    }
  }
}

function decodeImageUrl(url, win, crossOrigin = null) {
  return new Promise(resolve => {
    try {
      const img = new win.Image()
      if (crossOrigin) img.crossOrigin = crossOrigin
      img.onload = () => resolve(img)
      img.onerror = () => resolve(null)
      img.src = url
    } catch {
      resolve(null)
    }
  })
}

async function blobToDataUrl(blob, win) {
  const Reader = win?.FileReader || (typeof FileReader === 'function' ? FileReader : null)
  if (!Reader) return null
  return new Promise(resolve => {
    try {
      const reader = new Reader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(blob)
    } catch {
      resolve(null)
    }
  })
}

async function fetchAsDataUrl(src, win) {
  if (!src || typeof src !== 'string') return null
  if (src.startsWith('data:')) return src
  if (typeof win?.fetch !== 'function') return null
  try {
    const resp = await win.fetch(src)
    if (!resp?.ok) return null
    const blob = await resp.blob()
    if (!blob || blob.size === 0) return null
    return await blobToDataUrl(blob, win)
  } catch {
    return null
  }
}

async function resolveCleanImage(imgEl, isSafeDrawable, win) {
  if (!imgEl || !imgEl.complete || !(imgEl.naturalWidth > 0)) return null
  if (isSafeDrawable(imgEl)) return imgEl
  const src = imgEl.currentSrc || imgEl.src
  if (!src) return null
  if (typeof win?.fetch === 'function' && typeof win?.URL?.createObjectURL === 'function') {
    let blobUrl = null
    try {
      const resp = await win.fetch(src)
      if (resp?.ok) {
        const blob = await resp.blob()
        if (blob && blob.size > 0) {
          blobUrl = win.URL.createObjectURL(blob)
          const cleanImg = await decodeImageUrl(blobUrl, win)
          win.URL.revokeObjectURL(blobUrl)
          blobUrl = null
          if (cleanImg && isSafeDrawable(cleanImg)) return cleanImg
        }
      }
    } catch {
      if (blobUrl) {
        try { win.URL.revokeObjectURL(blobUrl) } catch { /* 忽略回收失败 */ }
      }
    }
  }
  const corsImg = await decodeImageUrl(src, win, 'anonymous')
  if (corsImg && isSafeDrawable(corsImg)) return corsImg
  return null
}

function drawFittedImage(ctx, img, x, y, w, h, mode = 'contain') {
  const iw = img.naturalWidth || img.width || w
  const ih = img.naturalHeight || img.height || h
  if (!(iw > 0 && ih > 0 && w > 0 && h > 0)) {
    ctx.drawImage(img, x, y, w, h)
    return
  }
  if (mode === 'stretch') {
    ctx.drawImage(img, x, y, w, h)
    return
  }
  const scale = mode === 'cover' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih)
  const dw = iw * scale
  const dh = ih * scale
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
}

function parseViewBox(svgEl, fallbackW, fallbackH) {
  const vb = svgEl.getAttribute?.('viewBox')
  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] }
    }
  }
  const aw = Number.parseFloat(svgEl.getAttribute?.('width') || '')
  const ah = Number.parseFloat(svgEl.getAttribute?.('height') || '')
  if (Number.isFinite(aw) && aw > 0 && Number.isFinite(ah) && ah > 0) {
    return { x: 0, y: 0, w: aw, h: ah }
  }
  return { x: 0, y: 0, w: Math.max(1, fallbackW), h: Math.max(1, fallbackH) }
}

function inlineSvgNode(src, dst, tokens, win) {
  const replaceVars = str => str.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fb) => {
    return tokens[name] || (fb ? fb.trim() : '#213130')
  })
  if (dst.attributes) {
    for (const attr of Array.from(dst.attributes)) {
      if (attr.value && attr.value.includes('var(')) {
        dst.setAttribute(attr.name, replaceVars(attr.value))
      }
    }
  }
  // 将页面计算样式（含暗色/亮色 Mermaid 文字颜色、描边粗细等）显式写入克隆 SVG，防止脱离 DOM 后退回黑字。
  if (typeof win?.getComputedStyle === 'function' && src?.isConnected) {
    try {
      const cs = win.getComputedStyle(src)
      const styleParts = []
      const existingStyle = dst.getAttribute?.('style')
      if (existingStyle) styleParts.push(replaceVars(existingStyle).replace(/;+\s*$/, ''))
      const tag = String(src.localName || src.tagName || '').toLowerCase()
      for (const prop of SVG_STYLE_PROPS) {
        if (prop === 'font-family' || prop === 'font-size' || prop === 'font-weight' || prop === 'font-style' ||
            prop === 'text-anchor' || prop === 'dominant-baseline' || prop === 'letter-spacing' || prop === 'text-decoration') {
          if (tag !== 'text' && tag !== 'tspan') continue
        }
        const val = cs.getPropertyValue(prop)
        if (!val || val === 'auto' || val === 'normal') continue
        if (prop === 'stroke' && val === 'none') continue
        if (prop === 'fill' && val === 'rgb(0, 0, 0)' && tag !== 'text' && tag !== 'tspan' && !src.hasAttribute?.('fill')) continue
        styleParts.push(`${prop}:${val}`)
      }
      if (styleParts.length) dst.setAttribute('style', styleParts.join(';'))
    } catch { /* 忽略非样式化节点 */ }
  }
  const sc = src?.children || []
  const dc = dst?.children || []
  for (let i = 0; i < sc.length && i < dc.length; i++) {
    inlineSvgNode(sc[i], dc[i], tokens, win)
  }
}

/**
 * 按目标 CSS 尺寸 × dpr 高清矢量栅格化任意 SVG（形状、Mermaid、LaTeX、笔迹文件）。
 * 使用同源 data:image/svg+xml URI，避免跨源污染并确保 2×–3× 边缘锐利不发虚。
 */
async function rasterizeSvgElement(svgEl, targetW, targetH, dpr, tokens, win) {
  try {
    const clone = svgEl.cloneNode(true)
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', SVG_NS)
    inlineSvgNode(svgEl, clone, tokens, win)
    const vb = parseViewBox(svgEl, targetW, targetH)
    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`)
    }
    const pxW = Math.max(1, Math.ceil(targetW * dpr))
    const pxH = Math.max(1, Math.ceil(targetH * dpr))
    clone.setAttribute('width', String(pxW))
    clone.setAttribute('height', String(pxH))
    const Serializer = win?.XMLSerializer
    const xml = Serializer ? new Serializer().serializeToString(clone) : clone.outerHTML
    if (!xml) return null
    const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
    return await decodeImageUrl(dataUrl, win)
  } catch {
    return null
  }
}

function makeCheckboxSvg(doc, checked, accent, lineColor, isNativeInput = false) {
  const el = doc.createElementNS(SVG_NS, 'svg')
  el.setAttribute('xmlns', SVG_NS)
  el.setAttribute('width', '15')
  el.setAttribute('height', '15')
  el.setAttribute('viewBox', '0 0 16 16')
  const boxStyle = [
    'display:inline-block',
    'vertical-align:-2px',
    'flex:none',
    'margin-right:7px',
    ...(isNativeInput ? ['margin-left:-20px'] : []),
  ].join(';')
  el.setAttribute('style', boxStyle)
  const rect = doc.createElementNS(SVG_NS, 'rect')
  rect.setAttribute('x', '1.25')
  rect.setAttribute('y', '1.25')
  rect.setAttribute('width', '13.5')
  rect.setAttribute('height', '13.5')
  rect.setAttribute('rx', '3.5')
  rect.setAttribute('fill', checked ? accent : 'none')
  rect.setAttribute('stroke', checked ? accent : lineColor)
  rect.setAttribute('stroke-width', '1.5')
  el.appendChild(rect)
  if (checked) {
    const tick = doc.createElementNS(SVG_NS, 'path')
    tick.setAttribute('d', 'M4.2 8.2 L6.9 10.8 L11.9 5.2')
    tick.setAttribute('fill', 'none')
    tick.setAttribute('stroke', '#ffffff')
    tick.setAttribute('stroke-width', '2')
    tick.setAttribute('stroke-linecap', 'round')
    tick.setAttribute('stroke-linejoin', 'round')
    el.appendChild(tick)
  }
  return el
}

const SKIP_CAPTURE_CLASSES = new Set([
  'rc-card-fold', 'rc-mm-toggle', 'rc-sub-enter', 'rc-base-open',
  'rc-embed-caption', 'rc-embed-status', 'copy-code-button',
])

function shouldSkipDomEl(el) {
  if (!el || el.hidden) return true
  if (el.classList) {
    for (const cls of SKIP_CAPTURE_CLASSES) {
      if (el.classList.contains(cls)) return true
    }
  }
  return false
}

const NOTE_CONTAINERS = '.rc-annotation, .rc-note, .rc-native-note, .markdown-embed-content, .markdown-preview-view, .markdown-preview-sizer'

async function cloneStyledSubtree(src, doc, tokens, win, fullNote = false) {
  if (src.nodeType === 3) return doc.createTextNode(src.nodeValue || '')
  if (src.nodeType !== 1 || shouldSkipDomEl(src)) return null

  const tag = String(src.localName || src.tagName || '').toLowerCase()
  const cs = typeof win?.getComputedStyle === 'function' ? win.getComputedStyle(src) : null
  if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return null

  // Markdown 任务清单复选框（兼容原生 input[type=checkbox] 与 Rune .rc-md-box）：转为矢量 SVG，避免伪元素在独立 SVG 中缺失打勾符号。
  const isNativeCheckbox = tag === 'input' && String(src.type || '').toLowerCase() === 'checkbox'
  const isRuneCheckbox = Boolean(src.classList?.contains?.('rc-md-box') || src.getAttribute?.('role') === 'checkbox')
  if (isNativeCheckbox || isRuneCheckbox) {
    const accent = tokens['--rc-accent'] || '#22675e'
    const line = tokens['--rc-dim'] || '#7d8a87'
    const statusAttr = src.getAttribute?.('data-status') ?? src.getAttribute?.('data-task') ?? ''
    const checked = isNativeCheckbox
      ? Boolean(src.checked || src.hasAttribute?.('checked') || (statusAttr && statusAttr !== ' ') || src.parentElement?.classList?.contains?.('is-checked'))
      : Boolean(src.getAttribute?.('aria-checked') === 'true' || (statusAttr && statusAttr !== ' '))
    return makeCheckboxSvg(doc, checked, accent, line, isNativeCheckbox)
  }

  // SVG 元素保留命名空间并完整内联 SVG 计算样式
  if (src.namespaceURI === SVG_NS || tag === 'svg') {
    const svgClone = src.cloneNode(true)
    if (tag === 'svg' && !svgClone.getAttribute('xmlns')) svgClone.setAttribute('xmlns', SVG_NS)
    inlineSvgNode(src, svgClone, tokens, win)
    return svgClone
  }

  // 内嵌 <canvas> 转为 data:image/png 图片
  if (tag === 'canvas' && typeof src.toDataURL === 'function') {
    try {
      const dataUrl = src.toDataURL('image/png')
      const img = doc.createElementNS ? doc.createElementNS(XHTML_NS, 'img') : doc.createElement('img')
      img.setAttribute('src', dataUrl)
      img.setAttribute('style', `display:block;width:${src.clientWidth || src.width}px;height:${src.clientHeight || src.height}px;`)
      return img
    } catch {
      return null
    }
  }

  const dst = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag)

  if (tag === 'img') {
    const rawSrc = src.currentSrc || src.getAttribute?.('src') || ''
    const dataUrl = await fetchAsDataUrl(rawSrc, win)
    if (!dataUrl) return null
    dst.setAttribute('src', dataUrl)
  } else if (tag === 'a') {
    const href = src.getAttribute?.('href')
    if (href) dst.setAttribute('href', href)
  }

  if (cs) {
    const parts = []
    for (const prop of HTML_STYLE_PROPS) {
      const val = cs.getPropertyValue(prop)
      if (!val) continue
      // 跳过含外部 url(...) 的背景图，杜绝 foreignObject 外链污染
      if (prop === 'background-image' && /url\(/i.test(val) && !/url\(\s*['"]?data:/i.test(val)) continue
      if (prop === 'box-shadow' && val === 'none') continue
      if (prop === 'transform' && val === 'none') continue
      parts.push(`${prop}:${val}`)
    }
    // 清除列表项在任务清单中的多余圆点
    if (tag === 'li' && src.classList?.contains?.('task-list-item')) {
      parts.push('list-style:none')
    }
    if (fullNote && src.matches?.(NOTE_CONTAINERS)) {
      parts.push('position:relative', 'inset:auto', 'height:auto', 'min-height:0', 'max-height:none', 'overflow:visible')
    }
    if (parts.length) dst.setAttribute('style', parts.join(';'))
  }

  for (const child of Array.from(src.childNodes || [])) {
    const cloned = await cloneStyledSubtree(child, doc, tokens, win, fullNote)
    if (cloned) dst.appendChild(cloned)
  }
  return dst
}

/**
 * 将已渲染的真实卡片 DOM（含 Obsidian Markdown 复选框、加粗、标题、代码块、折叠标题栏、Bases 等）
 * 按目标像素 dpr 倍高清栅格化，保留 100% 所见即所得排版且不 Taint。
 */
async function rasterizeHtmlCard(domEl, width, height, dpr, tokens, win, isSafeDrawable, fullNote = false) {
  if (!domEl || typeof win?.XMLSerializer !== 'function' || typeof win?.getComputedStyle !== 'function') {
    return null
  }
  const bodyEl = domEl.querySelector?.('.rc-node-body') || domEl
  if (!bodyEl || !bodyEl.isConnected) return null
  try {
    const doc = domEl.ownerDocument
    const clonedBody = await cloneStyledSubtree(bodyEl, doc, tokens, win, fullNote)
    if (!clonedBody) return null
    // 将克隆根节点规范为相对容器全撑满，去除父级画布坐标偏移
    const wrapper = typeof doc.createElementNS === 'function'
      ? doc.createElementNS(XHTML_NS, 'div')
      : doc.createElement('div')
    wrapper.setAttribute('xmlns', XHTML_NS)
    wrapper.setAttribute(
      'style',
      `position:relative;width:${width}px;height:${height}px;overflow:hidden;box-sizing:border-box;` +
      `font-family:Inter,"Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;color:${tokens['--rc-ink']};`
    )
    const bodyStyle = clonedBody.getAttribute('style') || ''
    clonedBody.setAttribute('style', `${bodyStyle};position:relative;inset:0;width:${width}px;height:${height}px;overflow:hidden;`)
    wrapper.appendChild(clonedBody)

    const xhtml = new win.XMLSerializer().serializeToString(wrapper)
    const pxW = Math.max(1, Math.ceil(width * dpr))
    const pxH = Math.max(1, Math.ceil(height * dpr))
    const svgStr = `<svg xmlns="${SVG_NS}" width="${pxW}" height="${pxH}" viewBox="0 0 ${width} ${height}">` +
      `<foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`
    const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr)
    const img = await decodeImageUrl(dataUrl, win)
    if (!img || !isSafeDrawable(img)) return null
    return img
  } catch {
    return null
  }
}

function wrapLines(ctx, text, maxWidth) {
  const lines = []
  for (const para of String(text || '').split(/\r?\n/)) {
    if (!para) {
      lines.push('')
      continue
    }
    let current = ''
    for (const ch of Array.from(para)) {
      if (current && ctx.measureText(current + ch).width > maxWidth) {
        lines.push(current)
        current = ch
      } else {
        current += ch
      }
    }
    if (current) lines.push(current)
  }
  return lines
}

function drawCardShell(ctx, node, r, tokens, palette, { withStripe = true } = {}) {
  const accent = node.color ? colorOf(node.color, tokens['--rc-accent'], palette) : ''
  ctx.save()
  ctx.shadowColor = 'rgba(20, 38, 34, 0.14)'
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 3
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.fillStyle = tokens['--rc-card']
  ctx.fill()
  ctx.restore()

  if (accent) {
    ctx.save()
    roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
    ctx.clip()
    ctx.globalAlpha = 0.1
    ctx.fillStyle = accent
    ctx.fillRect(r.x, r.y, r.width, r.height)
    if (withStripe && !markdown(node) && node.type === 'text') {
      ctx.globalAlpha = 1
      ctx.fillStyle = accent
      roundRectPath(ctx, r.x, r.y + (node.runeFolded ? 10 : 21), 3.5, node.runeFolded ? 24 : 28, 2)
      ctx.fill()
    }
    ctx.restore()
  }
  return accent
}

function drawCardBorder(ctx, r, accent, tokens) {
  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.strokeStyle = accent || tokens['--rc-line']
  ctx.lineWidth = 1.15
  ctx.stroke()
  ctx.restore()
}

function drawTextCardFallback(ctx, node, r, bodyText, tokens, palette) {
  const accent = drawCardShell(ctx, node, r, tokens, palette)
  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.clip()
  let topOffset = 16
  if (markdown(node) && node.file) {
    ctx.fillStyle = tokens['--rc-accent']
    ctx.font = '600 12.5px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
    ctx.fillText(node.file + (node.subpath || ''), r.x + 16, r.y + 24)
    topOffset = 40
  }
  ctx.fillStyle = tokens['--rc-ink']
  ctx.font = '14px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
  const maxW = Math.max(40, r.width - 32)
  const lines = wrapLines(ctx, bodyText, maxW)
  const lineH = 22
  for (let i = 0; i < lines.length; i++) {
    const y = r.y + topOffset + 14 + i * lineH
    if (y > r.y + r.height - 10) break
    ctx.fillText(lines[i], r.x + 16, y)
  }
  ctx.restore()
  drawCardBorder(ctx, r, accent, tokens)
}

function drawGroupCard(ctx, node, r, s, tokens, palette) {
  const accent = colorOf(node.color, '#478881', palette)
  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 19)
  ctx.globalAlpha = 0.1
  ctx.fillStyle = accent
  ctx.fill()
  ctx.globalAlpha = 0.65
  ctx.strokeStyle = accent
  ctx.lineWidth = 1.4
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.fillStyle = tokens['--rc-ink']
  ctx.font = '600 14px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
  const label = node.label || '分组'
  ctx.fillText(label, r.x + 18, r.y + 26)
  if (s.collapsed?.has?.(node.id)) {
    const count = s.collapsedCounts?.get?.(node.id) ?? s.collapsed.get(node.id)?.size ?? 0
    if (count > 0) {
      const badge = `${count} 项`
      const textW = ctx.measureText(label).width
      ctx.font = '600 11px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
      const bw = ctx.measureText(badge).width + 12
      const bx = r.x + 26 + textW, by = r.y + 13
      roundRectPath(ctx, bx, by, bw, 18, 9)
      ctx.fillStyle = tokens['--rc-accent']
      ctx.globalAlpha = 0.15
      ctx.fill()
      ctx.globalAlpha = 1
      ctx.fillText(badge, bx + 6, by + 13)
    }
  }
  ctx.restore()
}

function drawLinkCard(ctx, node, r, tokens, palette) {
  const accent = drawCardShell(ctx, node, r, tokens, palette, { withStripe: false })
  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.clip()
  let hostName = '网页链接'
  try { hostName = new URL(node.url).host || hostName } catch { /* 保留默认标题 */ }
  ctx.fillStyle = tokens['--rc-ink']
  ctx.font = '600 15px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
  ctx.fillText(hostName, r.x + 18, r.y + r.height / 2 - 4)
  ctx.fillStyle = tokens['--rc-dim']
  ctx.font = '12px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
  ctx.fillText(node.url || '', r.x + 18, r.y + r.height / 2 + 16)
  ctx.restore()
  drawCardBorder(ctx, r, accent, tokens)
}

function drawEdgeToCtx(ctx, edge, b, tokens, palette) {
  const geo = buildEdgeGeometry(b, edge)
  const tint = resolveCssColor(colorOf(edge.color, tokens['--rc-dim'], palette), tokens['--rc-dim'], tokens)
  const raw = edge.excalidraw
  const baseWidth = raw && Number.isFinite(raw.strokeWidth)
    ? clamp(raw.strokeWidth, 0.5, 24)
    : 1.9 * edgeWidthMultiplier(geo.thickness)
  ctx.save()
  ctx.strokeStyle = tint
  ctx.fillStyle = tint
  ctx.lineWidth = baseWidth
  ctx.lineCap = geo.dash === 'dashed' ? 'butt' : 'round'
  ctx.lineJoin = 'round'
  const dashStr = edgeDashArray(geo.dash, 1)
  if (dashStr) ctx.setLineDash(dashStr.split(' ').map(Number))
  if (typeof Path2D === 'function') {
    ctx.stroke(new Path2D(geo.d))
  }
  ctx.setLineDash([])
  for (const [pt, dir, on] of [
    [b.p, geo.startDir, edge.fromEnd === 'arrow'],
    [b.q, geo.endDir, edge.toEnd !== 'none'],
  ]) {
    if (!on) continue
    const nums = arrowPointsFromDir(pt, dir[0], dir[1], 10).split(' ').map(Number)
    if (nums.length === 6) {
      ctx.beginPath()
      ctx.moveTo(nums[0], nums[1])
      ctx.lineTo(nums[2], nums[3])
      ctx.lineTo(nums[4], nums[5])
      ctx.closePath()
      ctx.fill()
    }
  }
  if (edge.label) {
    const label = String(edge.label)
    ctx.font = '600 12px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
    const textW = ctx.measureText(label).width
    const w = Math.max(28, textW + 16)
    const x = geo.mid.x - w / 2, y = geo.mid.y - 11
    roundRectPath(ctx, x, y, w, 22, 8)
    ctx.fillStyle = tokens['--rc-paper']
    ctx.fill()
    ctx.strokeStyle = tint
    ctx.globalAlpha = 0.5
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.fillStyle = tint
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, geo.mid.x, geo.mid.y)
  }
  ctx.restore()
}

function readThemeTokens(root, win) {
  const cs = typeof win?.getComputedStyle === 'function' ? win.getComputedStyle(root) : null
  const cssVar = (name, fallback) => cs?.getPropertyValue(name)?.trim() || fallback
  return {
    '--rc-paper': cssVar('--rc-paper', '#f6f7f4'),
    '--rc-card': cssVar('--rc-card', '#ffffff'),
    '--rc-ink': cssVar('--rc-ink', '#213130'),
    '--rc-dim': cssVar('--rc-dim', '#6c7976'),
    '--rc-line': cssVar('--rc-line', '#dadfdb'),
    '--rc-accent': cssVar('--rc-accent', '#22675e'),
    '--rc-dot': cssVar('--rc-dot', '#bdc9c4'),
  }
}

function collectDirectNodeElements(root) {
  const map = new Map()
  const nodesLayer = root.querySelector?.('.rc-stage > .rc-world > .rc-nodes') || root
  const list = nodesLayer === root
    ? Array.from(root.querySelectorAll?.('.rc-node[data-key]') || [])
    : Array.from(nodesLayer.children || []).filter(el => el.classList?.contains?.('rc-node') && el.dataset?.key)
  for (const el of list) {
    if (el.dataset?.key && !map.has(el.dataset.key)) map.set(el.dataset.key, el)
  }
  return map
}

async function renderNestedCanvasCard(ctx, node, r, view, tokens, palette, dpr, doc, win, isSafeDrawable, depth) {
  const accent = drawCardShell(ctx, node, r, tokens, palette, { withStripe: false })
  const headerH = Math.min(38, Math.max(24, Math.round(r.height * 0.25)))
  const previewX = r.x
  const previewY = r.y + headerH
  const previewW = Math.max(1, r.width)
  const previewH = Math.max(1, r.height - headerH)

  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.clip()

  // 顶栏标题
  const label = (node.file || '嵌套画布').split('/').pop()
  ctx.fillStyle = tokens['--rc-card']
  ctx.fillRect(r.x, r.y, r.width, headerH)
  ctx.fillStyle = accent || tokens['--rc-accent']
  ctx.font = '600 13px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
  ctx.fillText(label, r.x + 14, r.y + Math.round(headerH * 0.66))
  ctx.strokeStyle = tokens['--rc-line']
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(r.x, previewY)
  ctx.lineTo(r.x + r.width, previewY)
  ctx.stroke()

  // 递归渲染嵌套子画布的真实内容（卡片、本地图片、图形、连线、笔迹）
  const childCap = depth < 3 ? view?.nestedCapture?.(node.id) : null
  if (childCap?.s && childCap?.root) {
    const childS = childCap.s
    const visibleBoxes = [
      ...childS.nodes.filter(n => !childS.hidden.has(n.id)).map(n => childS.display(n)),
      ...childS.strokes.filter(st => !st.hidden && !childS.hiddenInk?.has?.(st.id)).map(st => childCap.view?.ink?.bounds?.(st)).filter(Boolean),
    ]
    const childBox = bounds(visibleBoxes)
    const childTokens = readThemeTokens(childCap.root, win)
    ctx.save()
    ctx.beginPath()
    ctx.rect(previewX, previewY, previewW, previewH)
    ctx.clip()
    ctx.fillStyle = childTokens['--rc-paper']
    ctx.fillRect(previewX, previewY, previewW, previewH)
    if (childBox && childBox.width > 0 && childBox.height > 0) {
      const pad = 16
      const availW = Math.max(8, previewW - pad * 2)
      const availH = Math.max(8, previewH - pad * 2)
      const scale = Math.min(availW / childBox.width, availH / childBox.height, 1)
      const ox = previewX + (previewW - childBox.width * scale) / 2 - childBox.x * scale
      const oy = previewY + (previewH - childBox.height * scale) / 2 - childBox.y * scale
      ctx.translate(ox, oy)
      ctx.scale(scale, scale)
      const paddedRect = {
        x: childBox.x - 24,
        y: childBox.y - 24,
        width: childBox.width + 48,
        height: childBox.height + 48,
      }
      await renderBoardRegion({
        ctx,
        s: childS,
        root: childCap.root,
        view: childCap.view,
        core: childCap.core,
        rect: paddedRect,
        dpr: Math.max(1.5, dpr * scale),
        tokens: childTokens,
        doc,
        win,
        isSafeDrawable,
        depth: depth + 1,
        drawPaper: false,
      })
    } else if (previewH > 36) {
      ctx.fillStyle = childTokens['--rc-dim']
      ctx.font = '12px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('空白子画布', previewX + previewW / 2, previewY + previewH / 2)
    }
    ctx.restore()
  } else {
    ctx.fillStyle = tokens['--rc-paper']
    ctx.fillRect(previewX, previewY, previewW, previewH)
    if (previewH > 36) {
      ctx.fillStyle = tokens['--rc-dim']
      ctx.font = '12px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('嵌套子画布 · ' + label, previewX + previewW / 2, previewY + previewH / 2)
    }
  }

  ctx.restore()
  drawCardBorder(ctx, r, accent, tokens)
}

async function renderBoardRegion({
  ctx, s, root, view, core, rect, dpr, tokens, doc, win, isSafeDrawable, depth = 0, drawPaper = true, card,
}) {
  const width = Math.max(1, Math.round(rect.width))
  const height = Math.max(1, Math.round(rect.height))

  // 1) 底纸与背景参考纹理
  if (drawPaper) {
    ctx.fillStyle = tokens['--rc-paper']
    ctx.fillRect(rect.x, rect.y, width, height)
    if (s.preferences?.gridVisible !== false) {
      const step = Math.max(16, Math.round(gridStep(s.preferences, 1)))
      const gridStyle = s.preferences?.gridStyle || 'dots'
      const inkColor = tokens['--rc-dot'] || tokens['--rc-dim']
      const startX = Math.floor(rect.x / step) * step
      const startY = Math.floor(rect.y / step) * step
      const endX = rect.x + width
      const endY = rect.y + height
      ctx.save()
      ctx.fillStyle = inkColor
      ctx.strokeStyle = inkColor
      ctx.lineWidth = 1
      if (gridStyle === 'lines') {
        ctx.globalAlpha = 0.2
        ctx.beginPath()
        for (let gx = startX; gx <= endX; gx += step) {
          ctx.moveTo(gx + 0.5, rect.y)
          ctx.lineTo(gx + 0.5, endY)
        }
        for (let gy = startY; gy <= endY; gy += step) {
          ctx.moveTo(rect.x, gy + 0.5)
          ctx.lineTo(endX, gy + 0.5)
        }
        ctx.stroke()
      } else if (gridStyle === 'blueprint') {
        const majorStep = step * 5
        ctx.globalAlpha = 0.13
        ctx.beginPath()
        for (let gx = startX; gx <= endX; gx += step) {
          if (gx % majorStep === 0) continue
          ctx.moveTo(gx + 0.5, rect.y)
          ctx.lineTo(gx + 0.5, endY)
        }
        for (let gy = startY; gy <= endY; gy += step) {
          if (gy % majorStep === 0) continue
          ctx.moveTo(rect.x, gy + 0.5)
          ctx.lineTo(endX, gy + 0.5)
        }
        ctx.stroke()
        ctx.globalAlpha = 0.28
        ctx.beginPath()
        for (let gx = startX; gx <= endX; gx += step) {
          if (gx % majorStep !== 0) continue
          ctx.moveTo(gx + 0.5, rect.y)
          ctx.lineTo(gx + 0.5, endY)
        }
        for (let gy = startY; gy <= endY; gy += step) {
          if (gy % majorStep !== 0) continue
          ctx.moveTo(rect.x, gy + 0.5)
          ctx.lineTo(endX, gy + 0.5)
        }
        ctx.stroke()
      } else if (gridStyle === 'cross') {
        ctx.globalAlpha = 0.34
        ctx.beginPath()
        for (let gx = startX; gx <= endX; gx += step) {
          for (let gy = startY; gy <= endY; gy += step) {
            ctx.moveTo(gx - 3, gy + 0.5)
            ctx.lineTo(gx + 3, gy + 0.5)
            ctx.moveTo(gx + 0.5, gy - 3)
            ctx.lineTo(gx + 0.5, gy + 3)
          }
        }
        ctx.stroke()
      } else if (gridStyle === 'ruled') {
        ctx.globalAlpha = 0.2
        ctx.beginPath()
        for (let gy = startY; gy <= endY; gy += step) {
          ctx.moveTo(rect.x, gy + 0.5)
          ctx.lineTo(endX, gy + 0.5)
        }
        ctx.stroke()
      } else {
        ctx.globalAlpha = 0.38
        for (let gx = startX; gx <= endX; gx += step) {
          for (let gy = startY; gy <= endY; gy += step) {
            ctx.beginPath()
            ctx.arc(gx, gy, 0.72, 0, Math.PI * 2)
            ctx.fill()
          }
        }
      }
      ctx.restore()
    }
  }

  // 2) 节点图层
  const nodeElements = collectDirectNodeElements(root)
  for (const node of card ? [card.node] : s.nodes) {
    if (s.hidden.has(node.id)) continue
    const r = card?.rect ?? s.display(node)
    if (!intersects(r, rect)) continue

    if (node.type === 'group') {
      drawGroupCard(ctx, node, r, s, tokens, s.palette)
      continue
    }

    const domEl = nodeElements.get(node.id)
    const spec = specOf(node)

    if (!spec && !isCanvas(node) && !isBase(node) && !isDrawing(node) && isShape(node)) {
      let svgEl = domEl?.querySelector?.('svg.rc-shape-svg') || null
      if (!svgEl) {
        const scratch = doc.createElement('div')
        renderShape(scratch, node, core, s.palette)
        svgEl = scratch.querySelector?.('svg.rc-shape-svg') || null
      }
      if (svgEl) {
        const img = await rasterizeSvgElement(svgEl, r.width, r.height, dpr, tokens, win)
        if (img && isSafeDrawable(img)) {
          ctx.drawImage(img, r.x, r.y, r.width, r.height)
        }
      }
      continue
    }

    if (node.type === 'link') {
      drawLinkCard(ctx, node, r, tokens, s.palette)
      continue
    }

    if (isCanvas(node)) {
      await renderNestedCanvasCard(ctx, node, r, view, tokens, s.palette, dpr, doc, win, isSafeDrawable, depth)
      continue
    }

    // 嵌入式卡片（Mermaid / LaTeX / PDF）与独立笔迹文件
    if (spec || isDrawing(node)) {
      const innerCanvas = spec?.type === 'pdf' ? domEl?.querySelector?.('.rc-embed-surface canvas') : null
      if (innerCanvas && innerCanvas.width > 0 && innerCanvas.height > 0 && isSafeDrawable(innerCanvas)) {
        const accent = drawCardShell(ctx, node, r, tokens, s.palette, { withStripe: false })
        ctx.save()
        roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
        ctx.clip()
        drawFittedImage(ctx, innerCanvas, r.x, r.y, r.width, r.height, 'contain')
        ctx.restore()
        drawCardBorder(ctx, r, accent, tokens)
        continue
      }
      const embedSvg = domEl?.querySelector?.('.rc-embed-surface svg, svg.rc-draw-file')
      if (embedSvg) {
        const innerW = isDrawing(node) ? r.width : Math.max(1, r.width - 20)
        const innerH = isDrawing(node) ? r.height : Math.max(1, r.height - 20)
        const vb = parseViewBox(embedSvg, innerW, innerH)
        const scale = Math.min(innerW / vb.w, innerH / vb.h)
        const drawW = Math.max(1, vb.w * scale)
        const drawH = Math.max(1, vb.h * scale)
        const svgImg = await rasterizeSvgElement(embedSvg, drawW, drawH, dpr, tokens, win)
        if (svgImg && isSafeDrawable(svgImg)) {
          if (!isDrawing(node)) {
            const accent = drawCardShell(ctx, node, r, tokens, s.palette, { withStripe: false })
            ctx.save()
            roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
            ctx.clip()
            ctx.drawImage(svgImg, r.x + (r.width - drawW) / 2, r.y + (r.height - drawH) / 2, drawW, drawH)
            ctx.restore()
            drawCardBorder(ctx, r, accent, tokens)
          } else {
            ctx.drawImage(svgImg, r.x, r.y, r.width, r.height)
          }
          continue
        }
      }
      if (spec) {
        const fallbackTitle = spec.type === 'mermaid' ? 'Mermaid 图表' : spec.type === 'latex' ? 'LaTeX 公式' : (node.file || 'PDF')
        drawTextCardFallback(ctx, node, r, fallbackTitle + (spec.source ? '\n' + spec.source : ''), tokens, s.palette)
        continue
      }
    }

    // 图片 / 视频文件卡片：净化为同源高清图像再绘制，彻底杜绝跨源 Taint
    if (node.type === 'file' && !markdown(node) && !isBase(node)) {
      const imgEl = domEl?.querySelector?.('.rc-node-body img')
      const cleanImg = await resolveCleanImage(imgEl, isSafeDrawable, win)
      if (cleanImg) {
        ctx.save()
        roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
        ctx.clip()
        if (node.excalidraw?.type === 'image') {
          ctx.globalAlpha = clamp((node.excalidraw.opacity ?? 100) / 100, 0, 1)
        }
        drawFittedImage(ctx, cleanImg, r.x, r.y, r.width, r.height, 'cover')
        ctx.restore()
        continue
      }
      const videoEl = domEl?.querySelector?.('.rc-node-body video')
      if (videoEl && videoEl.readyState >= 2 && isSafeDrawable(videoEl)) {
        ctx.save()
        roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
        ctx.clip()
        ctx.drawImage(videoEl, r.x, r.y, r.width, r.height)
        ctx.restore()
        continue
      }
    }

    // 文本 / Markdown 笔记 / Bases 卡片：优先通过真实 DOM 2× 高清还原排版与复选框，失败时回退纯文本绘制
    const hasNote = domEl?.querySelector?.('.markdown-preview-view, .rc-note')
    const htmlImg = card?.fullNote && (node.runeFolded || !hasNote) ? null :
      await rasterizeHtmlCard(domEl, r.width, r.height, dpr, tokens, win, isSafeDrawable, card?.fullNote)
    if (htmlImg) {
      const accent = drawCardShell(ctx, node, r, tokens, s.palette, { withStripe: false })
      ctx.save()
      roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
      ctx.clip()
      ctx.drawImage(htmlImg, r.x, r.y, r.width, r.height)
      ctx.restore()
      drawCardBorder(ctx, r, accent, tokens)
      continue
    }

    const bodyText = card?.text ?? (markdown(node)
      ? (node.subpath ? s.originals.get(node.file + node.subpath) : s.drafts.get(node.file) ?? s.originals.get(node.file)) ?? node.file ?? ''
      : node.text ?? node.file ?? '')
    drawTextCardFallback(ctx, node, r, bodyText, tokens, s.palette)
  }

  if (card) return
  // 3) 连线图层
  const byId = new Map(s.nodes.map(n => [n.id, n]))
  const resolveNode = id => {
    if (s.hidden.has(id)) {
      const proxy = s.hidden.get(id)
      return proxy ? byId.get(proxy) : null
    }
    return byId.get(id)
  }
  for (const edge of s.edges) {
    const a = resolveNode(edge.fromNode), bNode = resolveNode(edge.toNode)
    if (!a || !bNode || a.id === bNode.id) continue
    const b = curve(s.display(a), s.display(bNode), a.id === edge.fromNode ? edge.fromSide : null, bNode.id === edge.toNode ? edge.toSide : null)
    if (!b) continue
    const edgeBox = {
      x: Math.min(b.p.x, b.q.x, b.c.x, b.d.x) - 32,
      y: Math.min(b.p.y, b.q.y, b.c.y, b.d.y) - 32,
      width: Math.max(b.p.x, b.q.x, b.c.x, b.d.x) - Math.min(b.p.x, b.q.x, b.c.x, b.d.x) + 64,
      height: Math.max(b.p.y, b.q.y, b.c.y, b.d.y) - Math.min(b.p.y, b.q.y, b.c.y, b.d.y) + 64,
    }
    if (!intersects(edgeBox, rect)) continue
    drawEdgeToCtx(ctx, edge, b, tokens, s.palette)
  }

  // 4) 手绘笔迹图层
  for (const stroke of s.strokes) {
    if (stroke.hidden || s.hiddenInk?.has?.(stroke.id)) continue
    const sb = view?.ink?.bounds?.(stroke)
    if (sb && !intersects(sb, rect)) continue
    const pts = core?.outline?.(stroke)
    if (!pts || pts.length < 2) continue
    ctx.save()
    ctx.fillStyle = colorOf(stroke.color, '#213130', s.palette)
    ctx.globalAlpha = clamp(Number.isFinite(stroke.opacity) ? stroke.opacity : 1, 0, 1)
    ctx.beginPath()
    ctx.moveTo(pts[0][0], pts[0][1])
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }
}

export async function captureRegionPng({ s, root, view, core, rect, maxEdge = 6144, card }) {
  const doc = root.ownerDocument
  const win = hostGlobal(doc)
  const canvas = doc.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持离屏 Canvas 渲染')

  if (card) {
    const { node, fullNote, text } = card
    rect = s.display(node)
    if (fullNote) {
      const header = markdown(node) ? 40 : 0
      const dom = collectDirectNodeElements(root).get(node.id)
      const note = dom?.querySelector?.('.markdown-preview-view, .rc-note')
      ctx.font = '14px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
      const fallbackHeight = 46 + header + wrapLines(ctx, text, Math.max(40, rect.width - 32)).length * 22
      const contentHeight = note?.scrollHeight ? note.scrollHeight + header + 4 : 0
      rect = { ...rect, height: Math.max(rect.height, contentHeight, fallbackHeight) }
    }
    card = { ...card, rect }
  }
  const width = Math.max(1, Math.round(rect.width))
  const height = Math.max(1, Math.round(rect.height))
  const dpr = Math.min(3, Math.max(2, Number(win.devicePixelRatio) || 2), maxEdge / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * dpr))
  canvas.height = Math.max(1, Math.round(height * dpr))

  const tokens = readThemeTokens(root, win)
  const isSafeDrawable = createTaintProbe(doc)

  ctx.save()
  ctx.scale(dpr, dpr)
  ctx.translate(-rect.x, -rect.y)

  await renderBoardRegion({
    ctx,
    s,
    root,
    view,
    core,
    rect,
    dpr,
    tokens,
    doc,
    win,
    isSafeDrawable,
    depth: 0,
    drawPaper: !card,
    card,
  })

  ctx.restore()

  const blob = await new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png')
    } else {
      reject(new Error('当前环境不支持导出 PNG Blob'))
    }
  })

  return { blob, width: canvas.width, height: canvas.height }
}

export async function copyRegionPngToClipboard(blob, win) {
  const target = win || hostGlobal()
  const ClipboardItemCtor = target?.ClipboardItem
  if (!target?.navigator?.clipboard?.write || !ClipboardItemCtor) {
    return false
  }
  try {
    await target.navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

export async function saveRegionPng(blob, { host, doc, win, suggestedName }) {
  const name = suggestedName || `canvas-region-${Date.now()}.png`
  if (typeof host?.saveScreenshot === 'function') {
    const savedPath = await host.saveScreenshot(blob, name)
    return { kind: 'vault', path: savedPath || name }
  }
  const target = win || hostGlobal(doc)
  const url = target.URL.createObjectURL(blob)
  try {
    const link = doc.createElement('a')
    link.href = url
    link.download = name
    link.hidden = true
    doc.body?.appendChild(link)
    link.click()
    link.remove()
  } finally {
    delayCall(doc, () => target.URL.revokeObjectURL(url), 1000)
  }
  return { kind: 'download', path: name }
}
