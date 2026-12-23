// 连线路径形状、线型与粗细工具：统一兼容 Canvas Style Menu (`lineType`/`lineStyle`/`lineThickness`) 与旧版 `runeStyle`。
import { clamp, dist, normals } from './geometry.js'
import { edgeAttrValue } from '../edge-style-menu.js'

export const EDGE_SHAPES = Object.freeze(['curve', 'straight', 'elbow', 'wavy'])
export const EDGE_DASHES = Object.freeze(['solid', 'dashed', 'dashed-round', 'dotted', 'dotted-line'])
export const EDGE_THICKNESSES = Object.freeze(['normal', 'thick', 'thicker'])

export const EDGE_SHAPE_LABELS = Object.freeze({
  curve: '曲线',
  straight: '直线',
  elbow: '折线',
  wavy: '波浪线',
})

export const EDGE_DASH_LABELS = Object.freeze({
  solid: '实线',
  dashed: '虚线',
  'dashed-round': '圆头虚线',
  dotted: '点线',
  'dotted-line': '点划线',
})

export const EDGE_THICKNESS_LABELS = Object.freeze({
  normal: '标准',
  thick: '加粗',
  thicker: '特粗',
})

const SHAPE_FROM_CLASS = {
  curve: 'curve',
  straight: 'straight',
  'cs-line-straight': 'straight',
  elbow: 'elbow',
  'cs-line-elbow': 'elbow',
  wavy: 'wavy',
  'cs-line-wavy': 'wavy',
}

const DASH_FROM_CLASS = {
  solid: 'solid',
  dashed: 'dashed',
  'cs-line-dashed': 'dashed',
  'dashed-round': 'dashed-round',
  'cs-line-dashed-round': 'dashed-round',
  dotted: 'dotted',
  'cs-line-dotted': 'dotted',
  'dotted-line': 'dotted-line',
  'cs-line-dotted-line': 'dotted-line',
}

const THICKNESS_FROM_CLASS = {
  normal: 'normal',
  thick: 'thick',
  'cs-line-thick': 'thick',
  thicker: 'thicker',
  'cs-line-thicker': 'thicker',
}

export function edgeStyleOf(edge) {
  const raw = edge?.excalidraw
  const lineType = edgeAttrValue(edge, 'lineType')
  const lineStyle = edgeAttrValue(edge, 'lineStyle')
  const lineThickness = edgeAttrValue(edge, 'lineThickness')

  let shape = SHAPE_FROM_CLASS[lineType] || 'curve'
  if (!lineType && raw?.elbowed) shape = 'elbow'

  let dash = DASH_FROM_CLASS[lineStyle] || 'solid'
  if (!lineStyle && typeof raw?.strokeStyle === 'string' && DASH_FROM_CLASS[raw.strokeStyle]) {
    dash = DASH_FROM_CLASS[raw.strokeStyle]
  }

  let thickness = THICKNESS_FROM_CLASS[lineThickness] || 'normal'
  if (!lineThickness && Number.isFinite(raw?.strokeWidth)) {
    if (raw.strokeWidth >= 4) thickness = 'thicker'
    else if (raw.strokeWidth >= 2.8) thickness = 'thick'
  }

  return { shape, dash, thickness }
}

export function edgeDashArray(dash, scale = 1) {
  if (dash === 'dashed') return `${10 * scale} ${6 * scale}`
  if (dash === 'dashed-round') return `${15 * scale} ${9 * scale}`
  if (dash === 'dotted') return `${1.4 * scale} ${5 * scale}`
  if (dash === 'dotted-line') return `${18 * scale} ${5 * scale} ${3 * scale} ${5 * scale}`
  return null
}

export function edgeWidthMultiplier(thickness) {
  if (thickness === 'thicker') return 3.1
  if (thickness === 'thick') return 2.1
  return 1
}

export function normalizeEdgeStyle(style) {
  const shape = EDGE_SHAPES.includes(style?.shape) ? style.shape : 'curve'
  const dash = EDGE_DASHES.includes(style?.dash) ? style.dash : 'solid'
  if (shape === 'curve' && dash === 'solid') return undefined
  const out = {}
  if (shape !== 'curve') out.shape = shape
  if (dash !== 'solid') out.dash = dash
  return out
}

export function hasCustomEdgeStyle(edge) {
  const { shape, dash, thickness } = edgeStyleOf(edge)
  if (shape !== 'curve' || dash !== 'solid' || thickness !== 'normal') return true
  const raw = edge?.excalidraw
  if (!raw) return false
  return Boolean(
    raw.elbowed ||
    (Array.isArray(raw.points) && raw.points.length > 2) ||
    (raw.strokeStyle && raw.strokeStyle !== 'solid') ||
    (raw.startArrowhead && !['arrow', 'none'].includes(raw.startArrowhead)) ||
    (raw.endArrowhead && !['arrow', 'none'].includes(raw.endArrowhead))
  )
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function simplifyOrthogonal(pts) {
  const clean = []
  for (const pt of pts) {
    const prev = clean[clean.length - 1]
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.5) clean.push(pt)
  }
  if (clean.length <= 2) return clean
  const out = [clean[0]]
  for (let i = 1; i < clean.length - 1; i++) {
    const a = out[out.length - 1], b = clean[i], c = clean[i + 1]
    const sameX = Math.abs(a[0] - b[0]) < 0.5 && Math.abs(b[0] - c[0]) < 0.5
    const sameY = Math.abs(a[1] - b[1]) < 0.5 && Math.abs(b[1] - c[1]) < 0.5
    if (!sameX && !sameY) out.push(b)
  }
  out.push(clean[clean.length - 1])
  return out
}

function elbowPoints(b) {
  const { p, q, start, end } = b
  const [dx, dy] = normals[start]
  const [ex, ey] = normals[end]
  const stub = clamp(dist(p, q) * 0.25, 16, 28)
  const p1 = [p.x + dx * stub, p.y + dy * stub]
  const q1 = [q.x + ex * stub, q.y + ey * stub]
  const horizA = start === 'left' || start === 'right'
  const horizB = end === 'left' || end === 'right'
  let pts
  if (horizA && horizB) {
    const forward = (dx > 0 && p1[0] <= q1[0]) || (dx < 0 && p1[0] >= q1[0])
    if (forward && dx === -ex) {
      const mx = (p.x + q.x) / 2
      pts = [[p.x, p.y], [mx, p.y], [mx, q.y], [q.x, q.y]]
    } else {
      let my = (p.y + q.y) / 2
      if (Math.abs(p.y - q.y) < 24) my = Math.min(p.y, q.y) - 36
      pts = [[p.x, p.y], p1, [p1[0], my], [q1[0], my], q1, [q.x, q.y]]
    }
  } else if (!horizA && !horizB) {
    const forward = (dy > 0 && p1[1] <= q1[1]) || (dy < 0 && p1[1] >= q1[1])
    if (forward && dy === -ey) {
      const my = (p.y + q.y) / 2
      pts = [[p.x, p.y], [p.x, my], [q.x, my], [q.x, q.y]]
    } else {
      let mx = (p.x + q.x) / 2
      if (Math.abs(p.x - q.x) < 24) mx = Math.min(p.x, q.x) - 36
      pts = [[p.x, p.y], p1, [mx, p1[1]], [mx, q1[1]], q1, [q.x, q.y]]
    }
  } else if (horizA) {
    const okX = dx > 0 ? q.x >= p1[0] : q.x <= p1[0]
    const okY = ey > 0 ? p.y >= q1[1] : p.y <= q1[1]
    if (okX && okY) {
      pts = [[p.x, p.y], [q.x, p.y], [q.x, q.y]]
    } else {
      pts = [[p.x, p.y], p1, [p1[0], q1[1]], q1, [q.x, q.y]]
    }
  } else {
    const okY = dy > 0 ? q.y >= p1[1] : q.y <= p1[1]
    const okX = ex > 0 ? p.x >= q1[0] : p.x <= q1[0]
    if (okX && okY) {
      pts = [[p.x, p.y], [p.x, q.y], [q.x, q.y]]
    } else {
      pts = [[p.x, p.y], p1, [q1[0], p1[1]], q1, [q.x, q.y]]
    }
  }
  return simplifyOrthogonal(pts)
}

function roundedPolylineSvg(pts, radius = 8) {
  if (pts.length < 2) return ''
  let d = `M${round2(pts[0][0])} ${round2(pts[0][1])}`
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1]
    const vx1 = a[0] - b[0], vy1 = a[1] - b[1]
    const vx2 = c[0] - b[0], vy2 = c[1] - b[1]
    const len1 = Math.hypot(vx1, vy1), len2 = Math.hypot(vx2, vy2)
    const r = Math.min(radius, len1 * 0.45, len2 * 0.45)
    if (r < 0.5) {
      d += ` L${round2(b[0])} ${round2(b[1])}`
      continue
    }
    const sx = b[0] + (vx1 / len1) * r, sy = b[1] + (vy1 / len1) * r
    const ex = b[0] + (vx2 / len2) * r, ey = b[1] + (vy2 / len2) * r
    d += ` L${round2(sx)} ${round2(sy)} Q${round2(b[0])} ${round2(b[1])} ${round2(ex)} ${round2(ey)}`
  }
  const last = pts[pts.length - 1]
  d += ` L${round2(last[0])} ${round2(last[1])}`
  return d
}

export function polylineMidpoint(pts) {
  if (!pts.length) return { x: 0, y: 0 }
  if (pts.length === 1) return { x: pts[0][0], y: pts[0][1] }
  let total = 0
  const lens = []
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    lens.push(len)
    total += len
  }
  const half = total * 0.5
  let acc = 0
  for (let i = 0; i < lens.length; i++) {
    const len = lens[i]
    if (acc + len >= half && len > 1e-6) {
      const t = (half - acc) / len
      return {
        x: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
        y: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
      }
    }
    acc += len
  }
  const last = pts[pts.length - 1]
  return { x: last[0], y: last[1] }
}

function cubicPoint(b, t) {
  const u = 1 - t
  const u2 = u * u, t2 = t * t
  const a = u2 * u, k1 = 3 * u2 * t, k2 = 3 * u * t2, k3 = t2 * t
  return [
    a * b.p.x + k1 * b.c.x + k2 * b.d.x + k3 * b.q.x,
    a * b.p.y + k1 * b.c.y + k2 * b.d.y + k3 * b.q.y,
  ]
}

function wavyPolyline(b) {
  const coarseN = 64
  const samples = new Array(coarseN + 1)
  const arc = new Float64Array(coarseN + 1)
  for (let i = 0; i <= coarseN; i++) {
    samples[i] = cubicPoint(b, i / coarseN)
    if (i > 0) {
      arc[i] = arc[i - 1] + Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1])
    }
  }
  const total = arc[coarseN]
  if (total < 10) return [[b.p.x, b.p.y], [b.q.x, b.q.y]]
  const steps = clamp(Math.ceil(total / 2.5), 24, 240)
  const wavelength = 20
  const amp = 5
  const lead = Math.min(16, total * 0.22)
  const out = new Array(steps + 1)
  let j = 0
  for (let i = 0; i <= steps; i++) {
    const s = (total * i) / steps
    while (j < coarseN - 1 && arc[j + 1] < s) j++
    const seg = arc[j + 1] - arc[j]
    const frac = seg > 1e-6 ? clamp((s - arc[j]) / seg, 0, 1) : 0
    const x = samples[j][0] + (samples[j + 1][0] - samples[j][0]) * frac
    const y = samples[j][1] + (samples[j + 1][1] - samples[j][1]) * frac
    let tx = samples[j + 1][0] - samples[j][0]
    let ty = samples[j + 1][1] - samples[j][1]
    const tlen = Math.hypot(tx, ty)
    if (tlen > 1e-6) { tx /= tlen; ty /= tlen } else { tx = 1; ty = 0 }
    const edgeDist = Math.min(s, total - s)
    const env = edgeDist < lead ? Math.sin((Math.PI * 0.5 * edgeDist) / lead) : 1
    const offset = amp * env * Math.sin((Math.PI * 2 * s) / wavelength)
    out[i] = [x - ty * offset, y + tx * offset]
  }
  out[0] = [b.p.x, b.p.y]
  out[steps] = [b.q.x, b.q.y]
  return out
}

/** 根据任意单位方向向量生成指向 tip 的三角形箭头（direction 从 tip 指向箭头尾部）。 */
export function arrowPointsFromDir(tip, dx, dy, size) {
  const len = Math.hypot(dx, dy)
  const nx = len > 1e-6 ? dx / len : 1
  const ny = len > 1e-6 ? dy / len : 0
  const ax = tip.x + nx * size
  const ay = tip.y + ny * size
  const w = 0.49 * size
  return [tip.x, tip.y, ax - ny * w, ay + nx * w, ax + ny * w, ay - nx * w].join(' ')
}

/**
 * 解析连线的最终 SVG 路径、中点、两端箭头朝向与线型。
 * 箭头朝向 `[dx, dy]` 指向连线内部（从端点回退到箭头底边的单位向量）。
 */
export function buildEdgeGeometry(b, edge) {
  const { shape, dash, thickness } = edgeStyleOf(edge)
  const raw = edge?.excalidraw
  const startNormal = normals[b.start]
  const endNormal = normals[b.end]

  // 1) 若用户显式设置了 lineType / runeStyle.shape（非 curve），优先按显式形状渲染
  if (shape === 'straight') {
    const dx = b.q.x - b.p.x, dy = b.q.y - b.p.y
    const len = Math.hypot(dx, dy)
    const startDir = len > 1e-3 ? [dx / len, dy / len] : startNormal
    const endDir = len > 1e-3 ? [-dx / len, -dy / len] : endNormal
    return {
      d: `M${round2(b.p.x)} ${round2(b.p.y)} L${round2(b.q.x)} ${round2(b.q.y)}`,
      mid: { x: (b.p.x + b.q.x) * 0.5, y: (b.p.y + b.q.y) * 0.5 },
      startDir,
      endDir,
      shape,
      dash,
      thickness,
      custom: true,
    }
  }
  if (shape === 'elbow') {
    const pts = elbowPoints(b)
    const a1 = pts[1] || [b.q.x, b.q.y]
    const b1 = pts[pts.length - 2] || [b.p.x, b.p.y]
    return {
      d: roundedPolylineSvg(pts, 8),
      mid: polylineMidpoint(pts),
      startDir: [a1[0] - b.p.x, a1[1] - b.p.y],
      endDir: [b1[0] - b.q.x, b1[1] - b.q.y],
      shape,
      dash,
      thickness,
      custom: true,
    }
  }
  if (shape === 'wavy') {
    const pts = wavyPolyline(b)
    const d = pts.map(([x, y], i) => (i ? 'L' : 'M') + round2(x) + ' ' + round2(y)).join(' ')
    return {
      d,
      mid: b.mid,
      startDir: startNormal,
      endDir: endNormal,
      shape,
      dash,
      thickness,
      custom: true,
    }
  }

  // 2) 兼容 Excalidraw 原生多点折线
  if (raw && Array.isArray(raw.points) && raw.points.length > 2) {
    const pts = raw.points.filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))
    if (pts.length > 2) {
      const start = pts[0], end = pts.at(-1)
      const dx0 = end[0] - start[0], dy0 = end[1] - start[1]
      const dx1 = b.q.x - b.p.x, dy1 = b.q.y - b.p.y
      const sx = Math.abs(dx0) > 1e-3 ? dx1 / dx0 : 1
      const sy = Math.abs(dy0) > 1e-3 ? dy1 / dy0 : 1
      const worldPts = pts.map(([px, py], i) => {
        if (i === 0) return [b.p.x, b.p.y]
        if (i === pts.length - 1) return [b.q.x, b.q.y]
        return [b.p.x + (px - start[0]) * sx, b.p.y + (py - start[1]) * sy]
      })
      const d = worldPts.map(([x, y], i) => (i ? 'L' : 'M') + round2(x) + ' ' + round2(y)).join(' ')
      const mid = polylineMidpoint(worldPts)
      return {
        d,
        mid,
        startDir: [worldPts[1][0] - b.p.x, worldPts[1][1] - b.p.y],
        endDir: [worldPts[worldPts.length - 2][0] - b.q.x, worldPts[worldPts.length - 2][1] - b.q.y],
        shape,
        dash,
        thickness,
        custom: true,
      }
    }
  }

  return {
    d: b.path,
    mid: b.mid,
    startDir: startNormal,
    endDir: endNormal,
    shape,
    dash,
    thickness,
    custom: dash !== 'solid' || thickness !== 'normal',
  }
}
