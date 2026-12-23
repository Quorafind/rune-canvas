// SVG 和 Rust 共用世界坐标。文档只保存原始采样，轮廓、选中描边和预览不写入文件。
import {adaptDarkColor, clamp, colorOf, isDarkSurface, uid} from './ui/geometry.js'

import { hostGlobal } from './timers.js'
const NS = 'http://www.w3.org/2000/svg'
const nibs = {
  pen: [4, 1],
  pencil: [2, .82],
  highlighter: [18, .34],
}

export function transform(stroke, {
  x = 0, y = 0, scaleX = 1, scaleY = 1, originX = 0, originY = 0,
} = {}) {
  // 与原生端保持一致，缩放粗细采用两个方向倍率的几何平均值。
  const width = clamp(stroke.width * Math.sqrt(Math.abs(scaleX * scaleY)), .01, 1e6)
  const samples = stroke.samples.map(p => ({
    ...p,
    x: originX + (p.x - originX) * scaleX + x,
    y: originY + (p.y - originY) * scaleY + y,
  }))
  return {...stroke, samples, width}
}

function overlaps(box, a, b, r) {
  return Math.min(a.x, b.x) <= box.x + box.width + r && Math.max(a.x, b.x) >= box.x - r &&
    Math.min(a.y, b.y) <= box.y + box.height + r && Math.max(a.y, b.y) >= box.y - r
}

function sameSamples(a, b) {
  return a.length === b.length && a.every((p, i) => {
    const q = b[i]
    return p.x === q.x && p.y === q.y && (p.time ?? 0) === (q.time ?? 0) &&
      (p.pressure ?? null) === (q.pressure ?? null)
  })
}

function svgPath(points) {
  // 仅压缩渲染字符串。放到 64 倍后，单坐标舍入误差仍小于 0.004 像素。
  const parts = []
  for (const [x, y] of points) {
    parts.push(Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4)
  }
  return parts.length >= 6 ? 'M' + parts.join(' ') + 'Z' : ''
}

export function createInk(svg, core) {
  const cache = new WeakMap()
  const drawn = new WeakMap()
  const paths = new Map()
  const host = hostGlobal(svg?.ownerDocument)
  const element = tag => svg.ownerDocument.createElementNS(NS, tag)
  const layer = svg && element('g')
  const preview = svg && element('path')
  const tip = svg && element('circle')
  let draft = null, frame = null

  if (svg) {
    layer.setAttribute('pointer-events', 'none')
    layer.setAttribute('fill-rule', 'nonzero')
    preview.setAttribute('pointer-events', 'none')
    preview.setAttribute('fill-rule', 'nonzero')
    tip.setAttribute('pointer-events', 'none')
    tip.setAttribute('vector-effect', 'non-scaling-stroke')
    tip.setAttribute('stroke-width', '1')
    tip.setAttribute('display', 'none')
    svg.append(layer, preview, tip)
  }

  // 修改颜色和透明度不需要重新计算几何。原地修改采样值后应显式 invalidate。
  function geometry(stroke) {
    let g = cache.get(stroke)
    if (!g || g.samples !== stroke.samples || g.count !== stroke.samples.length ||
        g.width !== stroke.width || g.brush !== stroke.brush) {
      g = {samples:stroke.samples, count:stroke.samples.length, width:stroke.width, brush:stroke.brush}
      cache.set(stroke, g)
    }
    return g
  }

  function bounds(stroke) {
    const g = geometry(stroke)
    return g.box ??= core.bounds(stroke)
  }

  function draw(path, stroke, selected) {
    const g = geometry(stroke)
    if (g.d === undefined) {
      const points = core.outline(stroke)
      g.d = svgPath(points)
      if (!g.box && points.length) {
        let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
        for (const p of points) {
          x = Math.min(x, p[0])
          y = Math.min(y, p[1])
          right = Math.max(right, p[0])
          bottom = Math.max(bottom, p[1])
        }
        g.box = {x, y, width:right - x, height:bottom - y}
      }
    }
    // 平移和改变选区时跳过长路径的 DOM 字符串读回、比较与重复解析。
    if (drawn.get(path) !== g) {
      path.setAttribute('d', g.d)
      drawn.set(path, g)
    }
    const dark = isDarkSurface(svg)
    const fill = adaptDarkColor(colorOf(stroke.color, '#213130'), dark, 'stroke')
    const opacity = String(clamp(stroke.opacity ?? 1, 0, 1))
    if (path.getAttribute('fill') !== fill) path.setAttribute('fill', fill)
    if (path.getAttribute('fill-opacity') !== opacity) path.setAttribute('fill-opacity', opacity)
    if (selected && !path.hasAttribute('stroke')) {
      path.setAttribute('stroke', 'var(--rc-accent, #22675e)')
      path.setAttribute('stroke-width', '1.4')
      path.setAttribute('stroke-linejoin', 'round')
      path.setAttribute('vector-effect', 'non-scaling-stroke')
    } else if (!selected && path.hasAttribute('stroke')) {
      path.removeAttribute('stroke')
    }
  }

  function render(strokes = [], selectedIds = new Set(), hiddenIds = null) {
    if (!svg) return
    if (layer.parentNode !== svg) svg.append(layer, preview, tip)
    const live = new Set()
    let cursor = layer.firstChild
    for (const stroke of strokes) {
      if (!stroke?.samples?.length || stroke.hidden || hiddenIds?.has(stroke.id) || live.has(stroke.id)) continue
      live.add(stroke.id)
      let path = paths.get(stroke.id)
      if (!path) {
        path = element('path')
        path.setAttribute('data-stroke-id', stroke.id)
        paths.set(stroke.id, path)
      }
      draw(path, stroke, selectedIds.has(stroke.id))
      if (path !== cursor) layer.insertBefore(path, cursor)
      cursor = path.nextSibling
    }
    for (const [id, path] of paths) {
      if (!live.has(id)) {
        path.remove()
        paths.delete(id)
      }
    }
  }

  function refreshPreview() {
    frame = null
    if (draft?.samples.length && preview) draw(preview, draft, false)
  }

  function cursor(point, style = {}, zoom = 1) {
    if (!tip) return
    const erase = style.brush === 'eraser'
    if (!point || draft || (!erase && !Object.hasOwn(nibs, style.brush))) {
      tip.setAttribute('display', 'none')
      return
    }
    const dark = isDarkSurface(svg)
    const [width, opacity] = erase ? [24, .4] : nibs[style.brush]
    const radius = Math.max((style.width ?? width) / 2, (erase ? 4 : 1.5) / zoom)
    tip.setAttribute('cx', point.x)
    tip.setAttribute('cy', point.y)
    tip.setAttribute('r', radius)
    tip.setAttribute('fill', erase ? 'var(--rc-card, #ffffff)' : adaptDarkColor(colorOf(style.color, '#213130'), dark, 'stroke'))
    tip.setAttribute('fill-opacity', erase ? opacity : style.opacity ?? opacity)
    tip.setAttribute('stroke', erase ? 'var(--rc-accent, #22675e)' : 'var(--rc-ink, #213130)')
    tip.removeAttribute('display')
  }

  function push(point) {
    if (!draft || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return
    const sample = {x:point.x, y:point.y, time:Number.isFinite(point.time) ? point.time : performance.now() / 1000}
    if (Number.isFinite(point.pressure)) sample.pressure = clamp(point.pressure, 0, 1)
    const last = draft.samples.at(-1)
    if (last && Math.hypot(sample.x - last.x, sample.y - last.y) < 1e-5) {
      // 停笔只接收更强压力，保留抬笔前的真实线宽。
      if ((sample.pressure ?? -1) <= (last.pressure ?? -1)) return
      draft.samples.pop()
    }
    draft.samples.push(sample)
    cache.delete(draft)
    // 保留合并事件中的每个原始点，一次显示刷新最多生成一次预览轮廓。
    if (preview && frame === null) {
      if (host.requestAnimationFrame) frame = host.requestAnimationFrame(refreshPreview)
      else refreshPreview()
    }
  }

  function cancel() {
    draft = null
    if (frame !== null) host.cancelAnimationFrame(frame)
    frame = null
    preview?.removeAttribute('d')
    if (preview) drawn.delete(preview)
    cursor(null)
  }

  function begin(style, point) {
    cancel()
    const brush = Object.hasOwn(nibs, style.brush) ? style.brush : 'pen'
    const [width, opacity] = nibs[brush]
    draft = {
      id:uid(), brush, color:colorOf(style.color, '#213130'),
      width:Number.isFinite(style.width) ? clamp(style.width, .01, 1e6) : width,
      opacity:Number.isFinite(style.opacity) ? clamp(style.opacity, 0, 1) : opacity,
      samples:[],
    }
    push(point)
    return draft
  }

  function finish() {
    const stroke = draft
    cancel()
    return stroke?.samples.length ? stroke : null
  }

  function hit(strokes = [], point, tolerance = 0, hiddenIds = null) {
    const r = Math.max(0, tolerance)
    for (let i = strokes.length - 1; i >= 0; i--) {
      const s = strokes[i]
      if (!s.hidden && !hiddenIds?.has(s.id) && s.opacity > 0 && overlaps(bounds(s), point, point, r) &&
          core.hit(s, point.x, point.y, r)) return s.id
    }
    return null
  }

  function erase(strokes = [], point, radius, whole = false, previous = point, hiddenIds = null) {
    let result = null
    const r = Math.max(0, radius)
    const from = previous ?? point
    for (let i = 0; i < strokes.length; i++) {
      const stroke = strokes[i]
      if (stroke.hidden || hiddenIds?.has(stroke.id) || !overlaps(bounds(stroke), from, point, r)) {
        result?.push(stroke)
        continue
      }
      // 仅将扫过的包围盒候选交给 Rust，胶囊相交与切点压感插值和桌面版共用。
      const pieces = core.erase([stroke], from, point, r, whole)
      if (pieces.length === 1 && sameSamples(stroke.samples, pieces[0].samples)) {
        result?.push(stroke)
        continue
      }
      result ??= strokes.slice(0, i)
      // WASM 只看到一笔，拆分出的局部编号可能与文档中其他笔迹冲突。
      for (let j = 0; j < pieces.length; j++) {
        result.push({...stroke, id:j === 0 ? stroke.id : uid(), samples:pieces[j].samples})
      }
    }
    return result ?? strokes
  }

  return {
    render, begin, push, finish, cancel, erase, hit, bounds, cursor,
    invalidate:stroke => cache.delete(stroke),
  }
}
