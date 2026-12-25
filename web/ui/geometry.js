// 画布模型使用世界单位，端点吸附、笔触预览与手柄命中半径使用屏幕像素。
import { DEFAULT_PALETTE } from '../themes.js'

export const palette = DEFAULT_PALETTE
export const colorOf = (value, fallback = '#22675e', activePalette = palette) =>
  /^[1-6]$/.test(value) ? (activePalette || palette)[+value - 1] :
  /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value) ? value : fallback

export function isDarkSurface(el) {
  if (!el) return false
  if (el.closest?.('.theme-dark,[data-theme="dark"]')) return true
  const doc = el.ownerDocument
  return Boolean(doc?.body?.classList?.contains('theme-dark') ||
    doc?.documentElement?.classList?.contains('theme-dark'))
}

function parseColorRgba(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim().toLowerCase()
  if (raw === 'black') return [0, 0, 0, 1]
  if (raw === 'white') return [255, 255, 255, 1]
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw)
  if (hex) {
    let s = hex[1]
    if (s.length <= 4) s = [...s].map(c => c + c).join('')
    return [
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16),
      s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1,
    ]
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(raw)
  if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] == null ? 1 : +rgb[4]]
  return null
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0)
    : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}

function hslToRgb(h, s, l) {
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const hue = (p, q, t) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [
    Math.round(hue(p, q, h + 1 / 3) * 255),
    Math.round(hue(p, q, h) * 255),
    Math.round(hue(p, q, h - 1 / 3) * 255),
  ]
}

/**
 * 暗色画布渲染层墨水色自适应（仅影响视觉显示，绝不修改源文件色值）。
 * 保持原始色相，对过暗的描边/文字提亮，对刺眼纯白或亮底填充柔化。
 */
export function adaptDarkColor(value, dark, kind = 'stroke') {
  if (!dark || typeof value !== 'string') return value
  const lower = value.trim().toLowerCase()
  if (!lower || lower === 'none' || lower === 'transparent' || lower.startsWith('var(')) return value
  const rgba = parseColorRgba(lower)
  if (!rgba) return value
  const [r, g, b, a] = rgba
  const [h, s, l] = rgbToHsl(r, g, b)
  let nextL = l
  let nextS = s
  if (kind === 'fill') {
    if (l > 0.82) {
      nextL = s < 0.15 ? 0.22 : 0.26
      nextS = Math.min(s, 0.45)
    } else return value
  } else if (l < 0.34) {
    nextL = clamp(0.92 - l * 0.55, 0.72, 0.93)
    if (s > 0.15) nextS = clamp(s * 0.9, 0.15, 0.78)
  } else {
    return value
  }
  const [nr, ng, nb] = hslToRgb(h, nextS, nextL)
  return a < 1 ? `rgba(${nr},${ng},${nb},${Math.round(a * 1000) / 1000})` : `rgb(${nr},${ng},${nb})`
}
export const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
export const center = r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
export const contains = (a, b) => a.x <= b.x && a.y <= b.y &&
  a.x + a.width >= b.x + (b.width || 0) && a.y + a.height >= b.y + (b.height || 0)
export const intersects = (a, b) =>
  a.x <= b.x + (b.width || 0) && a.x + a.width >= b.x &&
  a.y <= b.y + (b.height || 0) && a.y + a.height >= b.y
export function marqueeHits(box, target, mode = 'contain', leftward = false, invert = false) {
  let hitIntersect = mode === 'intersect' || (mode === 'direction' && leftward)
  if (invert) hitIntersect = !hitIntersect
  return hitIntersect ? intersects(box, target) : contains(box, target)
}
export function rectDistance(a, b) {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width))
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height))
  return Math.hypot(dx, dy)
}
export const rect = (a, b) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y)
})
export function bounds(list) {
  if (!list.length) return null
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const item of list) {
    x = Math.min(x, item.x)
    y = Math.min(y, item.y)
    right = Math.max(right, item.x + item.width)
    bottom = Math.max(bottom, item.y + item.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}
export function visualBounds(r) {
  const angle = r.excalidraw?.angle
  if (!angle || !Number.isFinite(angle)) return r
  const sin = Math.abs(Math.sin(angle)), cos = Math.abs(Math.cos(angle))
  const width = r.width*cos + r.height*sin, height = r.width*sin + r.height*cos
  return {x:r.x+(r.width-width)/2, y:r.y+(r.height-height)/2, width, height}
}
export function uid() {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
}
export function anchor(r, side) {
  const p = center(r)
  if (side === 'left') p.x = r.x
  if (side === 'right') p.x = r.x + r.width
  if (side === 'top') p.y = r.y
  if (side === 'bottom') p.y = r.y + r.height
  return p
}
export const normals = {left:[-1,0],right:[1,0],top:[0,-1],bottom:[0,1]}
export const sides = Object.keys(normals)
export function ports(from, to, a, b) {
  // 折叠组的展示对象可能是副本。按节点身份判断，允许不同节点完全重叠。
  if (from === to || (from.id != null && from.id === to.id)) return null
  const p = center(from), q = center(to)
  const x = q.x - p.x, y = q.y - p.y
  if (Math.abs(x) - (from.width + to.width) / 2 >= Math.abs(y) - (from.height + to.height) / 2) {
    a ||= x > 0 ? 'right' : 'left'
    b ||= x > 0 ? 'left' : 'right'
  } else {
    a ||= y > 0 ? 'bottom' : 'top'
    b ||= y > 0 ? 'top' : 'bottom'
  }
  return [a, b]
}
export function curve(from, to, a, b) {
  const pair = ports(from, to, a, b)
  if (!pair) return null
  const [start, end] = pair
  const p = anchor(from, start), q = anchor(to, end)
  const [dx,dy] = normals[start], [ex,ey] = normals[end]
  const span = Math.max(18, dist(p, q) * .45)
  const c = { x:p.x + dx*span, y:p.y + dy*span }
  const d = { x:q.x + ex*span, y:q.y + ey*span }
  return {
    start, end, p, q, c, d,
    path:'M'+p.x+' '+p.y+' C'+c.x+' '+c.y+' '+d.x+' '+d.y+' '+q.x+' '+q.y,
    mid: { x:(p.x+q.x+3*(c.x+d.x))/8, y:(p.y+q.y+3*(c.y+d.y))/8 }
  }
}
export function arrow(p, side, size) {
  const [x,y] = normals[side]
  const a = p.x + x * size, b = p.y + y * size
  const w = .49 * size
  return [p.x,p.y,a-y*w,b+x*w,a+y*w,b-x*w].join(' ')
}

function gridSize(preferences) {
  const size = preferences?.gridSize
  return Number.isFinite(size) && size >= 1 ? size : 20
}

// 缩小时只省略过密的网点，显示的每个点仍在实际吸附网格上。
export function gridStep(preferences, zoom) {
  const size = gridSize(preferences), step = size * zoom
  const minimum = Math.min(size, 12)
  return step < minimum ? step * 2 ** Math.ceil(Math.log2(minimum / step)) : step
}

export function gridTarget(value, preferences, zoom) {
  if (preferences?.gridSnap === false) return
  const size = gridSize(preferences)
  const target = Math.round(value / size) * size
  if (Math.abs(target - value) <= Math.min(5 / zoom, size * .45)) return target
}

// 每次拖动创建一次有序索引。坐标相同时按另一轴中心排列，
// 大量对象共线时也能二分定位最近的两位邻居。
export function guideIndex(boxes) {
  const x = {edge:[], center:[]}, y = {edge:[], center:[]}
  for (const r of boxes) {
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2
    x.edge.push({at:r.x, cross:cy, r}, {at:r.x+r.width, cross:cy, r})
    x.center.push({at:cx, cross:cy, r})
    y.edge.push({at:r.y, cross:cx, r}, {at:r.y+r.height, cross:cx, r})
    y.center.push({at:cy, cross:cx, r})
  }
  for (const list of [x.edge, x.center, y.edge, y.center]) {
    list.sort((a,b) => a.at - b.at || a.cross - b.cross)
  }
  return {x, y}
}

function lowerBound(list, at, cross = -Infinity) {
  let low = 0, high = list.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const item = list[mid]
    if (item.at < at || item.at === at && item.cross < cross) low = mid + 1
    else high = mid
  }
  return low
}

// 对象外缘对外缘、中心对中心。只有缩放手柄所在的右边和下边能改变尺寸。
export function objectGuide(index, key, box, resize, tolerance, kindFilter = null) {
  if (!index) return
  const {edge, center} = index[key]
  const size = key === 'x' ? box.width : box.height
  const cross = key === 'x' ? box.y + box.height / 2 : box.x + box.width / 2
  let best
  function check(list, value, kind) {
    const pos = lowerBound(list, value)
    for (let i = pos - 1; i <= pos; i++) {
      if (i < 0 || i >= list.length) continue
      const at = list[i].at, delta = at - value, gap = Math.abs(delta)
      if (gap > tolerance || best && gap > best.gap) continue
      const slot = lowerBound(list, at, cross)
      const refs = []
      let distance = Infinity
      for (let j = slot - 1; j <= slot; j++) {
        if (list[j]?.at !== at) continue
        refs.push(list[j].r)
        distance = Math.min(distance, Math.abs(list[j].cross - cross))
      }
      if (!best || gap < best.gap || gap === best.gap && distance < best.distance) {
        best = {at, delta, gap, distance, refs, kind}
      }
    }
  }
  if (!resize) {
    if (kindFilter !== 'center') check(edge, box[key], 'edge')
    if (kindFilter !== 'edge') check(center, box[key] + size / 2, 'center')
  }
  if (kindFilter !== 'center') check(edge, box[key] + size, 'edge')
  return best
}

// 最终渲染参考线时允许同一轴上“边缘对齐”与“中心对齐”同时展示，
// 并容忍奇偶尺寸节点取整到整数坐标时中心对齐产生的 0.5px 固有舍入差。
export function objectGuideSet(index, key, box, resize, edgeTol, centerTol = Math.max(edgeTol, 0.501)) {
  if (!index) return
  const edgeMatch = objectGuide(index, key, box, resize, edgeTol, 'edge')
  const centerMatch = resize ? undefined : objectGuide(index, key, box, false, centerTol, 'center')
  if (!edgeMatch) return centerMatch
  if (!centerMatch) return edgeMatch
  const primary = centerMatch.gap < edgeMatch.gap ||
    (centerMatch.gap === edgeMatch.gap && centerMatch.distance < edgeMatch.distance)
    ? centerMatch : edgeMatch
  const secondary = primary === centerMatch ? edgeMatch : centerMatch
  if (secondary.gap <= 0.501) return { ...primary, extra: [secondary] }
  return primary
}

// 解析式积分临界阻尼弹簧。锚点由手势和视口缩放偏好决定。
export class Camera {
  x = 0; y = 0; z = 1; target = 1; speed = 0; vx = 0; vy = 0
  world(p) { return { x:(p.x-this.x)/this.z, y:(p.y-this.y)/this.z } }
  screen(p) { return { x:p.x*this.z+this.x, y:p.y*this.z+this.y } }
  stop() { this.vx = this.vy = this.speed = 0; this.target = this.z }
  fit(box, width, height) {
    this.stop()
    const r = box || { x:0, y:0, width:0, height:0 }
    this.z = this.target = clamp(Math.min((width-96)/Math.max(1,r.width), (height-206)/Math.max(1,r.height)), .015625, 1)
    const mid = center(r)
    this.x = width/2 - mid.x*this.z
    this.y = height/2 - mid.y*this.z
  }
  focus(box, width, height, pad = 96) {
    if (!box || !width || !height) return
    this.stop()
    const left = box.x * this.z + this.x
    const top = box.y * this.z + this.y
    const right = (box.x + box.width) * this.z + this.x
    const bottom = (box.y + box.height) * this.z + this.y
    const marginX = Math.min(pad, width * 0.25)
    const marginY = Math.min(pad, height * 0.25)
    if (left >= marginX && right <= width - marginX && top >= marginY && bottom <= height - marginY) return
    const mid = center(box)
    this.x = width / 2 - mid.x * this.z
    this.y = height / 2 - mid.y * this.z
  }
  zoom(p, factor, now = false) {
    this.vx = this.vy = 0
    this.anchor = p
    this.target = clamp(this.target * factor, .015625, 64)
    if (now) {
      this.snap(this.target)
      this.speed = 0
    }
  }
  snap(z) {
    const a = this.anchor
    this.x = a.x + (this.x-a.x)*z/this.z
    this.y = a.y + (this.y-a.y)*z/this.z
    this.z = z
  }
  tick(dt) {
    const active = this.vx || this.vy || this.speed || this.target !== this.z
    if (!active) return false
    const rate = 28, p = Math.log(this.z/this.target)
    const decay = Math.exp(-rate*dt)
    const impulse = this.speed+rate*p
    if (this.speed || p) {
      this.speed = (this.speed - rate*impulse*dt)*decay
      const y = (p + impulse*dt)*decay
      if (Math.abs(y) < 1e-5 && Math.abs(this.speed) < .001) {
        this.speed = 0; this.snap(this.target)
      } else this.snap(clamp(this.target*Math.exp(y), .015625,64))
    }
    const lost = Math.exp(-7.5*dt)
    this.x += this.vx*(1-lost)/7.5
    this.y += this.vy*(1-lost)/7.5
    this.vx *= lost; this.vy *= lost
    if (Math.hypot(this.vx,this.vy)<.5) this.vx = this.vy = 0
    return true
  }
}
