// 轻量世界坐标均匀网格空间索引，支持 O(1) 跨桶去重并严格保持原始图层前后顺序。
export function createSpatialIndex(cellSize = 512) {
  const step = Number.isFinite(cellSize) && cellSize > 0 ? cellSize : 512
  const buckets = new Map()
  let boxes = []
  let count = 0
  let marks = new Uint32Array(0)
  let stamp = 0

  function nextStamp() {
    stamp = (stamp + 1) >>> 0
    if (stamp === 0) {
      marks.fill(0)
      stamp = 1
    }
    return stamp
  }

  function build(items, getBox) {
    buckets.clear()
    boxes = []
    count = items?.length || 0
    if (marks.length < count) marks = new Uint32Array(Math.max(64, count))
    if (!count) return
    for (let i = 0; i < count; i++) {
      const box = getBox(items[i], i)
      boxes.push(box)
      if (!box) continue
      const x0 = box.x
      const y0 = box.y
      const x1 = x0 + Math.max(0, box.width || 0)
      const y1 = y0 + Math.max(0, box.height || 0)
      if (!Number.isFinite(x0 + y0 + x1 + y1)) continue
      const cx0 = Math.floor(x0 / step)
      const cy0 = Math.floor(y0 / step)
      const cx1 = Math.floor(x1 / step)
      const cy1 = Math.floor(y1 / step)
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 256) {
        let list = buckets.get('*')
        if (!list) {
          list = []
          buckets.set('*', list)
        }
        list.push(i)
        continue
      }
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const key = cx + ',' + cy
          let list = buckets.get(key)
          if (!list) {
            list = []
            buckets.set(key, list)
          }
          list.push(i)
        }
      }
    }
  }

  function queryPoint(x, y, pad = 0, visit) {
    if (!count || !Number.isFinite(x + y)) return false
    const margin = Number.isFinite(pad) && pad > 0 ? pad : 0
    const cx0 = Math.floor((x - margin) / step)
    const cy0 = Math.floor((y - margin) / step)
    const cx1 = Math.floor((x + margin) / step)
    const cy1 = Math.floor((y + margin) / step)
    const overflow = buckets.get('*')

    if (cx0 === cx1 && cy0 === cy1 && !overflow) {
      const list = buckets.get(cx0 + ',' + cy0)
      if (!list) return false
      for (let i = list.length - 1; i >= 0; i--) {
        const idx = list[i]
        if (visit(idx, boxes[idx])) return true
      }
      return false
    }

    const tag = nextStamp()
    const hits = []
    if (overflow) {
      for (let i = 0; i < overflow.length; i++) {
        const idx = overflow[i]
        if (marks[idx] !== tag) {
          marks[idx] = tag
          hits.push(idx)
        }
      }
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const list = buckets.get(cx + ',' + cy)
        if (!list) continue
        for (let i = 0; i < list.length; i++) {
          const idx = list[i]
          if (marks[idx] !== tag) {
            marks[idx] = tag
            hits.push(idx)
          }
        }
      }
    }
    if (hits.length > 1) hits.sort((a, b) => b - a)
    for (let i = 0; i < hits.length; i++) {
      const idx = hits[i]
      if (visit(idx, boxes[idx])) return true
    }
    return false
  }

  function queryRect(box, visit) {
    if (!count || !box) return
    const x0 = box.x
    const y0 = box.y
    const x1 = x0 + Math.max(0, box.width || 0)
    const y1 = y0 + Math.max(0, box.height || 0)
    if (!Number.isFinite(x0 + y0 + x1 + y1)) return
    const cx0 = Math.floor(x0 / step)
    const cy0 = Math.floor(y0 / step)
    const cx1 = Math.floor(x1 / step)
    const cy1 = Math.floor(y1 / step)
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > Math.max(64, count)) {
      for (let i = 0; i < count; i++) {
        const b = boxes[i]
        if (b) visit(i, b)
      }
      return
    }
    const tag = nextStamp()
    const overflow = buckets.get('*')
    if (overflow) {
      for (let i = 0; i < overflow.length; i++) {
        const idx = overflow[i]
        if (marks[idx] !== tag) {
          marks[idx] = tag
          visit(idx, boxes[idx])
        }
      }
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const list = buckets.get(cx + ',' + cy)
        if (!list) continue
        for (let i = 0; i < list.length; i++) {
          const idx = list[i]
          if (marks[idx] !== tag) {
            marks[idx] = tag
            visit(idx, boxes[idx])
          }
        }
      }
    }
  }

  function clear() {
    buckets.clear()
    boxes = []
    count = 0
  }

  return {
    build,
    queryPoint,
    queryRect,
    clear,
    get size() {
      return count
    },
  }
}
