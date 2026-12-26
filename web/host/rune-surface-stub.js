import { createRuneFrame } from '../ui/rune-frame.js'

const NODE = 8
const EDGE = 10
const GROUP = 1
const SELECTED = 2
const HOVER = 4
const OUTLINE = 8
const STRIPE = 16
const EDIT = 32
const START_ARROW = 1
const END_ARROW = 2
const EDGE_SELECTED = 4
const DEFAULT_ACCENT = '#22675e'
const DEFAULT_HOVER = '#59867f'
const DEFAULT_LINE_RGB = 0xdadfdb

const hexCache = new Map()
function hexOf(rgb) {
  const n = rgb >>> 0
  let s = hexCache.get(n)
  if (!s) {
    if (hexCache.size >= 512) hexCache.clear()
    s = '#' + n.toString(16).padStart(6, '0')
    hexCache.set(n, s)
  }
  return s
}

function outlineHex(tintRgb, baseLineRgb) {
  const t = tintRgb >>> 0
  const b = baseLineRgb >>> 0
  const r = (((t >> 16) & 255) * 52 + ((b >> 16) & 255) * 48 + 50) / 100 | 0
  const g = (((t >> 8) & 255) * 52 + ((b >> 8) & 255) * 48 + 50) / 100 | 0
  const bl = ((t & 255) * 52 + (b & 255) * 48 + 50) / 100 | 0
  return hexOf((r << 16) | (g << 8) | bl)
}

function parseHexRgb(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})/i.exec(raw.trim())
  if (!m) return fallback
  const d = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]
  const n = Number.parseInt(d, 16)
  return Number.isFinite(n) ? n : fallback
}

function drawArrow(ctx, tipX, tipY, ctrlX, ctrlY, oppX, oppY, size) {
  const cx = ctrlX === tipX && ctrlY === tipY ? oppX : ctrlX
  const cy = ctrlX === tipX && ctrlY === tipY ? oppY : ctrlY
  const dx = cx - tipX
  const dy = cy - tipY
  const len = Math.hypot(dx, dy)
  if (!Number.isFinite(len) || len <= 1e-4) return
  const sx = (size * dx) / len
  const sy = (size * dy) / len
  const bx = tipX + sx
  const by = tipY + sy
  ctx.beginPath()
  ctx.moveTo(tipX, tipY)
  ctx.lineTo(bx - sy * 0.49, by + sx * 0.49)
  ctx.lineTo(bx + sy * 0.49, by - sx * 0.49)
  ctx.closePath()
  ctx.fill()
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  if (r > 0.5 && typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r)
  } else {
    ctx.rect(x, y, w, h)
  }
}

/**
 * 插件端（Obsidian / Morz）轻量硬件加速 Canvas 2D 表面渲染器：
 * - 零 WASM 体积膨胀（< 4 KB，远低于 Obsidian Sync / Morz 5 MiB 插件上限）；
 * - 激活后与独立 Web 版 RuneGpu 共享完全一致的远景 0-DOM LOD、连线远景 SVG LOD 与空间索引加速，
 *   让 20,000 张卡片在 Obsidian / Morz 内同样实现全景 0 DOM、0 CodeMirror 实例与流畅帧率；
 * - 在无 Canvas 2D 上下文的测试/无头环境中自动退回 compat 桩。
 */
export function runeSurface(stage, s, view, redraw) {
  const doc = stage.ownerDocument
  const win = doc?.defaultView
  const canCanvas = Boolean(win?.HTMLCanvasElement)
  let layer = null
  let ctx = null
  let ready = false
  let disposed = false
  let failed = false
  let viewport = null
  let previous = null
  let themeCacheKey = ''
  let accentCss = DEFAULT_ACCENT
  let lineRgb = DEFAULT_LINE_RGB

  const needed = () => s.edges.length > 0 || (!s.mediaOnly && s.nodes.length > (s.imageBatchSize || 0))

  function resolveStageColors() {
    const key = `${s.themeId || 'default'}:${s.dark ? 1 : 0}`
    if (key === themeCacheKey) return
    themeCacheKey = key
    try {
      const style = win?.getComputedStyle?.(stage)
      const acc = style?.getPropertyValue?.('--rc-accent')?.trim()
      const line = style?.getPropertyValue?.('--rc-line')?.trim()
      accentCss = acc || DEFAULT_ACCENT
      lineRgb = parseHexRgb(line, s.dark ? 0x3b4846 : DEFAULT_LINE_RGB)
    } catch {
      accentCss = DEFAULT_ACCENT
      lineRgb = s.dark ? 0x3b4846 : DEFAULT_LINE_RGB
    }
  }

  function release() {
    const wasReady = ready
    ready = false
    previous = viewport = null
    stage.classList.remove('rc-rune-active')
    layer?.remove()
    layer = null
    ctx = null
    if (wasReady && !disposed) redraw?.(true)
  }

  function ensureLayer() {
    if (layer && ctx) return true
    if (!canCanvas || failed) return false
    const canvas = doc.createElement('canvas')
    const c2d = typeof canvas.getContext === 'function'
      ? canvas.getContext('2d', { alpha: true })
      : null
    if (!c2d || typeof c2d.clearRect !== 'function' || typeof c2d.fillRect !== 'function') {
      failed = true
      return false
    }
    canvas.className = 'rc-rune-surface'
    canvas.setAttribute('aria-hidden', 'true')
    canvas.inert = true
    stage.insertBefore(canvas, stage.firstChild)
    layer = canvas
    ctx = c2d
    ready = true
    stage.dataset.renderer = 'canvas2d-gpu'
    stage.classList.add('rc-rune-active')
    return true
  }

  function paintEdges(edges, z) {
    const count = edges.length / EDGE
    if (!count) return
    const unit = Math.min(2, Math.max(0.55, Math.sqrt(z)))
    const fastFar = count > 1500 && z < 0.12
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    if (fastFar) {
      // 超远景万级连线：按颜色分批合并短线段，大幅减少 Skia 路径提交次数
      const batches = new Map()
      const longIndices = []
      for (let off = 0; off < edges.length; off += EDGE) {
        const flags = edges[off + 9] | 0
        const selected = (flags & EDGE_SELECTED) !== 0
        const x0 = edges[off]
        const y0 = edges[off + 1]
        const x1 = edges[off + 6]
        const y1 = edges[off + 7]
        if (!selected) {
          const span = Math.hypot(x1 - x0, y1 - y0)
          if (span < 2) continue
          if (span < 36) {
            const colorKey = edges[off + 8] >>> 0
            let list = batches.get(colorKey)
            if (!list) {
              list = []
              batches.set(colorKey, list)
            }
            list.push(x0, y0, x1, y1)
            continue
          }
        }
        longIndices.push(off)
      }
      ctx.lineWidth = Math.max(0.75, unit * 1.35)
      for (const [colorKey, coords] of batches) {
        ctx.strokeStyle = hexOf(colorKey)
        ctx.beginPath()
        for (let i = 0; i < coords.length; i += 4) {
          ctx.moveTo(coords[i], coords[i + 1])
          ctx.lineTo(coords[i + 2], coords[i + 3])
        }
        ctx.stroke()
      }
      for (let k = 0; k < longIndices.length; k++) {
        const off = longIndices[k]
        const x0 = edges[off], y0 = edges[off + 1]
        const cx0 = edges[off + 2], cy0 = edges[off + 3]
        const cx1 = edges[off + 4], cy1 = edges[off + 5]
        const x1 = edges[off + 6], y1 = edges[off + 7]
        const flags = edges[off + 9] | 0
        const selected = (flags & EDGE_SELECTED) !== 0
        const color = selected ? accentCss : hexOf(edges[off + 8])
        ctx.strokeStyle = color
        ctx.fillStyle = color
        ctx.lineWidth = unit * (selected ? 2.8 : 1.85)
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.bezierCurveTo(cx0, cy0, cx1, cy1, x1, y1)
        ctx.stroke()
        if (selected) {
          if (flags & START_ARROW) drawArrow(ctx, x0, y0, cx0, cy0, x1, y1, unit * 10)
          if (flags & END_ARROW) drawArrow(ctx, x1, y1, cx1, cy1, x0, y0, unit * 10)
        }
      }
      return
    }

    const arrowSize = unit * 10
    for (let off = 0; off < edges.length; off += EDGE) {
      const x0 = edges[off], y0 = edges[off + 1]
      const cx0 = edges[off + 2], cy0 = edges[off + 3]
      const cx1 = edges[off + 4], cy1 = edges[off + 5]
      const x1 = edges[off + 6], y1 = edges[off + 7]
      const flags = edges[off + 9] | 0
      const selected = (flags & EDGE_SELECTED) !== 0
      const color = selected ? accentCss : hexOf(edges[off + 8])
      ctx.strokeStyle = color
      ctx.fillStyle = color
      ctx.lineWidth = unit * (selected ? 2.8 : 1.85)
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.bezierCurveTo(cx0, cy0, cx1, cy1, x1, y1)
      ctx.stroke()
      if (flags & START_ARROW) drawArrow(ctx, x0, y0, cx0, cy0, x1, y1, arrowSize)
      if (flags & END_ARROW) drawArrow(ctx, x1, y1, cx1, cy1, x0, y0, arrowSize)
    }
  }

  function paintNodesFar(nodes, z) {
    let lastFill = ''
    let lastStroke = ''
    const baseBw = Math.min(1.1, Math.max(0.6, z))
    for (let off = 0; off < nodes.length; off += NODE) {
      const x = nodes[off], y = nodes[off + 1]
      const w = nodes[off + 2], h = nodes[off + 3]
      const tint = nodes[off + 4], fill = nodes[off + 5]
      const flags = nodes[off + 6] | 0
      const alpha = nodes[off + 7]
      const group = (flags & GROUP) !== 0
      const selected = (flags & SELECTED) !== 0
      const hovered = (flags & HOVER) !== 0
      const transparent = (flags & OUTLINE) !== 0
      if (w <= 0 || h <= 0 || (transparent && !selected)) continue

      const border = selected ? accentCss : hovered ? DEFAULT_HOVER : outlineHex(tint, lineRgb)
      if (transparent) {
        ctx.globalAlpha = 1
        if (lastStroke !== border) { ctx.strokeStyle = border; lastStroke = border }
        ctx.lineWidth = 1.6
        ctx.strokeRect(x, y, w, h)
        continue
      }

      const fillCss = hexOf(fill)
      const clampedAlpha = Math.max(0, Math.min(1, alpha))
      if (w < 6 || h < 5) {
        const flatColor = selected ? accentCss : group ? border : fillCss
        const flatAlpha = selected ? 1 : group ? 0.22 : clampedAlpha
        ctx.globalAlpha = flatAlpha
        if (lastFill !== flatColor) { ctx.fillStyle = flatColor; lastFill = flatColor }
        ctx.fillRect(x, y, Math.max(1.2, w), Math.max(1, h))
        continue
      }

      ctx.globalAlpha = clampedAlpha
      if (lastFill !== fillCss) { ctx.fillStyle = fillCss; lastFill = fillCss }
      ctx.fillRect(x, y, w, h)

      ctx.globalAlpha = group && !selected && !hovered ? 0.45 : 1
      if (lastStroke !== border) { ctx.strokeStyle = border; lastStroke = border }
      ctx.lineWidth = selected ? 1.6 : baseBw
      ctx.strokeRect(x, y, w, h)

      if ((flags & STRIPE) !== 0 && h > 12 && w > 8) {
        const stripeColor = hexOf(tint)
        ctx.globalAlpha = 1
        if (lastFill !== stripeColor) { ctx.fillStyle = stripeColor; lastFill = stripeColor }
        const sw = Math.min(w * 0.25, Math.max(1.2, Math.min(3, 3.5 * z)))
        const sh = Math.min(Math.max(1, h - 3), 28 * z)
        ctx.fillRect(x + baseBw, y + Math.max(1.5, 4 * z), sw, sh)
      }
    }
    ctx.globalAlpha = 1
  }

  function paintNodesNear(nodes, z) {
    const nodeCount = nodes.length / NODE
    const allowShadow = !s.gesture?.moved && nodeCount <= 96
    const shadowRgb = s.dark ? 'rgba(0,0,0,0.34)' : 'rgba(33,49,48,0.09)'
    for (let off = 0; off < nodes.length; off += NODE) {
      const x = nodes[off], y = nodes[off + 1]
      const w = nodes[off + 2], h = nodes[off + 3]
      const tint = nodes[off + 4], fill = nodes[off + 5]
      const flags = nodes[off + 6] | 0
      const alpha = nodes[off + 7]
      const group = (flags & GROUP) !== 0
      const selected = (flags & SELECTED) !== 0
      const hovered = (flags & HOVER) !== 0
      const transparent = (flags & OUTLINE) !== 0
      const editing = (flags & EDIT) !== 0
      if (w <= 0 || h <= 0 || (transparent && !selected)) continue

      const baseRadius = group ? 19 : transparent ? 3 : 14
      const radius = Math.min(baseRadius * z, Math.min(w, h) * 0.5)
      const border = selected ? accentCss : hovered ? DEFAULT_HOVER : outlineHex(tint, lineRgb)

      traceRoundedRect(ctx, x, y, w, h, radius)
      if (!transparent) {
        if (allowShadow && !group) {
          ctx.shadowOffsetX = 0
          ctx.shadowOffsetY = (editing ? 5 : hovered ? 6 : 3) * z
          ctx.shadowBlur = (editing ? 20 : hovered ? 20 : 12) * z
          ctx.shadowColor = editing ? 'rgba(34,103,94,0.16)' : shadowRgb
        }
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
        ctx.fillStyle = hexOf(fill)
        ctx.fill()
        if (allowShadow && !group) {
          ctx.shadowOffsetY = 0
          ctx.shadowBlur = 0
          ctx.shadowColor = 'transparent'
        }
      }

      ctx.globalAlpha = group && !selected && !hovered ? 0.45 : 1
      ctx.strokeStyle = border
      ctx.lineWidth = selected ? 1.8 : Math.max(0.85, Math.min(1.6, z))
      ctx.stroke()

      if ((flags & STRIPE) !== 0 && !transparent && h > 21 * z) {
        const sw = Math.min(w, 3.5 * z)
        const sh = Math.min(28 * z, h - 21 * z)
        if (sw > 0.4 && sh > 0.4) {
          ctx.globalAlpha = 1
          ctx.fillStyle = hexOf(tint)
          traceRoundedRect(ctx, x, y + 21 * z, sw, sh, Math.min(2 * z, sw * 0.5))
          ctx.fill()
        }
      }
    }
    ctx.globalAlpha = 1
  }

  function draw(force) {
    if (disposed || !s.w || !s.h) return
    if (!canCanvas || failed) {
      const backend = s.imagesBatched ? 'webgl2-media' : 'compat'
      if (stage.dataset.renderer !== backend) stage.dataset.renderer = backend
      return
    }
    if (!needed()) {
      if (layer) release()
      const backend = s.imagesBatched ? 'webgl2-media' : 'empty'
      if (stage.dataset.renderer !== backend) stage.dataset.renderer = backend
      return
    }
    const wasReady = ready
    if (!ensureLayer()) {
      const backend = s.imagesBatched ? 'webgl2-media' : 'compat'
      if (stage.dataset.renderer !== backend) stage.dataset.renderer = backend
      return
    }
    if (!wasReady) {
      // 首次激活表面时通知视图按 runeActive 切换远景 LOD 挂载策略
      redraw?.(true)
    }

    const { x, y, z } = s.camera
    if (!force && previous && previous.x === x && previous.y === y && previous.z === z &&
      previous.hovered === s.hovered && previous.themeId === s.themeId &&
      previous.dark === s.dark && previous.w === s.w && previous.h === s.h) return
    previous = { x, y, z, hovered: s.hovered, themeId: s.themeId, dark: s.dark, w: s.w, h: s.h }

    resolveStageColors()
    const dpr = Math.min(win.devicePixelRatio || 1, 2)
    const pw = Math.max(1, Math.round(s.w * dpr))
    const ph = Math.max(1, Math.round(s.h * dpr))
    if (!viewport || viewport.w !== pw || viewport.h !== ph) {
      layer.width = pw
      layer.height = ph
      viewport = { w: pw, h: ph }
    }

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, s.w, s.h)
    const { nodes, edges } = createRuneFrame(s, view)
    paintEdges(edges, z)
    if ((nodes.length / NODE) > 256 && z < 0.25) {
      paintNodesFar(nodes, z)
    } else {
      paintNodesNear(nodes, z)
    }
    ctx.restore()
  }

  function hover(e) {
    const id = e.target?.closest?.('.rc-node')?.dataset?.key
    if (id !== s.hovered && !s.gesture) {
      s.hovered = id
      redraw?.(false)
    }
  }
  stage.addEventListener?.('pointerover', hover)

  return {
    draw,
    active: () => ready,
    destroy() {
      disposed = true
      stage.removeEventListener?.('pointerover', hover)
      release()
    },
  }
}
