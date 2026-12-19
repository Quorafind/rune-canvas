import { visualBounds } from './geometry.js'

export const VIRTUALIZE_THRESHOLD = 64
export const KEEP_SELECTED_LIMIT = 32
export const EDGE_MARGIN = 180

export function viewportMargins(w, h) {
  const base = Math.min(w, h)
  return {
    in: Math.max(180, base * 0.2),
    out: Math.max(360, base * 0.45),
  }
}

/**
 * 仅对 Rune 表面已完整绘制壳体的轻量文本/链接卡片与无背景组启用远景 LOD。
 * 图片、视频、音频、PDF、公式、图表、图形、笔迹、子画布和 Bases 永不做远景省略。
 */
export function lodKindOf(node, { isShape, isMarkdown, specOf }) {
  if (node.type === 'text') return !specOf(node) && !isShape(node) ? 'card' : null
  if (node.type === 'link') return 'card'
  if (node.type === 'group') return node.background ? null : 'group'
  if (isMarkdown(node)) return 'card'
  return null
}

export function shouldMountNode(node, ctx) {
  if (ctx.keepAlive || ctx.activeId === node.id) return true
  if (ctx.hidden) return false
  if ((ctx.keepSelected && ctx.selected) || ctx.dragging) return true
  const { x: ox, y: oy, z } = ctx.camera
  const rect = visualBounds(ctx.rect)
  const sx = rect.x * z + ox
  const sy = rect.y * z + oy
  const sw = Math.max(1, rect.width) * z
  const sh = Math.max(1, rect.height) * z
  if (!Number.isFinite(sx + sy + sw + sh)) return false
  const margin = ctx.mounted ? ctx.margins.out : ctx.margins.in
  if (sx > ctx.w + margin || sy > ctx.h + margin || sx + sw < -margin || sy + sh < -margin) {
    return false
  }
  if (ctx.runeActive && ctx.lodKind) {
    if (ctx.lodKind === 'card') {
      return ctx.mounted
        ? z >= 0.18 && sw >= 36 && sh >= 20
        : z >= 0.25 && sw >= 48 && sh >= 28
    }
    if (ctx.lodKind === 'group') {
      return ctx.mounted ? sw >= 44 && sh >= 22 : sw >= 60 && sh >= 28
    }
  }
  return true
}

export function cameraNeedsSync(prev, camera, w, h, margins) {
  if (!prev || prev.w !== w || prev.h !== h) return true
  const step = margins.in * 0.4
  if (Math.abs(camera.x - prev.x) >= step || Math.abs(camera.y - prev.y) >= step) return true
  if (prev.z <= 0) return true
  const ratio = camera.z / prev.z
  return ratio > 1.08 || ratio < 0.92
}

export function edgeInViewport(path, camera, w, h, margin = EDGE_MARGIN) {
  if (!w || !h) return true
  const { x: ox, y: oy, z } = camera
  const { p, c, d, q } = path
  const x0 = p.x * z + ox, y0 = p.y * z + oy
  const cx0 = c.x * z + ox, cy0 = c.y * z + oy
  const cx1 = d.x * z + ox, cy1 = d.y * z + oy
  const x1 = q.x * z + ox, y1 = q.y * z + oy
  if (!Number.isFinite(x0 + y0 + x1 + y1 + cx0 + cy0 + cx1 + cy1)) return false
  return !(
    Math.min(x0, x1, cx0, cx1) > w + margin ||
    Math.max(x0, x1, cx0, cx1) < -margin ||
    Math.min(y0, y1, cy0, cy1) > h + margin ||
    Math.max(y0, y1, cy0, cy1) < -margin
  )
}
