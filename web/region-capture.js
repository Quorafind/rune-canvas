/**
 * 离屏高清选区截图导出器（2× Retina PNG）：
 * 将世界坐标矩形 `rect` 内的底纸、点阵、分组、卡片、图形、连线与手绘笔迹合成导出为 PNG Blob，
 * 自动避开所有悬浮 UI 工具栏，支持复制到剪贴板或保存到库内附件/本地下载。
 */
import { clamp, colorOf, curve, gridStep } from './ui/geometry.js'
import { arrowPointsFromDir, buildEdgeGeometry, edgeDashArray, edgeWidthMultiplier } from './ui/edge-path.js'
import { isShape, renderShape } from './shapes.js'
import { markdown } from './ui/view.js'
import { delayCall, hostGlobal } from './timers.js'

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

function inlineSvgVars(svgEl, tokens) {
  const clone = svgEl.cloneNode(true)
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  const replaceStr = str => str.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fb) => {
    return tokens[name] || (fb ? fb.trim() : '#213130')
  })
  const visit = el => {
    if (el.attributes) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.value && attr.value.includes('var(')) {
          el.setAttribute(attr.name, replaceStr(attr.value))
        }
      }
    }
    for (const child of Array.from(el.childNodes || [])) {
      if (child.nodeType === 1) visit(child)
    }
  }
  visit(clone)
  return clone
}

function rasterizeSvgElement(svgEl, width, height, tokens, win) {
  return new Promise(resolve => {
    try {
      const prepared = inlineSvgVars(svgEl, tokens)
      if (!prepared.getAttribute('width')) prepared.setAttribute('width', String(Math.max(1, width)))
      if (!prepared.getAttribute('height')) prepared.setAttribute('height', String(Math.max(1, height)))
      const Serializer = win?.XMLSerializer
      const xml = Serializer ? new Serializer().serializeToString(prepared) : prepared.outerHTML
      const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' })
      const url = win.URL.createObjectURL(blob)
      const img = new win.Image()
      img.onload = () => {
        win.URL.revokeObjectURL(url)
        resolve(img)
      }
      img.onerror = () => {
        win.URL.revokeObjectURL(url)
        resolve(null)
      }
      img.src = url
    } catch {
      resolve(null)
    }
  })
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

function drawTextCard(ctx, node, r, bodyText, tokens, palette) {
  const accent = node.color ? colorOf(node.color, tokens['--rc-accent'], palette) : ''
  ctx.save()
  ctx.shadowColor = 'rgba(20, 38, 34, 0.12)'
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
    ctx.globalAlpha = 1
    ctx.fillStyle = accent
    roundRectPath(ctx, r.x, r.y + 20, 4, 28, 2)
    ctx.fill()
    ctx.restore()
  }

  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.strokeStyle = accent || tokens['--rc-line']
  ctx.lineWidth = 1.2
  ctx.stroke()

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
}

function drawGroupCard(ctx, node, r, tokens, palette) {
  const accent = colorOf(node.color, '#478881', palette)
  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 19)
  ctx.globalAlpha = 0.1
  ctx.fillStyle = accent
  ctx.fill()
  ctx.globalAlpha = 0.65
  ctx.strokeStyle = accent
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.fillStyle = tokens['--rc-ink']
  ctx.font = '600 14px Inter, "Microsoft YaHei UI", system-ui, sans-serif'
  ctx.fillText(node.label || '分组', r.x + 16, r.y + 26)
  ctx.restore()
}

function drawLinkCard(ctx, node, r, tokens, palette) {
  const accent = node.color ? colorOf(node.color, tokens['--rc-accent'], palette) : tokens['--rc-line']
  ctx.save()
  roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
  ctx.fillStyle = tokens['--rc-card']
  ctx.fill()
  ctx.strokeStyle = accent
  ctx.lineWidth = 1.2
  ctx.stroke()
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

export async function captureRegionPng({ s, root, view, core, rect, maxEdge = 4096 }) {
  const doc = root.ownerDocument
  const win = hostGlobal(doc)
  const width = Math.max(1, Math.round(rect.width))
  const height = Math.max(1, Math.round(rect.height))
  const dpr = clamp(
    Math.max(2, Number(win.devicePixelRatio) || 2),
    1,
    Math.min(3, maxEdge / Math.max(width, height, 1))
  )
  const canvas = doc.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * dpr))
  canvas.height = Math.max(1, Math.round(height * dpr))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持离屏 Canvas 渲染')

  const cs = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(root) : null
  const cssVar = (name, fallback) => cs?.getPropertyValue(name)?.trim() || fallback
  const tokens = {
    '--rc-paper': cssVar('--rc-paper', '#f6f7f4'),
    '--rc-card': cssVar('--rc-card', '#ffffff'),
    '--rc-ink': cssVar('--rc-ink', '#213130'),
    '--rc-dim': cssVar('--rc-dim', '#6c7976'),
    '--rc-line': cssVar('--rc-line', '#dadfdb'),
    '--rc-accent': cssVar('--rc-accent', '#22675e'),
    '--rc-dot': cssVar('--rc-dot', '#bdc9c4'),
  }

  ctx.save()
  ctx.scale(dpr, dpr)
  ctx.translate(-rect.x, -rect.y)

  // 1) 底纸与点阵网格
  ctx.fillStyle = tokens['--rc-paper']
  ctx.fillRect(rect.x, rect.y, width, height)
  if (s.preferences?.gridVisible !== false) {
    const step = Math.max(16, Math.round(gridStep(s.preferences, 1)))
    ctx.fillStyle = tokens['--rc-dot']
    const startX = Math.floor(rect.x / step) * step
    const startY = Math.floor(rect.y / step) * step
    for (let gx = startX; gx <= rect.x + width; gx += step) {
      for (let gy = startY; gy <= rect.y + height; gy += step) {
        ctx.beginPath()
        ctx.arc(gx, gy, 1, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }

  // 2) 节点图层
  const nodeElements = new Map()
  for (const el of Array.from(root.querySelectorAll?.('.rc-node[data-key]') || [])) {
    if (el.dataset?.key) nodeElements.set(el.dataset.key, el)
  }

  for (const node of s.nodes) {
    if (s.hidden.has(node.id)) continue
    const r = s.display(node)
    if (!intersects(r, rect)) continue

    if (node.type === 'group') {
      drawGroupCard(ctx, node, r, tokens, s.palette)
      continue
    }

    const domEl = nodeElements.get(node.id)
    if (isShape(node)) {
      let svgEl = domEl?.querySelector?.('svg.rc-shape-svg') || null
      if (!svgEl) {
        const scratch = doc.createElement('div')
        renderShape(scratch, node, core, s.palette)
        svgEl = scratch.querySelector?.('svg.rc-shape-svg') || null
      }
      if (svgEl) {
        const img = await rasterizeSvgElement(svgEl, r.width, r.height, tokens, win)
        if (img) {
          ctx.drawImage(img, r.x, r.y, r.width, r.height)
        }
      }
      continue
    }

    if (node.type === 'link') {
      drawLinkCard(ctx, node, r, tokens, s.palette)
      continue
    }

    // 优先截取 DOM 内已渲染的图片 / Canvas / 内嵌 SVG（覆盖图片、PDF、公式、Mermaid）
    const imgEl = domEl?.querySelector?.('img')
    if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      ctx.save()
      roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
      ctx.clip()
      ctx.drawImage(imgEl, r.x, r.y, r.width, r.height)
      ctx.restore()
      continue
    }
    const innerCanvas = domEl?.querySelector?.('canvas')
    if (innerCanvas && innerCanvas.width > 0 && innerCanvas.height > 0) {
      ctx.save()
      roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
      ctx.fillStyle = tokens['--rc-card']
      ctx.fill()
      ctx.clip()
      ctx.drawImage(innerCanvas, r.x, r.y, r.width, r.height)
      ctx.restore()
      continue
    }
    const embedSvg = domEl?.querySelector?.('.rc-embed svg, .rc-draw-node svg')
    if (embedSvg) {
      ctx.save()
      roundRectPath(ctx, r.x, r.y, r.width, r.height, 14)
      ctx.fillStyle = tokens['--rc-card']
      ctx.fill()
      ctx.strokeStyle = tokens['--rc-line']
      ctx.lineWidth = 1.2
      ctx.stroke()
      ctx.clip()
      const svgImg = await rasterizeSvgElement(embedSvg, r.width, r.height, tokens, win)
      if (svgImg) ctx.drawImage(svgImg, r.x + 8, r.y + 8, Math.max(1, r.width - 16), Math.max(1, r.height - 16))
      ctx.restore()
      continue
    }

    const bodyText = markdown(node)
      ? (s.drafts.get(node.file) ?? s.originals.get(node.file) ?? node.file ?? '')
      : (node.text ?? node.file ?? '')
    drawTextCard(ctx, node, r, bodyText, tokens, s.palette)
  }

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
    if (stroke.hidden || s.hiddenInk?.has(stroke.id)) continue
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
  await target.navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })])
  return true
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
