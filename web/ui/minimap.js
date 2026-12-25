import { bounds, clamp, colorOf, visualBounds } from './geometry.js'

const DEFAULT_WORLD_BOX = Object.freeze({ x: -400, y: -260, width: 800, height: 520 })
const MAX_MINIMAP_EDGES = 600
const PAD_PX = 6

function createEl(parent, className, tag = 'div') {
  const el = parent.ownerDocument.createElement(tag)
  el.className = className
  parent.appendChild(el)
  return el
}

function expandBox(box, pad) {
  return {
    x: box.x - pad,
    y: box.y - pad,
    width: box.width + pad * 2,
    height: box.height + pad * 2,
  }
}

function unionBox(a, b) {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x + a.width, b.x + b.width)
  const bottom = Math.max(a.y + a.height, b.y + b.height)
  return { x, y, width: right - x, height: bottom - y }
}

function containsBox(outer, inner) {
  return inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
}

function sameBox(a, b) {
  if (!a || !b) return false
  return Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
}

function readColorToken(root, name, fallback) {
  try {
    const value = root.ownerDocument?.defaultView?.getComputedStyle?.(root)?.getPropertyValue?.(name)?.trim()
    return value || fallback
  } catch {
    // 忽略无样式计算环境
    return fallback
  }
}

/**
 * 右下角常驻画布小地图：
 * - 底层 Canvas 仅在内容/主题变更或视口飞出缓存范围时重绘，常规平移/缩放零重绘；
 * - 顶层 DOM 视口框每帧仅做轻量 transform/尺寸更新，高倍放大保持最小可读准星框；
 * - 支持点击跳转、按住拖拽漫游与滚轮缩放。
 */
export function createMinimap(root, { onNavigate, onZoom } = {}) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  const ctl = new (win?.AbortController || AbortController)()
  const { signal } = ctl

  const el = createEl(root, 'rc-chrome rc-minimap rc-glass')
  el.dataset.interactive = ''
  el.setAttribute('role', 'region')
  el.setAttribute('aria-label', '画布小地图')

  const stageEl = createEl(el, 'rc-minimap-stage')
  const canvas = createEl(stageEl, 'rc-minimap-canvas', 'canvas')
  canvas.setAttribute('aria-hidden', 'true')
  const viewportEl = createEl(stageEl, 'rc-minimap-viewport')

  let open = true
  let sceneDirty = true
  let cachedBaseBox = expandBox(DEFAULT_WORLD_BOX, 120)
  let drawnWorldBox = null
  let drawnW = 0
  let drawnH = 0
  let drawnDpr = 0
  let drawnDark = null
  let drawnTheme = ''
  let lastMapping = null
  let lastCamBox = null
  let lastViewportStyle = ''
  let drag = null

  function computeContentBox(s, view) {
    const rects = []
    for (const n of s.nodes || []) {
      if (s.hidden?.has(n.id)) continue
      rects.push(visualBounds(s.display(n)))
    }
    if (view?.ink?.bounds) {
      for (const st of s.strokes || []) {
        if (st.hidden || s.hiddenInk?.has(st.id)) continue
        const b = view.ink.bounds(st)
        if (b && Number.isFinite(b.x + b.y + b.width + b.height)) rects.push(b)
      }
    }
    const content = bounds(rects) || DEFAULT_WORLD_BOX
    const pad = Math.max(120, Math.max(content.width, content.height) * 0.12)
    return expandBox(content, pad)
  }

  function renderScene(s, view, mapping) {
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
    if (!ctx || typeof ctx.clearRect !== 'function' || typeof ctx.fillRect !== 'function') return
    const { mapW, mapH, scale, ox, oy } = mapping
    const dpr = Math.min(win?.devicePixelRatio || 1, 2)
    const pw = Math.max(1, Math.round(mapW * dpr))
    const ph = Math.max(1, Math.round(mapH * dpr))
    if (canvas.width !== pw) canvas.width = pw
    if (canvas.height !== ph) canvas.height = ph

    ctx.save?.()
    ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, mapW, mapH)

    const dark = Boolean(s.dark)
    const accent = readColorToken(root, '--rc-accent', dark ? '#4eb8a3' : '#22675e')
    const cardDefault = dark ? '#3e4c49' : '#c6d3cf'
    const cardBorder = dark ? 'rgba(231,239,236,0.22)' : 'rgba(33,49,48,0.18)'
    const wireColor = dark ? 'rgba(154,169,164,0.34)' : 'rgba(108,121,118,0.35)'

    const groups = []
    const cards = []
    const byId = new Map()
    for (const n of s.nodes || []) {
      if (s.hidden?.has(n.id)) continue
      const r = visualBounds(s.display(n))
      if (!Number.isFinite(r.x + r.y + r.width + r.height)) continue
      byId.set(n.id, r)
      if (n.type === 'group') groups.push({ n, r })
      else cards.push({ n, r })
    }

    // 1) 分组底框
    for (const { n, r } of groups) {
      const x = r.x * scale + ox
      const y = r.y * scale + oy
      const w = Math.max(2, r.width * scale)
      const h = Math.max(2, r.height * scale)
      const tint = colorOf(n.color, accent, s.palette)
      ctx.globalAlpha = 0.14
      ctx.fillStyle = tint
      ctx.fillRect(x, y, w, h)
      ctx.globalAlpha = s.selected?.has(n.id) ? 0.9 : 0.42
      ctx.strokeStyle = s.selected?.has(n.id) ? accent : tint
      ctx.lineWidth = s.selected?.has(n.id) ? 1.2 : 0.8
      ctx.strokeRect?.(x, y, w, h)
    }

    // 2) 连线（超大图跳过过密连线，保持 O(1) 渲染速度）
    const edges = s.edges || []
    if (edges.length > 0 && edges.length <= MAX_MINIMAP_EDGES && typeof ctx.beginPath === 'function') {
      ctx.globalAlpha = 1
      ctx.strokeStyle = wireColor
      ctx.lineWidth = 0.85
      ctx.beginPath()
      for (const e of edges) {
        if (!e || e.fromNode === e.toNode) continue
        const fromId = s.hidden?.get(e.fromNode) ?? e.fromNode
        const toId = s.hidden?.get(e.toNode) ?? e.toNode
        if (fromId === toId) continue
        const a = byId.get(fromId)
        const b = byId.get(toId)
        if (!a || !b) continue
        ctx.moveTo((a.x + a.width * 0.5) * scale + ox, (a.y + a.height * 0.5) * scale + oy)
        ctx.lineTo((b.x + b.width * 0.5) * scale + ox, (b.y + b.height * 0.5) * scale + oy)
      }
      ctx.stroke()
    }

    // 3) 笔迹色块
    if (view?.ink?.bounds) {
      for (const st of s.strokes || []) {
        if (st.hidden || s.hiddenInk?.has(st.id)) continue
        const b = view.ink.bounds(st)
        if (!b || !Number.isFinite(b.x + b.y + b.width + b.height)) continue
        const x = b.x * scale + ox
        const y = b.y * scale + oy
        const w = Math.max(1.5, b.width * scale)
        const h = Math.max(1.5, b.height * scale)
        ctx.globalAlpha = s.selectedInk?.has(st.id) ? 0.85 : 0.45
        ctx.fillStyle = s.selectedInk?.has(st.id) ? accent : colorOf(st.color, accent, s.palette)
        ctx.fillRect(x, y, w, h)
      }
    }

    // 4) 卡片与图形节点
    for (const { n, r } of cards) {
      const x = r.x * scale + ox
      const y = r.y * scale + oy
      const w = Math.max(2.2, r.width * scale)
      const h = Math.max(1.8, r.height * scale)
      const selected = Boolean(s.selected?.has(n.id))
      const customColor = n.color ? colorOf(n.color, '', s.palette) : ''
      ctx.globalAlpha = selected ? 0.95 : (customColor ? 0.78 : 0.72)
      ctx.fillStyle = selected ? accent : (customColor || cardDefault)
      ctx.fillRect(x, y, w, h)
      if (!selected && w >= 4 && h >= 3 && typeof ctx.strokeRect === 'function') {
        ctx.globalAlpha = 1
        ctx.strokeStyle = cardBorder
        ctx.lineWidth = 0.6
        ctx.strokeRect(x, y, w, h)
      }
    }

    ctx.restore?.()
    drawnWorldBox = mapping.worldBox
    drawnW = mapW
    drawnH = mapH
    drawnDpr = dpr
    drawnDark = dark
    drawnTheme = s.themeId || 'default'
    sceneDirty = false
  }

  function updateViewportRect(camBox, mapping) {
    const { mapW, mapH, scale, ox, oy } = mapping
    const rawW = camBox.width * scale
    const rawH = camBox.height * scale
    const rawX = camBox.x * scale + ox
    const rawY = camBox.y * scale + oy
    const minW = 8
    const minH = 6
    const w = clamp(Math.max(minW, rawW), minW, mapW)
    const h = clamp(Math.max(minH, rawH), minH, mapH)
    const cx = rawX + rawW * 0.5
    const cy = rawY + rawH * 0.5
    const x = clamp(cx - w * 0.5, 0, Math.max(0, mapW - w))
    const y = clamp(cy - h * 0.5, 0, Math.max(0, mapH - h))
    const key = `${Math.round(x * 2)}|${Math.round(y * 2)}|${Math.round(w * 2)}|${Math.round(h * 2)}`
    if (key === lastViewportStyle) return
    lastViewportStyle = key
    viewportEl.style.width = Math.round(w * 10) / 10 + 'px'
    viewportEl.style.height = Math.round(h * 10) / 10 + 'px'
    viewportEl.style.transform = `translate3d(${Math.round(x * 10) / 10}px,${Math.round(y * 10) / 10}px,0)`
  }

  function place(s, view, full = false) {
    if (!open) {
      if (full) sceneDirty = true
      return
    }
    if (!s || !s.w || !s.h || !s.camera) return
    const z = Math.max(1e-4, s.camera.z || 1)
    if (full || sceneDirty) {
      cachedBaseBox = computeContentBox(s, view)
    }
    const camBox = {
      x: -s.camera.x / z,
      y: -s.camera.y / z,
      width: s.w / z,
      height: s.h / z,
    }
    const worldBox = containsBox(cachedBaseBox, camBox)
      ? cachedBaseBox
      : unionBox(cachedBaseBox, camBox)
    const mapW = stageEl.clientWidth > 16 ? stageEl.clientWidth : 172
    const mapH = stageEl.clientHeight > 16 ? stageEl.clientHeight : 112
    const scale = Math.min(
      Math.max(1e-5, mapW - PAD_PX * 2) / Math.max(1, worldBox.width),
      Math.max(1e-5, mapH - PAD_PX * 2) / Math.max(1, worldBox.height),
    )
    const ox = (mapW - worldBox.width * scale) * 0.5 - worldBox.x * scale
    const oy = (mapH - worldBox.height * scale) * 0.5 - worldBox.y * scale
    const mapping = { mapW, mapH, worldBox, scale, ox, oy }
    lastMapping = mapping
    lastCamBox = camBox

    const dpr = Math.min(win?.devicePixelRatio || 1, 2)
    const needRedraw = full || sceneDirty ||
      !sameBox(worldBox, drawnWorldBox) ||
      drawnW !== mapW || drawnH !== mapH || drawnDpr !== dpr ||
      drawnDark !== Boolean(s.dark) || drawnTheme !== (s.themeId || 'default')
    if (needRedraw) renderScene(s, view, mapping)
    updateViewportRect(camBox, mapping)
  }

  function eventToWorld(e) {
    if (!lastMapping) return null
    const { mapW, mapH, scale, ox, oy } = lastMapping
    const rect = stageEl.getBoundingClientRect?.()
    let lx
    let ly
    if (rect && rect.width > 0 && rect.height > 0 && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      lx = (e.clientX - rect.left) * (mapW / rect.width)
      ly = (e.clientY - rect.top) * (mapH / rect.height)
    } else if (Number.isFinite(e.offsetX) && Number.isFinite(e.offsetY)) {
      lx = e.offsetX
      ly = e.offsetY
    } else {
      return null
    }
    return {
      x: (lx - ox) / scale,
      y: (ly - oy) / scale,
    }
  }

  function endDrag() {
    if (!drag) return
    drag = null
    el.classList.remove('rc-minimap-dragging')
  }

  stageEl.addEventListener('pointerdown', e => {
    if ((e.button ?? 0) !== 0 || !open || !lastMapping || !lastCamBox) return
    e.preventDefault?.()
    e.stopPropagation?.()
    const pt = eventToWorld(e)
    if (!pt) return
    try {
      stageEl.setPointerCapture?.(e.pointerId)
    } catch {
      // 无指针捕获能力时依赖当前元素事件监听
    }
    const { scale, mapW, mapH } = lastMapping
    const coversMost = lastCamBox.width * scale >= mapW * 0.9 && lastCamBox.height * scale >= mapH * 0.9
    const insideViewport = !coversMost &&
      pt.x >= lastCamBox.x && pt.x <= lastCamBox.x + lastCamBox.width &&
      pt.y >= lastCamBox.y && pt.y <= lastCamBox.y + lastCamBox.height
    const camCenter = {
      x: lastCamBox.x + lastCamBox.width * 0.5,
      y: lastCamBox.y + lastCamBox.height * 0.5,
    }
    drag = {
      pointerId: e.pointerId,
      dx: insideViewport ? pt.x - camCenter.x : 0,
      dy: insideViewport ? pt.y - camCenter.y : 0,
    }
    el.classList.add('rc-minimap-dragging')
    if (!insideViewport) onNavigate?.(pt)
  }, { signal })

  stageEl.addEventListener('pointermove', e => {
    if (!drag || (e.pointerId != null && drag.pointerId != null && e.pointerId !== drag.pointerId)) return
    e.preventDefault?.()
    e.stopPropagation?.()
    const pt = eventToWorld(e)
    if (!pt) return
    onNavigate?.({ x: pt.x - drag.dx, y: pt.y - drag.dy })
  }, { signal })

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stageEl.addEventListener(type, e => {
      if (!drag || (e.pointerId != null && drag.pointerId != null && e.pointerId !== drag.pointerId)) return
      endDrag()
    }, { signal })
  }

  stageEl.addEventListener('wheel', e => {
    if (!open) return
    e.preventDefault?.()
    e.stopPropagation?.()
    const dy = Number(e.deltaY) || 0
    if (!dy) return
    const rawLog = -dy * 0.0025
    const factor = Math.exp(0.35 * Math.tanh(rawLog / 0.35))
    onZoom?.(factor)
  }, { signal, passive: false })

  function setOpen(next) {
    const target = Boolean(next)
    if (open === target) return
    open = target
    el.hidden = !open
    if (!open) endDrag()
    else sceneDirty = true
  }

  return {
    element: el,
    stage: stageEl,
    viewport: viewportEl,
    isOpen: () => open,
    setOpen,
    toggle() {
      setOpen(!open)
      return open
    },
    place,
    destroy() {
      endDrag()
      ctl.abort()
      el.remove()
    },
  }
}
