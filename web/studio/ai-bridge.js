// AI 流式生成卡片、选区上下文收集与脑图重排桥接器。
import { bounds, uid } from '../ui/geometry.js'
import { markdown } from '../ui/view.js'
import { layoutMindmapTree } from '../mindmap.js'

export function createAiBridgeController({
  s,
  host,
  core,
  win,
  ui,
  signal,
  getDocGeneration,
  selectedNodes,
  members,
  middle,
  mindmapConfig,
  clear,
  refreshFolds,
  repaint,
  commit,
  disableFit,
  error,
}) {
  function aiSelectionMeta() {
    const chosen = selectedNodes()
    return {
      edge: s.edge != null,
      selectedNodes: chosen.length,
      singleNode: chosen.length === 1 && !s.selectedInk.size ? chosen[0] : null,
    }
  }

  function createAiBridge() {
    const nodeById = () => new Map(s.nodes.map(n => [n.id, n]))
    return {
      signal,
      getContext(at) {
        const chosen = selectedNodes()
        const singleNode = chosen.length === 1 && !s.selectedInk.size ? chosen[0] : null
        const memberIds = members()
        const targetNodes = s.nodes.filter(n => memberIds.has(n.id) && n.type !== 'group')
        const map = nodeById()
        let parentNode = null
        const siblingNodes = []
        if (singleNode && singleNode.type !== 'group') {
          const inEdge = s.edges.find(e => e.toNode === singleNode.id && e.fromNode !== singleNode.id)
          if (inEdge) {
            parentNode = map.get(inEdge.fromNode) ?? null
            if (parentNode) {
              for (const e of s.edges) {
                if (e.fromNode === parentNode.id && e.toNode !== singleNode.id) {
                  const sib = map.get(e.toNode)
                  if (sib && sib.type !== 'group') siblingNodes.push(sib)
                }
              }
            }
          }
        }
        return {
          singleNode,
          primaryNode: singleNode || chosen[0] || targetNodes[0] || null,
          targetNodes,
          parentNode,
          siblingNodes,
          selectionBox: chosen.length ? bounds(chosen.map(n => s.display(n))) : null,
          anchorPoint: at || middle(),
          edges: s.edges,
          mindmapAutoLayout: Boolean(mindmapConfig().enabled || mindmapConfig().autoLayout),
        }
      },
      async readNodeText(node) {
        if (!node) return ''
        if (node.type === 'text') return node.text || ''
        if (markdown(node)) {
          const cached = s.drafts.get(node.file) ?? s.originals.get(node.file)
          if (typeof cached === 'string') return cached
          if (typeof host.readText === 'function') {
            const token = getDocGeneration()
            try {
              const raw = await host.readText(node.file)
              if (typeof raw === 'string' && token === getDocGeneration() && !signal.aborted) {
                s.originals.set(node.file, raw)
                return raw
              }
            } catch { /* 读取单张笔记失败时跳过 */ }
          }
          return node.file || ''
        }
        if (node.type === 'link') return node.url || ''
        if (node.type === 'group') return node.label || ''
        return node.file || ''
      },
      beginStreamingCard({ anchorBox, connectFromId, edgeLabel, width = 360, height = 220, initialText = '' }) {
        const beforeBoard = s.board
        const beforeToken = getDocGeneration()
        const x = anchorBox ? Math.round(anchorBox.x + anchorBox.width + 96) : Math.round(middle().x - width / 2)
        const y = anchorBox ? Math.round(anchorBox.y) : Math.round(middle().y - height / 2)
        const cardId = uid()
        const card = { id: cardId, type: 'text', x, y, width, height, text: initialText }
        const edge = connectFromId ? {
          id: uid(),
          fromNode: connectFromId,
          fromSide: 'right',
          toNode: cardId,
          toSide: 'left',
          ...(edgeLabel ? { label: edgeLabel } : {}),
        } : null
        s.board = {
          ...beforeBoard,
          nodes: [...(beforeBoard.nodes || []), card],
          ...(edge ? { edges: [...(beforeBoard.edges || []), edge] } : {}),
        }
        clear()
        s.selected.add(cardId)
        refreshFolds()
        repaint()
        let closed = false
        let lastPaint = 0
        const applyText = (text, size, force) => {
          if (closed || getDocGeneration() !== beforeToken || signal.aborted) return
          const now = win.performance?.now?.() ?? Date.now()
          if (!force && now - lastPaint < 50) return
          lastPaint = now
          s.board = {
            ...s.board,
            nodes: s.nodes.map(n => {
              if (n.id !== cardId) return n
              return {
                ...n,
                text,
                ...(size?.width ? { width: size.width } : {}),
                ...(size?.height ? { height: size.height } : {}),
              }
            }),
          }
          repaint()
        }
        return {
          cardId,
          update(text) {
            applyText(text, null, false)
          },
          finish(finalText, size) {
            if (closed || getDocGeneration() !== beforeToken || signal.aborted) return
            applyText(finalText, size, true)
            closed = true
            clear()
            s.selected.add(cardId)
            commit(beforeBoard)
          },
          cancel() {
            if (closed) return
            closed = true
            if (getDocGeneration() !== beforeToken || signal.aborted) return
            s.board = beforeBoard
            refreshFolds()
            repaint()
          },
        }
      },
      insertNodesAndEdges({ nodes: addedNodes = [], edges: addedEdges = [], selectIds = [], layoutRootId = null, fitTarget = false }) {
        if (signal.aborted || !addedNodes.length) return
        const prev = s.board
        let nextBoard = {
          ...prev,
          nodes: [...s.nodes, ...addedNodes],
          edges: [...s.edges, ...addedEdges],
        }
        if (layoutRootId) {
          nextBoard = layoutMindmapTree(core, nextBoard, layoutRootId, mindmapConfig(), { preserveSides: false })
        }
        s.board = nextBoard
        clear()
        for (const id of selectIds) s.selected.add(id)
        commit(prev)
        if (fitTarget) {
          const addedSet = new Set(addedNodes.map(n => n.id))
          const box = bounds(s.nodes.filter(n => addedSet.has(n.id)).map(n => s.display(n)))
          if (box) {
            disableFit()
            s.camera.focus(box, s.w, s.h)
            repaint()
          }
        }
      },
      setProgress(status) {
        ui.setAiStatus?.(status)
      },
      notice(msg, isError = false) {
        error(msg, isError)
      },
    }
  }

  return { aiSelectionMeta, createAiBridge }
}
