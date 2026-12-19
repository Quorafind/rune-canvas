import { mediaKind } from '../media.js'
import { visualBounds } from './geometry.js'

const CELL = 512
const MAX_CELLS = 256
const PAD = 2
const GROUP_HEADER_HEIGHT = 42

function boxIntersects(a, b) {
  return a.x < b.right && a.y < b.bottom && a.right > b.x && a.bottom > b.y
}

// 用空间网格替代大外包框合并，保证散落的文本/视频节点不会阻塞不相交的大片图片合批。
function spatialBlocker() {
  const cells = new Map()
  const large = []
  let global = false
  function addBox(x, y, right, bottom) {
    if (global) return
    if (!Number.isFinite(x + y + right + bottom)) {
      global = true
      return
    }
    const region = { x, y, right, bottom }
    const x0 = Math.floor(x / CELL), x1 = Math.floor(right / CELL)
    const y0 = Math.floor(y / CELL), y1 = Math.floor(bottom / CELL)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) {
      large.push(region)
      return
    }
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const key = gx + ',' + gy
        let bucket = cells.get(key)
        if (!bucket) {
          bucket = []
          cells.set(key, bucket)
        }
        bucket.push(region)
      }
    }
  }
  return {
    addBox,
    add(node, pad = PAD) {
      const { x, y, width, height } = visualBounds(node)
      addBox(x - pad, y - pad, x + width + pad, y + height + pad)
    },
    intersects(node) {
      if (global) return true
      const { x, y, width, height } = visualBounds(node)
      const right = x + width, bottom = y + height
      if (!Number.isFinite(x + y + right + bottom)) return true
      const query = { x, y, right, bottom }
      for (const b of large) if (boxIntersects(query, b)) return true
      if (!cells.size) return false
      const x0 = Math.floor(x / CELL), x1 = Math.floor(right / CELL)
      const y0 = Math.floor(y / CELL), y1 = Math.floor(bottom / CELL)
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) {
        for (const bucket of cells.values()) {
          for (const b of bucket) if (boxIntersects(query, b)) return true
        }
        return false
      }
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const bucket = cells.get(gx + ',' + gy)
          if (!bucket) continue
          for (const b of bucket) if (boxIntersects(query, b)) return true
        }
      }
      return false
    },
  }
}

function isBatchableImage(n) {
  return (
    n.type === 'file' &&
    /\.(?:png|jpe?g|webp|avif)$/i.test(n.file) &&
    !n.excalidraw?.angle &&
    !n.excalidraw?.crop &&
    (n.excalidraw?.opacity ?? 100) === 100
  )
}

/**
 * 图集位于 rc-rune-surface（底层底板）与 rc-world（顶层内容）之间。
 * 双向空间检测保证：凡是与前后非图集节点几何不相交的静态图片均可安全合批，
 * 存在真实重叠的图片留在原 DOM 层，严格维护像素级 z-order 与卡片底板完整性。
 */
export function planMedia(nodes, hidden, threshold) {
  const eligible = nodes.length >= threshold
  const videos = new Set(), repeated = new Set()
  const visible = []
  for (const n of nodes) {
    if (hidden.has(n.id)) continue
    const video = n.type === 'file' && mediaKind(n.file) === 'video'
    if (video) {
      if (videos.has(n.file)) repeated.add(n.file)
      videos.add(n.file)
    }
    visible.push({ node: n, video })
  }
  if (!eligible) return { pictures: [], others: nodes, repeated, mediaOnly: false }

  const beforeBlocked = spatialBlocker()
  const flags = new Uint8Array(visible.length) // 1 = 候选图集图片
  let candidateCount = 0
  for (let i = 0; i < visible.length; i++) {
    const { node: n, video } = visible[i]
    if (!video && isBatchableImage(n)) {
      if (!beforeBlocked.intersects(n)) {
        flags[i] = 1
        candidateCount++
        continue
      }
      beforeBlocked.add(n, PAD)
      continue
    }
    // 无背景组主体在底层 rc-rune-surface，只有顶部折叠标题栏位于顶层 rc-world。
    if (n.type === 'group' && !n.background) {
      const h = Math.min(n.height, GROUP_HEADER_HEIGHT)
      beforeBlocked.addBox(n.x - PAD, n.y - PAD, n.x + n.width + PAD, n.y + h + PAD)
    } else {
      beforeBlocked.add(n, PAD)
    }
  }

  if (candidateCount < threshold) {
    return { pictures: [], others: nodes, repeated, mediaOnly: false }
  }

  // 反向扫描：排在后面的上层节点若压住前面的候选图，须将该图撤回 DOM，
  // 避免中层图集遮挡位于底层 rc-rune-surface 上的上层卡片背景或组框。
  const afterBlocked = spatialBlocker()
  for (let i = visible.length - 1; i >= 0; i--) {
    const { node: n } = visible[i]
    if (flags[i] === 1) {
      if (afterBlocked.intersects(n)) {
        flags[i] = 0
        candidateCount--
        afterBlocked.add(n, PAD)
      }
    } else {
      afterBlocked.add(n, PAD)
    }
  }

  if (candidateCount < threshold) {
    return { pictures: [], others: nodes, repeated, mediaOnly: false }
  }

  const pictures = [], others = []
  let mediaOnly = true
  for (let i = 0; i < visible.length; i++) {
    const { node: n, video } = visible[i]
    if (flags[i] === 1) {
      pictures.push(n)
    } else {
      if (!video) mediaOnly = false
      others.push(n)
    }
  }
  return { pictures, others, repeated, mediaOnly }
}
