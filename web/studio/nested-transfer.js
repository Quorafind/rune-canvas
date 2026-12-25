// 跨子画布双向拖入/拖出控制器（支持等比投影缩放、跨画布自动保存与单步撤销恢复）。
import { bounds, clamp, contains, uid } from '../ui/geometry.js'
import { transform } from '../ink.js'
import { isCanvas } from '../nested.js'
import { markdown } from '../ui/view.js'
import { readExpandedHeight, writeExpandedHeight } from '../schema-keys.js'

const clone = value => structuredClone(value)

export function createNestedTransferController({
  s,
  host,
  view,
  ui,
  signal,
  past,
  inline,
  isExpanded,
  isLoading,
  isRecording,
  clear,
  snapshot,
  commit,
  save,
  error,
}) {
  function probeNestedDrop(worldPt, clientX, clientY, memberIds, strokeIds, copy = false) {
    const hasNodes = Boolean(memberIds?.size)
    const hasStrokes = Boolean(strokeIds?.size)
    if (inline || isExpanded() || s.locked || isLoading() || s.saving || (!hasNodes && !hasStrokes)) return null
    for (let i = s.nodes.length - 1; i >= 0; i--) {
      const target = s.nodes[i]
      if (!target || s.hidden.has(target.id) || memberIds?.has(target.id)) continue
      if (!isCanvas(target)) continue
      const targetRect = s.display(target)
      if (!contains(targetRect, worldPt)) continue
      const proj = view.projectNestedDrop?.(target.id, clientX, clientY)
      if (!proj?.world) continue
      if (hasNodes) {
        const movingNodes = s.nodes.filter(n => memberIds.has(n.id))
        if (movingNodes.some(n => isCanvas(n) && (n.file === target.file || n.file === proj.childIdentity))) {
          return null
        }
      }
      const invScale = proj.pxPerWorld > 0 && Number.isFinite(proj.pxPerWorld)
        ? clamp(s.camera.z / proj.pxPerWorld, 0.25, 12)
        : 1
      return {
        targetCanvasId: target.id,
        targetRect,
        title: proj.title || target.file.split('/').pop(),
        childWorld: proj.world,
        invScale,
        copy: Boolean(copy),
      }
    }
    return null
  }

  function scaleStrokeToBox(stroke, box, scale, centerX, centerY, targetBox) {
    return transform(clone(stroke), {
      originX: box.x,
      originY: box.y,
      scaleX: scale,
      scaleY: scale,
      x: centerX - targetBox.width / 2 - box.x,
      y: centerY - targetBox.height / 2 - box.y,
    })
  }

  function scaleExtractedNode(rawNode, box, scale, centerX, centerY, targetBox) {
    const item = clone(rawNode)
    const width = Math.max(40, Math.round((rawNode.width || 40) * scale))
    const height = Math.max(28, Math.round((rawNode.height || 28) * scale))
    const relX = (rawNode.x - box.x) * scale
    const relY = (rawNode.y - box.y) * scale
    item.x = Math.round(centerX - targetBox.width / 2 + relX)
    item.y = Math.round(centerY - targetBox.height / 2 + relY)
    item.width = width
    item.height = height
    const expandedH = readExpandedHeight(item)
    if (expandedH != null) {
      writeExpandedHeight(item, Math.max(44, Math.round(expandedH * scale)))
    }
    if (item.excalidraw && typeof item.excalidraw === 'object') {
      item.excalidraw.width = width
      item.excalidraw.height = height
      if (Array.isArray(item.excalidraw.points)) {
        item.excalidraw.points = item.excalidraw.points.map(pt =>
          Array.isArray(pt) ? [pt[0] * scale, pt[1] * scale] : pt
        )
      }
    }
    return item
  }

  async function completeInject({ before, memberIds = [], strokeIds = [], dropTarget }) {
    if (!before || (!memberIds.length && !strokeIds.length) || !dropTarget || signal.aborted) return
    const idSet = new Set(memberIds)
    const strokeSet = new Set(strokeIds)
    const sourceNodes = (before.nodes || []).filter(n => idSet.has(n.id))
    const sourceStrokes = (before.runeInk || []).filter(st => strokeSet.has(st.id))
    if (!sourceNodes.length && !sourceStrokes.length) return
    const box = bounds([...sourceNodes, ...sourceStrokes.map(view.ink.bounds)])
    if (!box) return
    const scale = Number.isFinite(dropTarget.invScale) && dropTarget.invScale > 0 ? dropTarget.invScale : 1
    const targetBox = sourceNodes.length
      ? {
          width: Math.max(40, Math.round(box.width * scale)),
          height: Math.max(28, Math.round(box.height * scale)),
        }
      : {
          width: box.width * scale,
          height: box.height * scale,
        }
    const scaledNodes = sourceNodes.map(n =>
      scaleExtractedNode(n, box, scale, dropTarget.childWorld.x, dropTarget.childWorld.y, targetBox)
    )
    const scaledStrokes = sourceStrokes.map(st =>
      scaleStrokeToBox(st, box, scale, dropTarget.childWorld.x, dropTarget.childWorld.y, targetBox)
    )
    const internalEdges = (before.edges || [])
      .filter(e => e.fromNode !== e.toNode && idSet.has(e.fromNode) && idSet.has(e.toNode))
      .map(clone)
    const pickedDrafts = {}
    for (const n of sourceNodes) {
      if (markdown(n) && s.drafts.has(n.file)) pickedDrafts[n.file] = s.drafts.get(n.file)
    }
    let res
    try {
      res = await view.injectIntoNested?.(dropTarget.targetCanvasId, {
        nodes: scaledNodes,
        edges: internalEdges,
        strokes: scaledStrokes,
        drafts: pickedDrafts,
      })
    } catch (e) {
      error(`写入子画布失败：${e?.message || e}`)
      return
    }
    if (!res?.ok) {
      error(`移入子画布失败：${res?.reason || '未知原因'}`)
      return
    }
    const nestedMove = {
      direction: 'in',
      sourceCanvasId: dropTarget.targetCanvasId,
      sourceIds: [...(res.insertedIds || [])],
      sourceStrokeIds: [...(res.insertedStrokeIds || [])],
      nodes: clone(res.nodes || []),
      edges: clone(res.edges || []),
      strokes: clone(res.strokes || []),
      drafts: clone(pickedDrafts),
    }
    const prev = snapshot()
    const count = sourceNodes.length + sourceStrokes.length
    if (!dropTarget.copy) {
      const nextBoard = { ...s.board }
      if (sourceNodes.length) {
        nextBoard.nodes = s.nodes.filter(n => !idSet.has(n.id))
        nextBoard.edges = s.edges.filter(e => !idSet.has(e.fromNode) && !idSet.has(e.toNode))
      }
      if (sourceStrokes.length) {
        nextBoard.runeInk = s.strokes.filter(st => !strokeSet.has(st.id))
      }
      s.board = nextBoard
      clear()
      s.selected.add(dropTarget.targetCanvasId)
    }
    commit(prev.board, prev.drafts, null, nestedMove)
    view.stage.focus?.({ preventScroll: true })
    if (dropTarget.copy) {
      ui.notice(res.saved
        ? `已复制 ${count} 项内容到子画布（已保存子画布，支持 Ctrl+Z 撤销）`
        : `已复制 ${count} 项内容到子画布（支持 Ctrl+Z 撤销）`)
    } else {
      ui.notice(res.saved
        ? `已移入 ${count} 项内容到子画布（已保存子画布，支持 Ctrl+Z 撤销恢复）`
        : `已移入 ${count} 项内容到子画布（支持 Ctrl+Z 撤销恢复）`)
    }
  }

  function probeNestedCard(nodeId, clientX, clientY) {
    if (inline || isExpanded() || s.locked || isLoading() || s.saving) return null
    const hostNode = s.nodes.find(n => n.id === nodeId)
    if (!hostNode || !isCanvas(hostNode)) return null
    const hit = view.probeNested?.(nodeId, clientX, clientY) ?? null
    if (!hit) return null
    let parentBox = null
    let extractScale = 1
    if (hit.clientBox && hit.box?.width > 0 && hit.box?.height > 0) {
      const stageRect = view.stage.getBoundingClientRect?.()
      if (stageRect && stageRect.width && stageRect.height) {
        const tl = s.camera.world({ x: hit.clientBox.left - stageRect.left, y: hit.clientBox.top - stageRect.top })
        const br = s.camera.world({
          x: hit.clientBox.left + hit.clientBox.width - stageRect.left,
          y: hit.clientBox.top + hit.clientBox.height - stageRect.top,
        })
        const pw = Math.max(1, br.x - tl.x)
        const ph = Math.max(1, br.y - tl.y)
        parentBox = { x: tl.x, y: tl.y, width: pw, height: ph }
        const rawScale = pw / hit.box.width
        if (Number.isFinite(rawScale) && rawScale > 0) {
          extractScale = clamp(rawScale, 0.08, 4)
        }
      }
    }
    const scaledBox = hit.box
      ? {
          x: 0,
          y: 0,
          width: Math.max(40, Math.round(hit.box.width * extractScale)),
          height: Math.max(28, Math.round(hit.box.height * extractScale)),
        }
      : null
    return { ...hit, parentBox, extractScale, scaledBox }
  }

  async function completeExtract(g) {
    const hasNodes = Boolean(g?.payload?.nodes?.length)
    const hasStrokes = Boolean(g?.payload?.strokes?.length)
    if ((!hasNodes && !hasStrokes) || signal.aborted) return
    const { sourceCanvasId, payload, to, copy } = g
    const selfPath = host.identity || null
    if (selfPath && (payload.nodes || []).some(n => isCanvas(n) && n.file === selfPath)) {
      error('不能将当前画布自身作为嵌套卡片拖出')
      return
    }
    const box = payload.box || bounds([...(payload.nodes || []), ...(payload.strokes || []).map(view.ink.bounds)])
    if (!box) return
    const scale = Number.isFinite(payload.extractScale) && payload.extractScale > 0 ? payload.extractScale : 1
    const targetBox = hasNodes
      ? (payload.scaledBox || {
          width: Math.max(40, Math.round(box.width * scale)),
          height: Math.max(28, Math.round(box.height * scale)),
        })
      : {
          width: box.width * scale,
          height: box.height * scale,
        }
    const idMap = new Map()
    const insertedNodes = (payload.nodes || []).map(n => {
      const nextId = uid()
      idMap.set(n.id, nextId)
      const scaled = scaleExtractedNode(n, box, scale, to.x, to.y, targetBox)
      scaled.id = nextId
      return scaled
    })
    const insertedStrokes = (payload.strokes || []).map(st => ({
      ...scaleStrokeToBox(st, box, scale, to.x, to.y, targetBox),
      id: uid(),
    }))
    const insertedEdges = (payload.edges || [])
      .filter(e => idMap.has(e.fromNode) && idMap.has(e.toNode))
      .map(e => ({ ...clone(e), id: uid(), fromNode: idMap.get(e.fromNode), toNode: idMap.get(e.toNode) }))
    const prev = snapshot()
    if (payload.drafts && Object.keys(payload.drafts).length) {
      const nextDrafts = new Map(s.drafts)
      for (const [file, text] of Object.entries(payload.drafts)) {
        if (!nextDrafts.has(file)) nextDrafts.set(file, text)
      }
      s.drafts = nextDrafts
    }
    const nextBoard = {
      ...s.board,
      ...(insertedNodes.length ? { nodes: [...s.nodes, ...insertedNodes] } : {}),
      ...(insertedEdges.length ? { edges: [...s.edges, ...insertedEdges] } : {}),
      ...(insertedStrokes.length ? { runeInk: [...s.strokes, ...insertedStrokes] } : {}),
    }
    const nestedMove = copy ? null : {
      direction: 'out',
      sourceCanvasId,
      sourceIds: [...(payload.sourceIds || [])],
      sourceStrokeIds: [...(payload.sourceStrokeIds || [])],
      nodes: clone(payload.nodes || []),
      edges: clone(payload.incidentEdges || payload.edges || []),
      strokes: clone(payload.strokes || []),
      drafts: clone(payload.drafts || {}),
    }
    s.board = nextBoard
    clear()
    for (const n of insertedNodes) s.selected.add(n.id)
    for (const st of insertedStrokes) s.selectedInk.add(st.id)
    commit(prev.board, prev.drafts, null, nestedMove)
    view.stage.focus?.({ preventScroll: true })
    const count = insertedNodes.length + insertedStrokes.length
    if (copy) {
      ui.notice(`已从子画布复制 ${count} 项内容到当前画布`)
      return
    }
    try {
      const res = await view.removeFromNested?.(sourceCanvasId, payload.sourceIds, payload.sourceStrokeIds)
      if (res?.ok && res.saved) {
        ui.notice(`已从子画布移出 ${count} 项内容到当前画布（已保存子画布，支持 Ctrl+Z 撤销恢复）`)
      } else if (res?.ok) {
        ui.notice(`已从子画布移出 ${count} 项内容（子画布尚未写入磁盘，支持 Ctrl+Z 撤销恢复）`)
      } else {
        if (past.length && past.at(-1).nestedMove === nestedMove) past.at(-1).nestedMove = null
        error(`已将内容放入当前画布，但更新子画布失败：${res?.reason || '未知原因'}`)
      }
    } catch (e) {
      if (past.length && past.at(-1).nestedMove === nestedMove) past.at(-1).nestedMove = null
      error(`已将内容放入当前画布，但保存子画布失败：${e?.message || e}`)
    }
  }

  function projectClient(clientX, clientY) {
    if (signal.aborted || isLoading() || s.locked) return null
    const rect = view.stage.getBoundingClientRect?.()
    if (!rect || !rect.width || !rect.height) return null
    const sw = s.w || rect.width
    const sh = s.h || rect.height
    const sx = (clientX - rect.left) * (sw / rect.width)
    const sy = (clientY - rect.top) * (sh / rect.height)
    const pxPerWorld = s.camera.z * (rect.width / sw)
    return { world: s.camera.world({ x: sx, y: sy }), pxPerWorld }
  }

  async function acceptInjected(payload) {
    if (signal.aborted || isLoading() || s.locked || s.saving || isRecording()) {
      return { ok: false, reason: '子画布当前正忙或正在保存' }
    }
    const incomingNodes = Array.isArray(payload?.nodes) ? payload.nodes : []
    const incomingStrokes = Array.isArray(payload?.strokes) ? payload.strokes : []
    if (!incomingNodes.length && !incomingStrokes.length) return { ok: false, reason: '没有可移入的内容' }
    const existingIds = new Set(s.nodes.map(n => n.id))
    const idMap = new Map()
    const insertedNodes = incomingNodes.map(raw => {
      let nextId = raw.id && !existingIds.has(raw.id) ? raw.id : uid()
      while (existingIds.has(nextId)) nextId = uid()
      existingIds.add(nextId)
      idMap.set(raw.id, nextId)
      return { ...clone(raw), id: nextId }
    })
    const existingEdgeIds = new Set(s.edges.map(e => e.id))
    const insertedEdges = (payload.edges || [])
      .filter(e => idMap.has(e.fromNode) && idMap.has(e.toNode))
      .map(e => {
        let eid = e.id && !existingEdgeIds.has(e.id) ? e.id : uid()
        while (existingEdgeIds.has(eid)) eid = uid()
        existingEdgeIds.add(eid)
        return { ...clone(e), id: eid, fromNode: idMap.get(e.fromNode), toNode: idMap.get(e.toNode) }
      })
    const existingStrokeIds = new Set(s.strokes.map(st => st.id))
    const insertedStrokes = incomingStrokes.map(raw => {
      let sid = raw.id && !existingStrokeIds.has(raw.id) ? raw.id : uid()
      while (existingStrokeIds.has(sid)) sid = uid()
      existingStrokeIds.add(sid)
      return { ...clone(raw), id: sid }
    })
    const prev = snapshot()
    if (payload.drafts && Object.keys(payload.drafts).length) {
      const nextDrafts = new Map(s.drafts)
      for (const [file, text] of Object.entries(payload.drafts)) {
        if (!nextDrafts.has(file)) nextDrafts.set(file, text)
      }
      s.drafts = nextDrafts
    }
    s.board = {
      ...s.board,
      ...(insertedNodes.length ? { nodes: [...s.nodes, ...insertedNodes] } : {}),
      ...(insertedEdges.length ? { edges: [...s.edges, ...insertedEdges] } : {}),
      ...(insertedStrokes.length ? { runeInk: [...s.strokes, ...insertedStrokes] } : {}),
    }
    clear()
    commit(prev.board, prev.drafts)
    const saved = await save(s.format, false, false)
    return {
      ok: true,
      saved: Boolean(saved),
      insertedIds: insertedNodes.map(n => n.id),
      insertedStrokeIds: insertedStrokes.map(st => st.id),
      nodes: clone(insertedNodes),
      edges: clone(insertedEdges),
      strokes: clone(insertedStrokes),
    }
  }

  function hitAtClient(clientX, clientY) {
    if (signal.aborted || isLoading() || s.locked) return null
    const rect = view.stage.getBoundingClientRect?.()
    if (!rect || !rect.width || !rect.height) return null
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null
    const sx = (clientX - rect.left) * ((s.w || rect.width) / rect.width)
    const sy = (clientY - rect.top) * ((s.h || rect.height) / rect.height)
    const world = s.camera.world({ x: sx, y: sy })
    const kx = rect.width / (s.w || rect.width)
    const ky = rect.height / (s.h || rect.height)
    const makeClientBox = box => box
      ? {
          left: rect.left + (box.x * s.camera.z + s.camera.x) * kx,
          top: rect.top + (box.y * s.camera.z + s.camera.y) * ky,
          width: Math.max(1, box.width * s.camera.z * kx),
          height: Math.max(1, box.height * s.camera.z * ky),
        }
      : null
    const hitStrokeId = view.ink.hit(s.strokes, world, 8 / s.camera.z, s.hiddenInk)
    if (hitStrokeId != null) {
      const stroke = s.strokes.find(st => st.id === hitStrokeId)
      if (stroke) {
        const stBox = view.ink.bounds(stroke)
        return {
          nodes: [],
          edges: [],
          incidentEdges: [],
          strokes: [clone(stroke)],
          sourceIds: [],
          sourceStrokeIds: [stroke.id],
          drafts: {},
          box: stBox,
          clientBox: makeClientBox(stBox),
          title: '手绘笔迹',
        }
      }
    }
    const hitNode = view.hit(world)
    if (!hitNode) return null
    const pickedIds = new Set([hitNode.id])
    const pickedStrokeIds = new Set()
    if (hitNode.type === 'group') {
      const collapsedSet = s.collapsed.get(hitNode.id)
      for (const item of s.nodes) {
        if (collapsedSet ? collapsedSet.has(item.id) : contains(hitNode, item)) pickedIds.add(item.id)
      }
      for (const st of s.strokes) {
        if (contains(hitNode, view.ink.bounds(st))) pickedStrokeIds.add(st.id)
      }
    }
    const pickedNodes = s.nodes.filter(n => pickedIds.has(n.id)).map(n => {
      const item = clone(n)
      if (item.type === 'file' && typeof item.file === 'string' && typeof host.resolveNodePath === 'function') {
        item.file = host.resolveNodePath(item.file) || item.file
      }
      return item
    })
    const pickedStrokes = s.strokes.filter(st => pickedStrokeIds.has(st.id)).map(clone)
    const pickedEdges = s.edges
      .filter(e => e.fromNode !== e.toNode && pickedIds.has(e.fromNode) && pickedIds.has(e.toNode))
      .map(clone)
    const incidentEdges = s.edges
      .filter(e => pickedIds.has(e.fromNode) || pickedIds.has(e.toNode))
      .map(clone)
    const pickedDrafts = {}
    for (const n of pickedNodes) {
      if (markdown(n) && s.drafts.has(n.file)) pickedDrafts[n.file] = s.drafts.get(n.file)
    }
    const rawTitle = hitNode.type === 'text'
      ? (hitNode.text || '').split(/\r?\n/).find(l => l.trim()) || '文本卡片'
      : hitNode.type === 'file'
        ? (hitNode.file || '').split('/').pop()
        : hitNode.type === 'link'
          ? (hitNode.url || '网页链接')
          : (hitNode.label || '分组')
    const pickedBox = bounds([...pickedNodes.map(n => n.id === hitNode.id ? s.display(hitNode) : n), ...pickedStrokes.map(view.ink.bounds)])
    return {
      nodes: pickedNodes,
      edges: pickedEdges,
      incidentEdges,
      strokes: pickedStrokes,
      sourceIds: [...pickedIds],
      sourceStrokeIds: [...pickedStrokeIds],
      drafts: pickedDrafts,
      box: bounds([...pickedNodes, ...pickedStrokes.map(view.ink.bounds)]),
      clientBox: makeClientBox(pickedBox),
      title: rawTitle.replace(/^#+\s*/, '').trim() || '卡片',
    }
  }

  async function removeExtracted(nodeIds, strokeIds) {
    if (signal.aborted || isLoading() || s.locked || s.saving || isRecording()) {
      return { ok: false, reason: '子画布当前正忙或正在保存' }
    }
    const removeSet = new Set(nodeIds || [])
    const removeStrokeSet = new Set(strokeIds || [])
    if (!removeSet.size && !removeStrokeSet.size) return { ok: false, reason: '没有可移除的内容' }
    const nextNodes = removeSet.size ? s.nodes.filter(n => !removeSet.has(n.id)) : s.nodes
    const nextStrokes = removeStrokeSet.size ? s.strokes.filter(st => !removeStrokeSet.has(st.id)) : s.strokes
    if (nextNodes.length === s.nodes.length && nextStrokes.length === s.strokes.length) {
      return { ok: false, reason: '子画布中未找到对应内容' }
    }
    const nextEdges = removeSet.size
      ? s.edges.filter(e => !removeSet.has(e.fromNode) && !removeSet.has(e.toNode))
      : s.edges
    const prev = s.board
    s.board = {
      ...s.board,
      ...(nextNodes !== s.nodes ? { nodes: nextNodes, edges: nextEdges } : {}),
      ...(nextStrokes !== s.strokes ? { runeInk: nextStrokes } : {}),
    }
    clear()
    commit(prev)
    const saved = await save(s.format, false, false)
    return { ok: true, saved: Boolean(saved) }
  }

  async function restoreExtracted(payload) {
    if (signal.aborted || isLoading() || s.locked || s.saving || isRecording()) {
      return { ok: false, reason: '子画布当前正忙或正在保存' }
    }
    const restoreNodes = Array.isArray(payload?.nodes) ? payload.nodes : []
    const restoreStrokes = Array.isArray(payload?.strokes) ? payload.strokes : []
    if (!restoreNodes.length && !restoreStrokes.length) return { ok: false, reason: '没有可恢复的内容' }
    const existingIds = new Set(s.nodes.map(n => n.id))
    const addingNodes = restoreNodes.filter(n => !existingIds.has(n.id)).map(clone)
    const existingStrokeIds = new Set(s.strokes.map(st => st.id))
    const addingStrokes = restoreStrokes.filter(st => !existingStrokeIds.has(st.id)).map(clone)
    if (!addingNodes.length && !addingStrokes.length) return { ok: true, saved: true }
    const existingEdges = new Set(s.edges.map(e => e.id))
    const addingEdges = (payload.edges || []).filter(e => !existingEdges.has(e.id)).map(clone)
    const prev = snapshot()
    if (payload.drafts && Object.keys(payload.drafts).length) {
      const nextDrafts = new Map(s.drafts)
      for (const [file, text] of Object.entries(payload.drafts)) {
        if (!nextDrafts.has(file)) nextDrafts.set(file, text)
      }
      s.drafts = nextDrafts
    }
    s.board = {
      ...s.board,
      ...(addingNodes.length ? { nodes: [...s.nodes, ...addingNodes] } : {}),
      ...(addingEdges.length ? { edges: [...s.edges, ...addingEdges] } : {}),
      ...(addingStrokes.length ? { runeInk: [...s.strokes, ...addingStrokes] } : {}),
    }
    clear()
    commit(prev.board, prev.drafts)
    const saved = await save(s.format, false, false)
    return { ok: true, saved: Boolean(saved) }
  }

  return {
    probeNestedDrop,
    probeNestedCard,
    completeInject,
    completeExtract,
    projectClient,
    acceptInjected,
    hitAtClient,
    removeExtracted,
    restoreExtracted,
  }
}
