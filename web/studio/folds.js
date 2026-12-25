// 群组折叠、脑图子树折叠、图层显隐传播与 Z 轴排序控制器。
import { contains } from '../ui/geometry.js'
import { computeCollapsedState } from '../mindmap.js'
import { RUNE_GROUP_FOLDED, RUNE_HIDDEN } from '../schema-keys.js'

export function createFoldsController({ s, core, view, ui, clear, change, repaint }) {
  function countOwnHidden() {
    let n = 0
    for (const node of s.nodes) if (node[RUNE_HIDDEN]) n++
    for (const st of s.strokes) if (st.hidden) n++
    return n
  }

  function hasAnyHidden() {
    return countOwnHidden() > 0
  }

  function fold(id) {
    const n = s.nodes.find(item => item.id === id)
    if (n?.type !== 'group') return
    const nextFolded = !n[RUNE_GROUP_FOLDED]
    const nextNodes = s.nodes.map(item => {
      if (item.id !== id) return item
      const copy = { ...item }
      if (nextFolded) copy[RUNE_GROUP_FOLDED] = true
      else delete copy[RUNE_GROUP_FOLDED]
      return copy
    })
    if (nextFolded) {
      clear()
      if (!s.hidden.has(id)) s.selected.add(id)
    } else if (s.selected.size === 1 && s.selected.has(id) && !s.selectedInk.size) {
      // 展开群组后释放群组单选态，避免刚展开的组内连线立即进入弱化态，同时与桌面端保持一致。
      clear()
    }
    change({ nodes: nextNodes })
  }

  function toggleNodeHidden(ids, forceValue = null) {
    const set = new Set(ids)
    if (!set.size) return
    const targets = s.nodes.filter(n => set.has(n.id))
    if (!targets.length) return
    const hide = forceValue != null ? Boolean(forceValue) : targets.some(n => !n[RUNE_HIDDEN])
    const nextNodes = s.nodes.map(n => {
      if (!set.has(n.id)) return n
      const copy = { ...n }
      if (hide) copy[RUNE_HIDDEN] = true
      else delete copy[RUNE_HIDDEN]
      return copy
    })
    change({ nodes: nextNodes })
    repaint()
  }

  function toggleInkHidden(strokeIds, forceValue = null) {
    const set = new Set(strokeIds)
    if (!set.size) return
    const targets = s.strokes.filter(st => set.has(st.id))
    if (!targets.length) return
    const hide = forceValue != null ? Boolean(forceValue) : targets.some(st => !st.hidden)
    const nextInk = s.strokes.map(st => {
      if (!set.has(st.id)) return st
      const copy = { ...st }
      if (hide) copy.hidden = true
      else delete copy.hidden
      return copy
    })
    change({ runeInk: nextInk })
    repaint()
  }

  function showAllHidden() {
    let nodeChanged = false
    let inkChanged = false
    const nextNodes = s.nodes.map(n => {
      if (!n[RUNE_HIDDEN]) return n
      nodeChanged = true
      const copy = { ...n }
      delete copy[RUNE_HIDDEN]
      return copy
    })
    const nextInk = s.strokes.map(st => {
      if (!st.hidden) return st
      inkChanged = true
      const copy = { ...st }
      delete copy.hidden
      return copy
    })
    if (!nodeChanged && !inkChanged) {
      ui.notice('当前没有已隐藏的图层')
      return
    }
    const patch = {}
    if (nodeChanged) patch.nodes = nextNodes
    if (inkChanged) patch.runeInk = nextInk
    change(patch)
    ui.notice('已恢复显示全部隐藏图层')
  }

  function stepLayerOrder(item, delta) {
    if (!item || !delta) return
    if (item.kind === 'node') {
      const list = s.nodes.slice()
      const idx = list.findIndex(n => n.id === item.id)
      const target = idx + delta
      if (idx < 0 || target < 0 || target >= list.length) return
      ;[list[idx], list[target]] = [list[target], list[idx]]
      change({ nodes: list })
    } else if (item.kind === 'ink') {
      const ids = new Set(item.ids)
      const list = s.strokes.slice()
      const indices = []
      for (let i = 0; i < list.length; i++) if (ids.has(list[i].id)) indices.push(i)
      if (!indices.length) return
      if (delta > 0) {
        const hi = indices[indices.length - 1]
        if (hi + 1 >= list.length) return
        const nextStroke = list[hi + 1]
        const moved = indices.map(i => list[i])
        const remaining = list.filter((_, i) => !indices.includes(i))
        const insertAt = remaining.indexOf(nextStroke) + 1
        remaining.splice(insertAt, 0, ...moved)
        change({ runeInk: remaining })
      } else {
        const lo = indices[0]
        if (lo - 1 < 0) return
        const prevStroke = list[lo - 1]
        const moved = indices.map(i => list[i])
        const remaining = list.filter((_, i) => !indices.includes(i))
        const insertAt = remaining.indexOf(prevStroke)
        remaining.splice(insertAt, 0, ...moved)
        change({ runeInk: remaining })
      }
    }
  }

  function refreshFolds() {
    s.foldVersion = (s.foldVersion || 0) + 1
    s.collapsed.clear()
    s.collapsedCounts.clear()
    s.hidden.clear()
    s.hiddenInk.clear()
    const groups = s.nodes.filter(n => n.type === 'group')
    const area = r => Math.max(0, r.width) * Math.max(0, r.height)

    // 1) 显式隐藏的节点及其作为群组包含的子卡片
    const hiddenGroups = []
    for (const n of s.nodes) {
      if (n[RUNE_HIDDEN]) {
        s.hidden.set(n.id, null)
        if (n.type === 'group') hiddenGroups.push(n)
      }
    }
    if (hiddenGroups.length) {
      for (const n of s.nodes) {
        if (s.hidden.has(n.id)) continue
        if (hiddenGroups.some(g => g.id !== n.id && contains(g, n))) s.hidden.set(n.id, null)
      }
    }

    // 2) 持久化群组折叠：按外层群组优先，确保嵌套群组折叠时连线代理到最外层可见群组
    const foldedGroups = groups.filter(g => Boolean(g[RUNE_GROUP_FOLDED])).sort((a, b) => area(b) - area(a))
    for (const g of foldedGroups) {
      const children = new Set()
      for (const item of s.nodes) {
        if (item !== g && contains(g, item)) children.add(item.id)
      }
      s.collapsed.set(g.id, children)
      let strokeCount = 0
      for (const st of s.strokes) {
        if (contains(g, view.ink.bounds(st))) {
          strokeCount++
          s.hiddenInk.add(st.id)
        }
      }
      s.collapsedCounts.set(g.id, children.size + strokeCount)
      const proxy = s.hidden.has(g.id) ? s.hidden.get(g.id) : g.id
      for (const childId of children) {
        if (!s.hidden.has(childId)) s.hidden.set(childId, proxy)
      }
    }

    // 3) 显式隐藏笔迹与被隐藏群组包含的笔迹
    for (const st of s.strokes) {
      if (st.hidden || hiddenGroups.some(g => contains(g, view.ink.bounds(st)))) {
        s.hiddenInk.add(st.id)
      }
    }

    // 4) 叠加脑图节点级子树折叠（通过 WASM canvas-kit 生成森林，兼容 node.collapsed 字段）
    const mm = computeCollapsedState(core, s.board)
    s.mmCounts = mm.counts
    s.mmParents = mm.parents
    for (const [child, ancestor] of mm.hidden) {
      if (!s.hidden.has(child)) {
        const proxy = s.hidden.has(ancestor) ? s.hidden.get(ancestor) : ancestor
        s.hidden.set(child, proxy)
      }
    }

    // 5) 清理已不可见的选区与活动连线
    for (const id of [...s.selected]) if (s.hidden.has(id)) s.selected.delete(id)
    for (const id of [...s.selectedInk]) if (s.hiddenInk.has(id)) s.selectedInk.delete(id)
    if (s.edge != null) {
      const edge = s.edges.find(e => e.id === s.edge)
      if (!edge || !view.getCurve(edge)) s.edge = null
    }
  }

  return {
    countOwnHidden,
    hasAnyHidden,
    fold,
    toggleNodeHidden,
    toggleInkHidden,
    showAllHidden,
    stepLayerOrder,
    refreshFolds,
  }
}
