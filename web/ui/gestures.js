import {anchor,bounds,clamp,dist,contains,gridTarget,guideIndex,marqueeHits,objectGuide,objectGuideSet,ports,rect,rectDistance,sides,uid,visualBounds} from './geometry.js'
import {createSpatialIndex} from './spatial-index.js'
import {transform} from '../ink.js'
import {delayCall,stopDelay} from '../timers.js'
import {detectMac,isMacContextClick,isMod} from '../input/modifiers.js'

export const brushes = ['pen','pencil','highlighter','eraser']
export const linearPrimitives = ['line','arrow','elbow-arrow','curve-arrow','polygon']
export const boxPrimitives = ['rectangle','rounded-rectangle','ellipse','diamond','triangle','parallelogram','hexagon','star','block-arrow','cloud','stickynote','text']
export const primitives = [...boxPrimitives,...linearPrimitives]
export function installGestures(s, view, api, signal) {
  const {stage,ink}=view
  const on=(name,f,opts={})=>stage.addEventListener(name,f,{signal,...opts})
  const cam=s.camera, touches=new Map()
  const external = new Map()
  const tapLimit=420
  let blankTap=null,edgeTap=null,guard=null,rightRelease=null
  let longPressTimer=null, menuPressTimer=null
  let multiTap=null, pinchCarry=null, activePenId=null, lastPenTime=-1e9
  let lastClient=null, lastMods={altKey:false,shiftKey:false,ctrlKey:false,metaKey:false}
  const doc=stage.ownerDocument
  const isMac=detectMac(doc?.defaultView)
  /** 返回该笔迹所属逻辑组合的全部笔迹 ID（未编组时返回自身单元素数组）。 */
  function inkGroupIds(strokeId) {
    if (strokeId == null) return []
    const hit = (s.strokes || []).find(st => st.id === strokeId)
    if (!hit?.groupId) return [strokeId]
    return s.strokes.filter(st => st.groupId === hit.groupId).map(st => st.id)
  }
  function collectDragInk() {
    const dragInk = new Set(s.selectedInk)
    const groups = (s.nodes || []).filter(n => n.type === 'group' && s.selected.has(n.id))
    if (groups.length) {
      for (const stroke of s.strokes || []) {
        if (groups.some(n => contains(n, ink.bounds(stroke)))) dragInk.add(stroke.id)
      }
    }
    return dragInk
  }
  /**
   * 节点/笔迹拖拽修饰键代数（8 种组合全覆盖，与 Rust 桌面端严格一致）：
   * - 无修饰键：常规移动（脑图模式默认携带下游子树）
   * - Shift：水平/垂直正交轴向锁定移动
   * - Alt（+ Shift）：原地拖拽复制（+ 正交锁定）
   * - Mod (Ctrl/⌘)：靠近自动连线（脑图模式改接父节点）
   * - Mod + Shift：断开既有连线（脑图模式脱离父节点）
   * - Mod + Alt（+ Shift）：进出子画布（+ 复制）+ 临时禁吸附 + 脑图仅单移父节点
   */
  function resolveMoveMode(mods) {
    const mod = isMod(mods, isMac)
    const alt = Boolean(mods?.altKey)
    const shift = Boolean(mods?.shiftKey)
    const nested = mod && alt
    const duplicate = !mod && alt
    const detach = mod && shift && !alt
    const autoLink = mod && !shift && !alt
    const axisLock = !mod && shift
    const bypassSnap = nested
    return { mod, alt, shift, nested, duplicate, detach, autoLink, axisLock, bypassSnap }
  }
  function buildCloneTemplate(g, memberSet, dragInkSet) {
    const baseNodes = g.before?.nodes || []
    const baseEdges = g.before?.edges || []
    const baseStrokes = g.before?.runeInk || []
    const idMap = new Map()
    const clonedNodes = []
    const nodeIndices = []
    for (const n of baseNodes) {
      if (!memberSet?.has(n.id)) continue
      const nextId = uid()
      idMap.set(n.id, nextId)
      const copy = structuredClone(n)
      copy.id = nextId
      nodeIndices.push(baseNodes.length + clonedNodes.length)
      clonedNodes.push(copy)
    }
    const clonedEdges = []
    for (const e of baseEdges) {
      const from = idMap.get(e.fromNode)
      const to = idMap.get(e.toNode)
      if (!from || !to || from === to) continue
      const copy = structuredClone(e)
      copy.id = uid()
      copy.fromNode = from
      copy.toNode = to
      clonedEdges.push(copy)
    }
    const groupMap = new Map()
    const clonedStrokes = []
    const strokeIndices = []
    const strokeIdMap = new Map()
    for (const st of baseStrokes) {
      if (!dragInkSet?.has(st.id)) continue
      const nextId = uid()
      strokeIdMap.set(st.id, nextId)
      const copy = structuredClone(st)
      copy.id = nextId
      if (copy.groupId) {
        let nextGroup = groupMap.get(copy.groupId)
        if (!nextGroup) {
          nextGroup = uid()
          groupMap.set(copy.groupId, nextGroup)
        }
        copy.groupId = nextGroup
      }
      strokeIndices.push(baseStrokes.length + clonedStrokes.length)
      clonedStrokes.push(copy)
    }
    const selectedNodeIds = [...s.selected].map(id => idMap.get(id)).filter(Boolean)
    const selectedStrokeIds = [...s.selectedInk].map(id => strokeIdMap.get(id)).filter(Boolean)
    return {
      nodes: [...baseNodes, ...clonedNodes],
      edges: [...baseEdges, ...clonedEdges],
      strokes: [...baseStrokes, ...clonedStrokes],
      nodeIndices,
      strokeIndices,
      selectedNodeIds: selectedNodeIds.length ? selectedNodeIds : [...idMap.values()],
      selectedStrokeIds: selectedStrokeIds.length ? selectedStrokeIds : [...strokeIdMap.values()],
    }
  }
  function buildMarqueeSpatial() {
    const nodeIndex = createSpatialIndex(512)
    const strokeIndex = createSpatialIndex(512)
    nodeIndex.build(s.nodes, n => (s.hidden.has(n.id) ? null : s.display(n)))
    strokeIndex.build(s.strokes, st => (st.hidden || s.hiddenInk?.has(st.id) ? null : ink.bounds(st)))
    return { nodeIndex, strokeIndex }
  }
  function updateMarquee(g, p, altKey) {
    g.marquee = rect(g.start, p)
    const mode = s.preferences?.marqueeMode || 'contain'
    const leftward = p.x < g.start.x
    const invert = Boolean(altKey)
    let hitIntersect = mode === 'intersect' || (mode === 'direction' && leftward)
    if (invert) hitIntersect = !hitIntersect
    g.marqueeIntersect = hitIntersect
    s.selected = new Set(g.old)
    s.selectedInk = new Set(g.oldInk)
    const spatial = g.marqueeSpatial ??= buildMarqueeSpatial()
    spatial.nodeIndex.queryRect(g.marquee, (idx, box) => {
      const n = s.nodes[idx]
      if (n && !s.hidden.has(n.id) && marqueeHits(g.marquee, box, mode, leftward, invert)) {
        s.selected.add(n.id)
      }
    })
    const hitGroups = new Set()
    spatial.strokeIndex.queryRect(g.marquee, (idx, box) => {
      const stroke = s.strokes[idx]
      if (stroke && !stroke.hidden && !s.hiddenInk?.has(stroke.id) && marqueeHits(g.marquee, box, mode, leftward, invert)) {
        s.selectedInk.add(stroke.id)
        if (stroke.groupId) hitGroups.add(stroke.groupId)
      }
    })
    if (hitGroups.size) {
      for (const stroke of s.strokes) {
        if (!stroke.hidden && !s.hiddenInk?.has(stroke.id) && stroke.groupId && hitGroups.has(stroke.groupId)) {
          s.selectedInk.add(stroke.id)
        }
      }
    }
  }
  function sameAltHover(a,b){
    if(a===b)return true
    if(!a||!b)return false
    return a.sourceCanvasId===b.sourceCanvasId&&a.hitId===b.hitId&&a.copy===b.copy&&
      Math.abs((a.parentBox?.x||0)-(b.parentBox?.x||0))<0.5&&
      Math.abs((a.parentBox?.y||0)-(b.parentBox?.y||0))<0.5&&
      Math.abs((a.parentBox?.width||0)-(b.parentBox?.width||0))<0.5&&
      Math.abs((a.parentBox?.height||0)-(b.parentBox?.height||0))<0.5
  }
  function expandSubtreeMembers(baseMembers) {
    if (!baseMembers?.size) return new Set()
    if (typeof api.subtreeIds === 'function') {
      const expanded = api.subtreeIds(baseMembers)
      if (expanded?.size) return expanded
    }
    const result = new Set(baseMembers)
    const queue = [...baseMembers]
    const byId = new Map((s.nodes || []).map(n => [n.id, n]))
    while (queue.length) {
      const id = queue.shift()
      for (const edge of s.edges || []) {
        if (edge.fromNode !== id || edge.toNode === id || result.has(edge.toNode)) continue
        const child = byId.get(edge.toNode)
        if (!child || child.type === 'group') continue
        result.add(edge.toNode)
        queue.push(edge.toNode)
      }
    }
    return result
  }
  function computeDetachEdges(board, movingSet, mindmapMode) {
    const out = new Set()
    if (!movingSet?.size) return out
    for (const edge of board?.edges || []) {
      if (edge.fromNode === edge.toNode) continue
      const fromIn = movingSet.has(edge.fromNode)
      const toIn = movingSet.has(edge.toNode)
      if (mindmapMode) {
        if (toIn && !fromIn) out.add(edge.id)
      } else if (fromIn !== toIn) {
        out.add(edge.id)
      }
    }
    return out
  }
  function nodeDisplayTitle(node) {
    if (!node) return '节点'
    const raw = typeof node.alias === 'string' && node.alias.trim()
      ? node.alias
      : node.type === 'text'
        ? (node.text || '')
        : node.type === 'file'
          ? (node.file || '').split('/').pop().replace(/\.md$/i, '')
          : node.type === 'link'
            ? (node.url || '')
            : (node.label || '分组')
    const line = raw.split(/\r?\n/).map(l => l.trim()).find(Boolean) || ''
    const clean = line.replace(/^#+\s*/, '').trim()
    return clean ? (clean.length > 16 ? clean.slice(0, 16) + '…' : clean) : '卡片'
  }
  function findDirectMindmapParentEdge(nodes, edges, nodeId) {
    const byId = new Map((nodes || []).map(n => [n.id, n]))
    for (const edge of edges || []) {
      if (!edge || edge.fromNode === edge.toNode || edge.toNode !== nodeId) continue
      const parent = byId.get(edge.fromNode)
      if (parent && parent.type !== 'group') return edge
    }
    return null
  }
  function isMindmapRoot(nodes, edges, nodeId) {
    return !findDirectMindmapParentEdge(nodes, edges, nodeId)
  }
  function horizontalSide(parentRect, childRect) {
    const pcx = parentRect.x + parentRect.width / 2
    const ccx = childRect.x + childRect.width / 2
    return ccx < pcx ? 'left' : 'right'
  }
  function oppositeHorizontal(side) {
    return side === 'left' ? 'right' : 'left'
  }
  function inheritedBiBranchSide(nodes, edges, targetId) {
    let cur = targetId
    const seen = new Set([cur])
    while (true) {
      const pe = findDirectMindmapParentEdge(nodes, edges, cur)
      if (!pe) return null
      if (pe.fromSide === 'left' || pe.fromSide === 'right') return pe.fromSide
      if (seen.has(pe.fromNode)) return null
      seen.add(pe.fromNode)
      cur = pe.fromNode
    }
  }
  function primaryMovingId(g, movingSet) {
    return (g.primaryId && movingSet.has(g.primaryId) ? g.primaryId : null) ||
      [...movingSet].find(id => {
        const node = (s.nodes || []).find(n => n.id === id)
        return node && node.type !== 'group'
      }) || [...movingSet][0]
  }
  function findMindmapFlipPreview(g, movingSet) {
    if (!movingSet?.size) return null
    const primaryId = primaryMovingId(g, movingSet)
    const primaryNode = (s.nodes || []).find(n => n.id === primaryId)
    if (!primaryNode || primaryNode.type === 'group' || s.hidden.has(primaryId)) return null
    const beforeNodes = g.before?.nodes || s.nodes || []
    const beforeEdges = g.before?.edges || []
    const parentEdge = findDirectMindmapParentEdge(beforeNodes, beforeEdges, primaryId)
    if (!parentEdge || movingSet.has(parentEdge.fromNode)) return null
    if (!isMindmapRoot(beforeNodes, beforeEdges, parentEdge.fromNode)) return null
    const parentNode = (s.nodes || []).find(n => n.id === parentEdge.fromNode)
    if (!parentNode || s.hidden.has(parentNode.id)) return null
    const beforeParent = beforeNodes.find(n => n.id === parentEdge.fromNode) || parentNode
    const beforeChild = beforeNodes.find(n => n.id === primaryId) || primaryNode
    const oldSide = (parentEdge.fromSide === 'left' || parentEdge.fromSide === 'right')
      ? parentEdge.fromSide
      : horizontalSide(s.display(beforeParent), s.display(beforeChild))
    const newSide = horizontalSide(s.display(parentNode), s.display(primaryNode))
    if (newSide === oldSide) return null
    return {
      parentId: parentEdge.fromNode,
      movingId: primaryId,
      edgeId: parentEdge.id,
      fromSide: newSide,
      toSide: oppositeHorizontal(newSide),
    }
  }
  function findAutoLinkTarget(g, movingSet, mindmapMode) {
    if (!movingSet?.size) return null
    const primaryId = primaryMovingId(g, movingSet)
    const primaryNode = (s.nodes || []).find(n => n.id === primaryId)
    if (!primaryNode || s.hidden.has(primaryId)) return null
    const primaryRect = s.display(primaryNode)
    const biMode = Boolean(mindmapMode && api.mindmapDirection?.() === 'BI')
    const beforeNodes = g.before?.nodes || s.nodes || []
    const beforeEdges = g.before?.edges || []
    const excluded = new Set(movingSet)
    if (mindmapMode) {
      for (const id of expandSubtreeMembers(new Set([primaryId]))) excluded.add(id)
    }
    const alreadyLinked = new Set()
    const replaceEdgeIds = new Set()
    let parentEdge = null
    for (const edge of beforeEdges) {
      if (edge.fromNode === edge.toNode) continue
      if (mindmapMode) {
        if (edge.toNode === primaryId && !movingSet.has(edge.fromNode)) {
          if (!parentEdge) parentEdge = edge
          replaceEdgeIds.add(edge.id)
          let allowSwitchSide = false
          if (biMode && isMindmapRoot(beforeNodes, beforeEdges, edge.fromNode)) {
            const pNode = (s.nodes || []).find(n => n.id === edge.fromNode)
            if (pNode) {
              const beforeP = beforeNodes.find(n => n.id === edge.fromNode) || pNode
              const beforeC = beforeNodes.find(n => n.id === primaryId) || primaryNode
              const curSide = (edge.fromSide === 'left' || edge.fromSide === 'right')
                ? edge.fromSide
                : horizontalSide(s.display(beforeP), s.display(beforeC))
              const nextSide = horizontalSide(s.display(pNode), primaryRect)
              allowSwitchSide = nextSide !== curSide
            }
          }
          if (!allowSwitchSide) alreadyLinked.add(edge.fromNode)
        }
      } else if (edge.fromNode === primaryId) {
        alreadyLinked.add(edge.toNode)
      } else if (edge.toNode === primaryId) {
        alreadyLinked.add(edge.fromNode)
      }
    }
    const maxDist = 140 / cam.z
    let best = null
    for (let i = (s.nodes || []).length - 1; i >= 0; i--) {
      const candidate = s.nodes[i]
      if (!candidate || excluded.has(candidate.id) || alreadyLinked.has(candidate.id) || s.hidden.has(candidate.id)) continue
      const r = s.display(candidate)
      if (!inView(r, 160)) continue
      if (candidate.type === 'group' && !s.collapsed.has(candidate.id) && contains(r, primaryRect)) continue
      const gap = rectDistance(r, primaryRect)
      if (gap > maxDist) continue
      if (!best || gap < best.gap) best = { candidate, rect: r, gap }
    }
    if (!best) return null
    let pair
    if (biMode) {
      const side = inheritedBiBranchSide(beforeNodes, beforeEdges, best.candidate.id)
        ?? horizontalSide(best.rect, primaryRect)
      pair = [side, oppositeHorizontal(side)]
    } else {
      pair = ports(best.rect, primaryRect)
    }
    if (!pair) return null
    return {
      targetId: best.candidate.id,
      targetRect: best.rect,
      movingId: primaryId,
      fromSide: pair[0],
      toSide: pair[1],
      title: nodeDisplayTitle(best.candidate),
      replaceEdgeIds: mindmapMode ? replaceEdgeIds : new Set(),
      switchSide: Boolean(biMode && parentEdge && best.candidate.id === parentEdge.fromNode),
    }
  }
  function updateMoveLinkModes(g, mods) {
    if (g.kind !== 'move' || !g.moved || !g.members?.size) {
      g.detachEdges = null
      g.autoLink = null
      g.detachMindmap = false
      g.mindmapFlip = null
      return
    }
    const mode = resolveMoveMode(mods)
    const mmOn = Boolean(api.mindmapEnabled?.())
    const activeMembers = g.activeMembers || g.members
    if (mode.autoLink) {
      g.detachEdges = null
      g.detachMindmap = false
      g.mindmapFlip = null
      g.autoLink = findAutoLinkTarget(g, activeMembers, mmOn)
    } else if (mode.detach) {
      g.autoLink = null
      g.mindmapFlip = null
      g.detachMindmap = mmOn
      const detach = computeDetachEdges(g.before, activeMembers, mmOn)
      g.detachEdges = detach.size ? detach : null
    } else {
      g.detachEdges = null
      g.detachMindmap = false
      g.autoLink = null
      g.mindmapFlip = (!mode.duplicate && !g.dropTarget && mmOn && api.mindmapDirection?.() === 'BI')
        ? findMindmapFlipPreview(g, activeMembers)
        : null
    }
  }
  function updateHovered(e) {
    if (e.pointerType === 'touch') return
    let next = null
    if (!s.gesture && s.active == null && !s.locked && !s.space && s.tool === 'select' && !s.polyline) {
      const portOwner = e.target?.dataset?.port
      if (portOwner && !s.hidden.has(portOwner)) {
        next = portOwner
      } else {
        const p = cam.world(screen(e))
        const hitNode = view.hit(p)
        if (hitNode && !s.hidden.has(hitNode.id)) {
          next = hitNode.id
        } else if (s.hovered && !s.hidden.has(s.hovered)) {
          const prevNode = (s.nodes || []).find(n => n.id === s.hovered)
          if (prevNode) {
            const r = s.display(prevNode)
            const pad = 12 / cam.z
            const padded = { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 }
            if (contains(padded, p)) next = s.hovered
          }
        }
      }
    }
    if (s.hovered !== next) {
      s.hovered = next
      api.repaint(false)
    }
  }
  function syncAltHover(mods = lastMods, fromKeyboard = true) {
    lastMods = {
      altKey: Boolean(mods?.altKey),
      shiftKey: Boolean(mods?.shiftKey),
      ctrlKey: Boolean(mods?.ctrlKey),
      metaKey: Boolean(mods?.metaKey),
    }
    const nextModHeld = Boolean(lastMods.altKey || lastMods.shiftKey || lastMods.ctrlKey || lastMods.metaKey)
    if (Boolean(s.modHeld) !== nextModHeld) {
      s.modHeld = nextModHeld
      if (!s.gesture) view.cursor?.()
    }
    const nestedMod = isMod(lastMods, isMac) && lastMods.altKey
    if (fromKeyboard && s.gesture?.kind === 'move' && s.gesture.moved && (s.gesture.members?.size || s.gesture.dragInk?.size) && lastClient) {
      const p = cam.world(screen(lastClient))
      const synthetic = { ...lastMods, clientX: lastClient.clientX, clientY: lastClient.clientY }
      sizeOrMove(s.gesture, p, synthetic)
      const nextDrop = nestedMod
        ? (api.probeNestedDrop?.(p, lastClient.clientX, lastClient.clientY, s.gesture.members, s.gesture.dragInk, lastMods.shiftKey) ?? null)
        : null
      s.gesture.dropTarget = nextDrop
      updateMoveLinkModes(s.gesture, lastMods)
      api.repaint(true)
    } else if (fromKeyboard && s.gesture?.kind === 'marquee' && s.gesture.moved && lastClient) {
      const p = cam.world(screen(lastClient))
      updateMarquee(s.gesture, p, lastMods.altKey)
      api.repaint(true)
    } else if (s.gesture?.kind === 'extract' && Boolean(s.gesture.copy) !== lastMods.shiftKey) {
      s.gesture.copy = lastMods.shiftKey
      api.repaint(false)
    }
    let next = null
    if (lastClient && nestedMod &&
        !s.gesture && s.active == null && !s.locked && !s.space && s.tool === 'select') {
      const p = cam.world(screen(lastClient))
      if (ink.hit(s.strokes, p, 5 / cam.z, s.hiddenInk) == null) {
        const node = view.hit(p)
        if (node) {
          const hit = api.probeNestedCard?.(node.id, lastClient.clientX, lastClient.clientY)
          if (hit?.parentBox) {
            next = {
              sourceCanvasId: node.id,
              hitId: hit.sourceIds?.[0] ?? hit.sourceStrokeIds?.[0] ?? null,
              parentBox: hit.parentBox,
              title: hit.title,
              count: (hit.nodes?.length || 0) + (hit.strokes?.length || 0) || 1,
              copy: lastMods.shiftKey,
            }
          }
        }
      }
    }
    if (!sameAltHover(s.altHover, next)) {
      s.altHover = next
      api.repaint(false)
    }
  }
  function clearPressTimers(){
    stopDelay(doc,longPressTimer); longPressTimer=null
    stopDelay(doc,menuPressTimer); menuPressTimer=null
    api.touchFeedback?.(null,'clear')
  }
  function triggerHaptic(){
    try{doc?.defaultView?.navigator?.vibrate?.(12)}catch{ /* 忽略不支持震动的宿主 */ }
  }
  function release(pointerId){
    external.get(pointerId)?.abort()
    external.delete(pointerId)
  }
  // Electron 在标签页移动或窗口失焦时，可能已经释放了按下事件的指针。
  // 仅在未能捕获时监听当前宿主文档，避免不同视图间重复投递。
  function capture(e){
    const id=e.pointerId
    release(id)
    if(stage.setPointerCapture) {
      try{stage.setPointerCapture(id);return}
      catch(error){if(!['NotFoundError','InvalidStateError'].includes(error.name))throw error}
    }
    const doc=stage.ownerDocument
    if(!doc)return
    const lifetime=new doc.defaultView.AbortController()
    external.set(id,lifetime)
    for(const [type,callback] of [['pointermove',move],['pointerup',up],['pointercancel',abort]]) {
      doc.addEventListener(type,event=>{
        if(event.pointerId===id&&!stage.contains(event.target))callback(event)
      },{signal:lifetime.signal,capture:true})
    }
  }
  signal.addEventListener('abort',()=>{
    clearPressTimers()
    for(const id of external.keys())release(id)
  },{once:true})
  const screen=e=>{
    const r=stage.getBoundingClientRect()
    return {x:e.clientX-r.left,y:e.clientY-r.top}
  }
  const plain=e=>s.tool==='select'&&!s.locked&&!s.space&&e.isPrimary!==false&&
    (e.button??0)===0&&!e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey
  const atRest=()=>!cam.vx&&!cam.vy&&!cam.speed&&(!cam.anchor||cam.target===cam.z)
  const interactive=el=>{
    if(el?.isContentEditable)return true
    const match=el?.closest?.('input,textarea,[contenteditable]:not([contenteditable="false"]),[data-interactive]')
    if(!match)return false
    if(match.classList?.contains?.('rc-md-box')&&!match.closest?.('.rc-note[contenteditable]')&&
      stage.classList?.contains?.('rc-multi-selected')&&match.closest?.('.rc-node')?.classList?.contains?.('rc-selected')){
      return false
    }
    return true
  }
  const control=el=>interactive(el)||el?.closest?.('[data-fold],[data-card-fold],[data-mm-collapse],[data-port],[data-resize],[data-ink-resize],[data-vertex-index],[data-midpoint-index]')
  const nearby=(tap,here,time)=>tap&&time>=tap.time&&time-tap.time<=tapLimit&&
    dist(tap.here,here)<=(tap.type==='touch'?18:6)
  function releaseBlank(g,e,here) {
    const prior=blankTap
    blankTap=null
    if(!g.blank||g.moved||!plain(e)||!atRest()||touches.size||g.before!==s.board||
      e.timeStamp<g.time||e.timeStamp-g.time>tapLimit||here.x<0||here.y<0||here.x>=s.w||here.y>=s.h)return false
    // 捕获指针后 pointerup 的 target 可能始终为画布，松手时重新检查真实落点。
    const under=stage.ownerDocument?.elementFromPoint?.(e.clientX,e.clientY)??e.target
    if((stage.contains&&!stage.contains(under))||control(under)||under?.closest?.('[data-edge],.rc-node')||
      view.hit(g.to)||ink.hit(s.strokes,g.to,5/cam.z)!=null)return false
    const type=e.pointerType||'mouse'
    if(nearby(prior,here,e.timeStamp)&&prior.type===type&&prior.time<=g.time&&
      prior.x===cam.x&&prior.y===cam.y&&prior.z===cam.z)return true
    blankTap={here,time:e.timeStamp,type,x:cam.x,y:cam.y,z:cam.z}
    return false
  }
  function sample(e){
    const point=cam.world(screen(e))
    point.time=e.timeStamp/1000
    if(e.pointerType==='pen' && e.pressure>0)point.pressure=e.pressure
    return point
  }
  function pinch(){
    const [a,b]=touches.values()
    return {center:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},span:Math.max(1,dist(a,b))}
  }
  const zoomAnchor=p=>s.preferences?.zoomToPointer===false?{x:s.w/2,y:s.h/2}:p
  function inView(r,margin) {
    if(!s.w||!s.h)return true
    const x=r.x*cam.z+cam.x,y=r.y*cam.z+cam.y
    return x<=s.w+margin&&y<=s.h+margin&&x+r.width*cam.z>=-margin&&y+r.height*cam.z>=-margin
  }
  // 连线拖拽中相机保持不变，只在开始时分桶，后续只查询指针周围九格。
  function indexPorts(g) {
    const bins=new Map(),size=80/cam.z
    for(const n of s.nodes){
      if(s.hidden.has(n.id))continue
      const r=s.display(n)
      if(n.id===g.fixed){g.fixedBox=r;continue}
      if(!inView(r,80))continue
      for(const side of sides){
        const point=anchor(r,side)
        const key=Math.floor(point.x/size)+','+Math.floor(point.y/size)
        if(!bins.has(key))bins.set(key,[])
        bins.get(key).push({id:n.id,side,point})
      }
    }
    return {bins,size}
  }
  function updateWire(g,p,e,releasing) {
    // 每次指针移动和松手都按当前位置重算，快速拖回时清掉旧目标。
    g.magnet=undefined
    g.suppressPreview=true
    if(!g.moved)return
    const {bins,size}=g.portIndex??=indexPorts(g)
    const cx=Math.floor(p.x/size),cy=Math.floor(p.y/size)
    let limit=(e.altKey||s.preferences?.snapPorts===false?5:17)/cam.z
    g.nearby=new Set([g.fixed])
    for(let x=cx-1;x<=cx+1;x++)for(let y=cy-1;y<=cy+1;y++){
      const cells=bins.get(x+','+y)
      if(!cells)continue
      for(const {id,side,point} of cells){
        g.nearby.add(id)
        const gap=dist(point,p)
        if(gap<=limit){limit=gap;g.magnet={id,side}}
      }
    }
    const fixed=g.fixedBox
    if(!fixed){g.magnet=undefined;return}
    const overFixed=contains(fixed,p)||sides.some(side=>dist(anchor(fixed,side),p)<=17/cam.z)
    // 精准拖到节点本体也允许连接。固定端所在的展开组需要明确命中端口，
    // 避免把在组内空白处松开的动作误判为连向父组。
    if(releasing&&!g.magnet){
      const target=view.hit(p,true)
      if(target&&target.id!==g.fixed&&!s.hidden.has(target.id)&&
        !(target.type==='group'&&!s.collapsed.has(target.id)&&contains(target,fixed))){
        const r=s.display(target)
        const dx=(p.x-r.x)/Math.max(1,r.width)-.5,dy=(p.y-r.y)/Math.max(1,r.height)-.5
        let side
        if(Math.max(Math.abs(dx),Math.abs(dy))<.08)side=ports(fixed,r)[1]
        else if(Math.abs(dx)>Math.abs(dy))side=dx<0?'left':'right'
        else side=dy<0?'top':'bottom'
        g.magnet={id:target.id,side}
      }
    }
    g.suppressPreview=overFixed&&!g.magnet
  }
  function wire(g,el,e) {
    const {port:id,side,rewire}=el.dataset
    g.suppressPreview=true
    let edge, end=el.dataset.end
    if(rewire!=null)edge=s.edges.find(b=>b.id===rewire)
    else if(e.shiftKey) {
      edge=s.edges.find(b=>{
        const c=view.getCurve(b)
        if(b.fromNode===id&&c?.start===side){end='from';return true}
        if(b.toNode===id&&c?.end===side){end='to';return true}
        return false
      })
    }
    const c=edge&&view.getCurve(edge)
    if(rewire!=null&&!c){g.kind='noop';return}
    if(edge&&c) {
      const fixed=end==='from'?edge.toNode:edge.fromNode
      return Object.assign(g,{kind:'wire',edge,end,fixed:s.hidden.get(fixed)??fixed,side:end==='from'?c.end:c.start})
    }
    return Object.assign(g,{kind:'wire',end:'to',fixed:id,side})
  }
  function snapCoord(value, altKey) {
    return Math.round(altKey ? value : (gridTarget(value, s.preferences, cam.z) ?? value))
  }
  function snapPoint(world, e, origin = null) {
    let x = snapCoord(world.x, e?.altKey)
    let y = snapCoord(world.y, e?.altKey)
    if (e?.shiftKey && origin) {
      const dx = x - origin[0], dy = y - origin[1]
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
      const len = Math.hypot(dx, dy)
      x = Math.round(origin[0] + len * Math.cos(angle))
      y = Math.round(origin[1] + len * Math.sin(angle))
    }
    return [x, y]
  }
  function elbowStep(prev, next) {
    const dx = next[0] - prev[0], dy = next[1] - prev[1]
    if (Math.abs(dx) < 1e-3 || Math.abs(dy) < 1e-3) return [next]
    // 保持直角折线：优先沿主轴方向先走再转折。
    return Math.abs(dx) >= Math.abs(dy)
      ? [[next[0], prev[1]], next]
      : [[prev[0], next[1]], next]
  }
  function updatePolylineCursor(world, e) {
    const poly = s.polyline
    if (!poly) return
    const last = poly.points.at(-1)
    let pt = snapPoint(world, e, last)
    poly.snapClose = false
    const closable = poly.tool === 'line' || poly.tool === 'polygon'
    if (closable && poly.points.length >= 3) {
      const start = poly.points[0]
      if (Math.hypot(pt[0] - start[0], pt[1] - start[1]) * cam.z <= 14) {
        pt = [start[0], start[1]]
        poly.snapClose = true
      }
    }
    poly.cursor = pt
  }
  function finishPolyline(forceClose = false) {
    const poly = s.polyline
    if (!poly) return false
    s.polyline = null
    const pts = poly.points
    if (pts.length < 2) {
      api.repaint()
      return false
    }
    const closed = poly.tool === 'polygon' || (poly.tool === 'line' && forceClose && pts.length >= 3)
    const before = s.board
    const node = api.makePolyline
      ? api.makePolyline(poly.key, poly.tool, pts, {
          closed,
          elbowed: poly.tool === 'elbow-arrow',
          curved: poly.tool === 'curve-arrow',
        })
      : api.makeShape(poly.key, pts[0][0], pts[0][1], pts.at(-1)[0] - pts[0][0], pts.at(-1)[1] - pts[0][1])
    s.board = { ...before, nodes: [...(before.nodes || []), node] }
    api.clear()
    s.selected.add(node.id)
    s.tool = 'select'
    api.commit(before)
    api.repaint()
    return true
  }
  function cancelPolyline() {
    if (!s.polyline) return false
    s.polyline = null
    api.repaint()
    return true
  }
  function undoPolylinePoint() {
    const poly = s.polyline
    if (!poly) return false
    if (poly.points.length <= 1) return cancelPolyline()
    poly.points.pop()
    poly.snapClose = false
    api.repaint()
    return true
  }
  function cancel(keepTouches=false){
    clearPressTimers()
    blankTap=null
    guard=null
    pinchCarry=null
    if(!keepTouches){
      touches.clear()
      multiTap=null
      for(const id of external.keys())release(id)
    }
    const g=s.gesture
    if(!g)return
    if(g.right)rightRelease={here:g.previous,origin:g.origin,time:g.time}
    if(g.before)s.board=g.before
    if(g.kind==='draw')ink.cancel()
    s.gesture=null
    api.repaint()
  }
  on('pointerdown',e=>{
    guard=null
    // macOS 上 Control+左键单击用于唤起系统右键菜单，画布必须放行，不启动任何手势或改动选区。
    if(isMacContextClick(e,isMac)){
      blankTap=null
      return
    }
    const pType=e.pointerType||'mouse'
    if(pType==='pen'){
      activePenId=e.pointerId
      lastPenTime=e.timeStamp
    }else if(pType==='touch'){
      // 手写笔书写期间及落笔后 450ms 内屏蔽手掌触控防误触。
      if(activePenId!=null||e.timeStamp-lastPenTime<450)return
    }
    const nextTouchMode=pType==='touch'
    if(Boolean(s.touchMode)!==nextTouchMode){
      s.touchMode=nextTouchMode
      api.repaint(false)
    }
    const mmBtn=e.target?.closest?.('[data-mm-collapse]')
    if(mmBtn&&e.button===0&&!s.locked){
      e.preventDefault();e.stopPropagation?.()
      blankTap=null
      stage.focus({preventScroll:true})
      view.blur()
      api.hideMenu()
      api.toggleMindmapCollapse?.(mmBtn.dataset.mmCollapse)
      return
    }
    const cardFoldBtn=e.target?.closest?.('[data-card-fold]')
    if(cardFoldBtn&&e.button===0&&!s.locked){
      e.preventDefault();e.stopPropagation?.()
      blankTap=null
      guard={here:screen(e),time:e.timeStamp,type:pType}
      stage.focus({preventScroll:true})
      view.blur()
      api.hideMenu()
      api.toggleCardFold?.(cardFoldBtn.dataset.cardFold)
      return
    }
    const foldBtn=e.target?.closest?.('[data-fold]')
    if(foldBtn&&e.button===0&&!s.locked){
      e.preventDefault();e.stopPropagation?.()
      blankTap=null
      guard={here:screen(e),time:e.timeStamp,type:pType}
      stage.focus({preventScroll:true})
      view.blur()
      api.hideMenu()
      api.fold(foldBtn.dataset.fold)
      return
    }
    if(interactive(e.target)||s.locked||s.gesture&&pType!=='touch'){
      blankTap=null
      if(s.gesture)s.gesture.blank=false
      return
    }
    const mayTap=plain(e)&&atRest()&&!s.gesture&&!touches.size
    const here=screen(e), at=cam.world(here)
    e.preventDefault()
    stage.focus({preventScroll:true})
    view.blur()
    api.hideMenu()
    cam.stop()
    capture(e)
    if(pType==='touch'){
      touches.set(e.pointerId,{x:here.x,y:here.y,startX:here.x,startY:here.y,startTime:e.timeStamp})
      if(touches.size===1){
        multiTap={peak:1,startTime:e.timeStamp,moved:false,canceled:false}
      }else if(multiTap){
        multiTap.peak=Math.max(multiTap.peak,touches.size)
        if(e.timeStamp-multiTap.startTime>260)multiTap.canceled=true
      }
      if(touches.size>=2) {
        cancel(true)
        const p=pinch()
        s.gesture={kind:'pinch',...p,time:e.timeStamp,vx:0,vy:0,moved:false}
        return
      }
    }
    // 若正处于逐点折线绘制会话中：左键加点或闭合/结束，右键立即提交，中键/空格允许平移。
    if(s.polyline && !s.space && e.button!==1){
      if(e.button===2){
        finishPolyline(false)
        rightRelease={here,origin:here,time:e.timeStamp}
        return
      }
      if(e.button===0){
        updatePolylineCursor(at,e)
        const poly=s.polyline
        const last=poly.points.at(-1)
        const sameAsLast=Math.hypot(poly.cursor[0]-last[0],poly.cursor[1]-last[1])*cam.z<=6
        const fastDouble=e.timeStamp-poly.lastClickTime<=350&&dist(here,poly.lastClickScreen)<=8
        if(poly.snapClose){
          finishPolyline(true)
          return
        }
        if((sameAsLast||fastDouble)&&poly.points.length>=2){
          finishPolyline(false)
          return
        }
        if(!sameAsLast){
          if(poly.tool==='elbow-arrow'){
            for(const step of elbowStep(last,poly.cursor))poly.points.push(step)
          }else{
            poly.points.push(poly.cursor)
          }
        }
        poly.lastClickTime=e.timeStamp
        poly.lastClickScreen=here
        api.repaint()
        return
      }
    }
    const isTouch=pType==='touch'
    const g={id:e.pointerId,origin:here,start:at,to:at,previous:here,time:e.timeStamp,before:s.board,pointerType:pType,clientX:e.clientX,clientY:e.clientY}
    s.gesture=g
    if(s.space||s.tool==='hand'||e.button===1||e.button===2) {
      g.kind='pan'
      if(s.space)s.spacePanned=true
      if(e.button===2)g.right=e
    } else if(s.tool==='eraser'||e.button===5) {
      g.kind='erase';api.clear()
      const next=ink.erase(s.strokes,at,Math.max(s.width/2,(isTouch?10:4)/cam.z),e.shiftKey)
      if(next!==s.strokes)s.board={...s.board,runeInk:next}
    } else if(brushes.includes(s.tool)){
      g.kind='draw';api.clear()
      ink.begin({brush:s.tool,color:s.color,width:s.width,opacity:s.opacity},sample(e))
    } else if(primitives.includes(s.tool)){
      g.kind='shape';api.clear();g.key=uid()
    } else if(e.target.dataset.vertexIndex!=null) {
      const nodeId=e.target.dataset.vertexNode
      const index=Number(e.target.dataset.vertexIndex)
      const info=api.getShapePoints?.(nodeId)
      if(info&&Number.isInteger(index)&&index>=0&&index<info.points.length){
        Object.assign(g,{kind:'vertex',nodeId,index,points:info.points.map(pt=>[...pt]),closed:info.closed})
      }else g.kind='noop'
    } else if(e.target.dataset.midpointIndex!=null) {
      const nodeId=e.target.dataset.midpointNode
      const after=Number(e.target.dataset.midpointIndex)
      const info=api.getShapePoints?.(nodeId)
      if(info&&Number.isInteger(after)&&after>=0&&after<info.points.length){
        const pts=info.points.map(pt=>[...pt])
        const a=pts[after], b=pts[(after+1)%pts.length]
        const inserted=[(a[0]+b[0])/2,(a[1]+b[1])/2]
        pts.splice(after+1,0,inserted)
        Object.assign(g,{kind:'vertex',nodeId,index:after+1,points:pts,closed:info.closed,inserted:true})
        api.applyShapePoints?.(nodeId,pts,info.closed)
      }else g.kind='noop'
    } else if(e.target.dataset.port!=null) wire(g,e.target,e)
    else if(e.target.dataset.resize!=null) {
      g.kind='resize';g.key=e.target.dataset.resize
      g.resizeDir=e.target.dataset.resizeDir||'se'
      g.initial=s.nodes.find(n=>n.id===g.key)
    } else if(e.target.dataset.inkResize!=null) {
      g.kind='ink-size'
    } else if(e.target.closest('[data-edge]')) {
      const edgeId=e.target.closest('[data-edge]').dataset.edge
      if(s.colorBrush&&s.tool==='select'&&e.button===0){
        api.brushTarget?.(null,edgeId)
        g.kind='edge'
        g.edgeId=edgeId
        g.brushed=true
      }else{
        api.clear();s.edge=edgeId
        g.kind='edge'
        g.edgeId=edgeId
        if(isTouch){
          longPressTimer=delayCall(doc,()=>{
            if(s.gesture!==g||g.moved||touches.size>1)return
            triggerHaptic()
            clearPressTimers()
            s.gesture=null
            api.context?.({clientX:g.clientX,clientY:g.clientY,target:e.target},g.start)
          },460)
        }
      }
    } else {
      edgeTap=null
      const st=ink.hit(s.strokes,at,(isTouch?12:5)/cam.z,s.hiddenInk)
      const node=st==null?view.hit(at):null
      const id=st??node?.id, selection=st==null?s.selected:s.selectedInk
      const hitInkIds=st!=null?inkGroupIds(st):[]
      const mod=isMod(e,isMac)
      const nestedMod=mod&&e.altKey
      s.edge=null
      if(nestedMod&&e.button===0&&s.tool==='select'&&!s.space&&st==null&&node){
        const extracted=api.probeNestedCard?.(node.id,e.clientX,e.clientY)
        if(extracted){
          s.altHover=null
          Object.assign(g,{
            kind:'extract',
            sourceCanvasId:node.id,
            sourceRect:s.display(node),
            payload:extracted,
            copy:Boolean(e.shiftKey),
            outside:false,
          })
        }else{
          if(!e.shiftKey&&!selection.has(id))api.clear()
          selection.add(id)
          g.kind='move'
          g.primaryId=id
          g.members=api.members()
          g.dragInk=collectDragInk()
        }
      } else if(id!=null&&st==null&&node&&s.colorBrush&&s.tool==='select'&&e.button===0){
        api.brushTarget?.(node,null)
        g.kind='brush-node'
      } else if(id!=null&&isTouch&&!selection.has(id)){
        // 移动端防误拖策略：未选中卡片快速划过=平移画布；短按=选中；长按 260ms 武装后可拖动（子画布内卡牌支持直接拖出）；持续长按 540ms 出上下文菜单。
        Object.assign(g,{kind:'touch-node',targetId:id,targetNode:node,targetStroke:st,armed:false,extracted:null,targetEl:e.target})
        longPressTimer=delayCall(doc,()=>{
          if(s.gesture!==g||g.moved||touches.size>1)return
          g.armed=true
          triggerHaptic()
          api.touchFeedback?.(g.origin,'armed')
          const extracted=st==null&&node?api.probeNestedCard?.(node.id,g.clientX,g.clientY):null
          if(extracted){
            g.extracted=extracted
          }else{
            api.clear()
            if(st!=null)for(const gid of inkGroupIds(st))s.selectedInk.add(gid)
            else selection.add(id)
            api.repaint()
          }
          menuPressTimer=delayCall(doc,()=>{
            if(s.gesture!==g||g.moved||touches.size>1)return
            clearPressTimers()
            s.gesture=null
            api.context?.({clientX:g.clientX,clientY:g.clientY,target:g.targetEl},g.start)
          },280)
        },260)
      } else if(id!=null){
        const altCloneStart=Boolean(e.altKey&&!mod)
        const multi=Boolean(!e.altKey&&(e.shiftKey||mod))
        const alreadySelected=st!=null?hitInkIds.every(k=>s.selectedInk.has(k)):selection.has(id)
        const wasSoleSelected=st==null&&node!=null&&s.selected.size===1&&s.selected.has(id)&&s.selectedInk.size===0&&s.edge==null
        if(!multi&&!alreadySelected)api.clear()
        if(multi&&alreadySelected&&!altCloneStart) {
          // 延后到松手未发生拖动时再反选，确保已选节点同样可直接 Shift 正交拖动、Mod 拖动自动连线或 Mod+Shift 断线。
          g.toggleOnClick={id,ids:st!=null?hitInkIds:[id],isInk:st!=null}
        } else if(st!=null) {
          for(const gid of hitInkIds)s.selectedInk.add(gid)
        } else {
          selection.add(id)
        }
        g.kind='move'
        g.primaryId=st==null?id:null
        g.editOnTap=Boolean(wasSoleSelected&&plain(e)&&!g.toggleOnClick&&api.canSingleClickEdit?.(node,e))
        g.tapNode=g.editOnTap?node:null
        g.members=api.members()
        g.dragInk=collectDragInk()
        if(isTouch){
          const extracted=st==null&&node?api.probeNestedCard?.(node.id,g.clientX,g.clientY):null
          longPressTimer=delayCall(doc,()=>{
            if(s.gesture!==g||g.moved||touches.size>1)return
            triggerHaptic()
            if(extracted){
              api.touchFeedback?.(g.origin,'armed')
              g.pendingExtract=extracted
              menuPressTimer=delayCall(doc,()=>{
                if(s.gesture!==g||g.moved||touches.size>1)return
                clearPressTimers()
                s.gesture=null
                api.context?.({clientX:g.clientX,clientY:g.clientY,target:e.target},g.start)
              },280)
            }else{
              clearPressTimers()
              s.gesture=null
              api.context?.({clientX:g.clientX,clientY:g.clientY,target:e.target},g.start)
            }
          },extracted?300:460)
        }
      } else if(isTouch){
        // 移动端空白处：单指直接划过=惯性平移画布；长按 320ms 武装后拖动=框选；继续按住 240ms=弹出空白上下文菜单。
        Object.assign(g,{kind:'touch-blank',blank:mayTap&&!control(e.target)&&!e.target.closest('.rc-node'),armed:false,old:new Set(s.selected),oldInk:new Set(s.selectedInk),targetEl:e.target})
        longPressTimer=delayCall(doc,()=>{
          if(s.gesture!==g||g.moved||touches.size>1)return
          g.armed=true
          triggerHaptic()
          api.touchFeedback?.(g.origin,'armed')
          menuPressTimer=delayCall(doc,()=>{
            if(s.gesture!==g||g.moved||touches.size>1)return
            clearPressTimers()
            s.gesture=null
            api.context?.({clientX:g.clientX,clientY:g.clientY,target:g.targetEl},g.start)
          },240)
        },320)
      } else if(mod&&!e.shiftKey&&!e.altKey&&e.button===0&&s.tool==='select'){
        g.kind='region-box'
        g.blank=false
      } else {
        g.kind='marquee'
        g.blank=mayTap&&!control(e.target)&&!e.target.closest('.rc-node')
        if(!e.shiftKey)api.clear()
        g.old=new Set(s.selected);g.oldInk=new Set(s.selectedInk)
      }
    }
    if(s.hovered&&g.kind!=='wire')s.hovered=null
    if(!g.blank)blankTap=null
    api.repaint()
  })
  // 只扫描一次原始文档，选区整体作为一个矩形，移动中的组成员不参与吸附。
  function dragGeometry(g, memberSet = g.members) {
    const moving=[],others=[],nodes=[],strokes=[]
    const targets=s.preferences?.snapObjects!==false||s.preferences?.smartGuides!==false
    for(const [i,n] of (g.before.nodes||[]).entries()){
      const active=memberSet?.has(n.id)||n===g.initial
      if(active)nodes.push(i)
      if(s.hidden.has(n.id)||!active&&!targets)continue
      const displayed=s.display(n)
      const r=active&&g.kind==='resize'?displayed:visualBounds(displayed)
      if(active)moving.push(r)
      else if(inView(r,80))others.push(r)
    }
    for(const [i,stroke] of (g.before.runeInk||[]).entries()){
      const active=(g.kind==='ink-size'?s.selectedInk:g.dragInk)?.has(stroke.id)
      if(!active&&!targets)continue
      const r=ink.bounds(stroke)
      if(active){strokes.push(i);moving.push(r)}
      else if(inView(r,80))others.push(r)
    }
    return {nodes,strokes,box:bounds(moving),index:others.length?guideIndex(others):null,members:memberSet}
  }
  function sizeOrMove(g,p,e) {
    const mode=g.kind==='move'?resolveMoveMode(e):{bypassSnap:Boolean(e?.altKey),axisLock:false,duplicate:false,nested:false}
    const mmOn=Boolean(api.mindmapEnabled?.())
    // 脑图模式下拖拽父节点默认携带下游整棵子树；按住 Mod+Alt 时仅单移当前节点（突破约束）。
    const carrySubtree=g.kind==='move'&&g.members?.size&&mmOn&&!mode.nested
    const activeGeom=carrySubtree
      ?(g.subtreeGeometry??=dragGeometry(g,expandSubtreeMembers(g.members)))
      :(g.baseGeometry??=dragGeometry(g,g.members))
    g.geometry=activeGeom
    g.activeMembers=activeGeom.members||g.members
    const {nodes,strokes,index,box:r}=activeGeom
    if(!r)return
    const prefs=s.preferences,resize=g.kind!=='move'
    const tolerance=(prefs?.guideTolerance??6)/cam.z
    let rawX=p.x-g.start.x,rawY=p.y-g.start.y
    if(!resize&&mode.axisLock){
      if(Math.abs(rawX)>=Math.abs(rawY))rawY=0
      else rawX=0
    }
    const proposed=resize?{...r,width:r.width+rawX,height:r.height+rawY}:{...r,x:r.x+rawX,y:r.y+rawY}
    function align(key,delta) {
      if(mode.bypassSnap||Math.abs(delta)<.5)return Math.round(delta)
      const match=prefs?.snapObjects!==false&&objectGuide(index,key,proposed,resize,tolerance)
      if(match)return Math.round(delta+match.delta)
      const value=proposed[key]+(resize?(key==='x'?proposed.width:proposed.height):0)
      const grid=gridTarget(value,prefs,cam.z)
      return Math.round(grid==null?delta:delta+grid-value)
    }
    const dx=align('x',rawX),dy=align('y',rawY)
    const next={...g.before}
    let box
    let customResizeGuides=false
    g.duplicating=false
    if(g.kind==='resize') {
      const n=g.initial
      const dir=g.resizeDir||'se'
      if(dir==='se'){
        let width=Math.max(16,n.width+dx),height=Math.max(16,n.height+dy)
        if(e.shiftKey)height=Math.max(16,Math.round(width*n.height/Math.max(1,n.width)))
        box={...n,width,height}
        if(width!==n.width||height!==n.height){
          next.nodes=g.before.nodes.slice()
          next.nodes[nodes[0]]=box
        }
      }else{
        customResizeGuides=true
        const moveW=dir.includes('w'), moveE=dir.includes('e')
        const moveN=dir.includes('n'), moveS=dir.includes('s')
        const right=n.x+n.width, bottom=n.y+n.height
        const snapEdge=(axis,target,rawDelta)=>{
          if(mode.bypassSnap||Math.abs(rawDelta)<.5)return Math.round(target)
          if(prefs?.snapObjects!==false&&index){
            const probe=axis==='x'
              ? {x:target,y:n.y,width:0,height:n.height}
              : {x:n.x,y:target,width:n.width,height:0}
            const match=objectGuide(index,axis,probe,true,tolerance,'edge')
            if(match)return Math.round(match.at)
          }
          const grid=gridTarget(target,prefs,cam.z)
          return Math.round(grid??target)
        }
        let x=n.x, y=n.y, width=n.width, height=n.height
        if(moveE){
          width=Math.max(16,snapEdge('x',right+rawX,rawX)-n.x)
        }else if(moveW){
          const left=snapEdge('x',n.x+rawX,rawX)
          width=Math.max(16,right-left)
          x=right-width
        }
        if(moveS){
          height=Math.max(16,snapEdge('y',bottom+rawY,rawY)-n.y)
        }else if(moveN){
          const top=snapEdge('y',n.y+rawY,rawY)
          height=Math.max(16,bottom-top)
          y=bottom-height
        }
        if(e.shiftKey&&(moveE||moveW)&&(moveN||moveS)){
          height=Math.max(16,Math.round(width*n.height/Math.max(1,n.width)))
          if(moveN)y=bottom-height
        }
        box={...n,x,y,width,height}
        if(x!==n.x||y!==n.y||width!==n.width||height!==n.height){
          next.nodes=g.before.nodes.slice()
          next.nodes[nodes[0]]=box
        }
        g.guides=null
        if(!mode.bypassSnap&&prefs?.smartGuides!==false){
          g.guides={box}
          if(moveE||moveW){
            const activeX=Math.abs(rawX)>=.5
            const atX=moveW?box.x:box.x+box.width
            const probeX={x:atX,y:box.y,width:0,height:box.height}
            const mX=index&&objectGuide(index,'x',probeX,true,activeX?tolerance:1e-6,'edge')
            if(mX)g.guides.x=mX
            else if(activeX&&gridTarget(atX,prefs,cam.z)===atX)g.guides.x={at:atX,refs:[],kind:'grid'}
          }
          if(moveN||moveS){
            const activeY=Math.abs(rawY)>=.5
            const atY=moveN?box.y:box.y+box.height
            const probeY={x:box.x,y:atY,width:box.width,height:0}
            const mY=index&&objectGuide(index,'y',probeY,true,activeY?tolerance:1e-6,'edge')
            if(mY)g.guides.y=mY
            else if(activeY&&gridTarget(atY,prefs,cam.z)===atY)g.guides.y={at:atY,refs:[],kind:'grid'}
          }
        }
      }
    } else if(g.kind==='ink-size') {
      const scaleX=clamp((r.width+dx)/Math.max(r.width,.01),.05,32)
      const scaleY=e.shiftKey?scaleX:clamp((r.height+dy)/Math.max(r.height,.01),.05,32)
      box={...r,width:r.width*scaleX,height:r.height*scaleY}
      if(scaleX!==1||scaleY!==1){
        next.runeInk=g.before.runeInk.slice()
        for(const i of strokes)next.runeInk[i]=transform(next.runeInk[i],{scaleX,scaleY,originX:r.x,originY:r.y})
      }
    } else if(mode.duplicate&&(nodes.length||strokes.length)) {
      g.duplicating=true
      const cloneKey=carrySubtree?'subtree':'base'
      const tpl=(g.cloneTemplates??={})[cloneKey]??=buildCloneTemplate(g,g.activeMembers,g.dragInk)
      g.activeClone=tpl
      box={...r,x:r.x+dx,y:r.y+dy}
      next.nodes=tpl.nodes.slice()
      for(const i of tpl.nodeIndices){
        const n=next.nodes[i]
        next.nodes[i]={...n,x:n.x+dx,y:n.y+dy}
      }
      if(tpl.edges.length!==(g.before.edges||[]).length)next.edges=tpl.edges
      if(tpl.strokeIndices.length){
        next.runeInk=tpl.strokes.slice()
        for(const i of tpl.strokeIndices)next.runeInk[i]=transform(next.runeInk[i],{x:dx,y:dy})
      }
    } else {
      g.activeClone=null
      box={...r,x:r.x+dx,y:r.y+dy}
      if((dx||dy)&&nodes.length){
        next.nodes=g.before.nodes.slice()
        for(const i of nodes){
          const n=next.nodes[i]
          next.nodes[i]={...n,x:n.x+dx,y:n.y+dy}
        }
      }
      if((dx||dy)&&strokes.length){
        next.runeInk=g.before.runeInk.slice()
        for(const i of strokes)next.runeInk[i]=transform(next.runeInk[i],{x:dx,y:dy})
      }
    }
    // 按最终几何重新计算参考线，防止等比缩放和最小尺寸约束留下误导性的线。
    // 同时允许边缘与中心对齐同框呈现，并对奇偶尺寸节点的整数居中容忍 0.5px 固有舍入差。
    if(!customResizeGuides){
      g.guides=null
      if(!mode.bypassSnap&&prefs?.smartGuides!==false){
        g.guides={box}
        for(const key of ['x','y']){
          const active=Math.abs(key==='x'?rawX:rawY)>=.5
          const edgeTol=active?tolerance:1e-6
          const centerTol=active?Math.max(tolerance,0.501):0.501
          const match=objectGuideSet(index,key,box,resize,edgeTol,centerTol)
          const at=box[key]+(resize?(key==='x'?box.width:box.height):0)
          if(match)g.guides[key]=match
          else if(active&&gridTarget(at,prefs,cam.z)===at)g.guides[key]={at,refs:[],kind:'grid'}
        }
      }
    }
    s.board=next.nodes===g.before.nodes&&next.runeInk===g.before.runeInk&&next.edges===g.before.edges?g.before:next
  }
  function drawShape(g,p,e) {
    const lock=e.shiftKey
    const coordinate=value=>Math.round(e.altKey?value:(gridTarget(value,s.preferences,cam.z)??value))
    const x=coordinate(g.start.x),y=coordinate(g.start.y)
    let dx=coordinate(p.x)-x,dy=coordinate(p.y)-y
    const segment=linearPrimitives.includes(s.tool)&&s.tool!=='polygon'
    if(!g.moved) {dx=160;dy=segment?0:116}
    if(lock&&segment){
      const angle=Math.round(Math.atan2(dy,dx)/(Math.PI/4))*(Math.PI/4),size=Math.hypot(dx,dy)
      dx=Math.round(size*Math.cos(angle));dy=Math.round(size*Math.sin(angle))
    }else if(lock) {
      const size=Math.max(Math.abs(dx),Math.abs(dy))
      dx=(Math.sign(dx)||1)*size;dy=(Math.sign(dy)||1)*size
    }
    const node=api.makeShape(g.key,x,y,dx,dy)
    g.guides=e.altKey||s.preferences?.smartGuides===false?null:{box:node}
    s.board={...g.before,nodes:[...(g.before.nodes||[]),node]}
  }
  function dragVertex(g,p,e) {
    const prev=g.points[g.index>0?g.index-1:g.index+1]??null
    const nextPt=snapPoint(p,e,prev)
    const pts=g.points.map((pt,idx)=>idx===g.index?nextPt:pt)
    g.points=pts
    const updated=api.applyShapePoints?.(g.nodeId,pts,g.closed)
    if(updated)g.guides=e.altKey||s.preferences?.smartGuides===false?null:{box:updated}
  }
  function move(e,releasing=false) {
    if(e.pointerType==='pen')lastPenTime=e.timeStamp
    const here=screen(e), p=cam.world(here)
    if(!s.gesture&&pinchCarry&&e.pointerType==='touch'&&pinchCarry.id===e.pointerId&&!releasing){
      const origin=pinchCarry.pos
      if(dist(origin,here)>3){
        pinchCarry=null
        s.gesture={id:e.pointerId,kind:'pan',origin,previous:origin,start:cam.world(origin),to:p,time:e.timeStamp,moved:true,pointerType:'touch',fromPinch:true}
      }
    }
    const g=s.gesture
    if(!g)return
    if(e.pointerType==='touch'&&touches.has(e.pointerId)){
      const entry=touches.get(e.pointerId)
      entry.x=here.x; entry.y=here.y
      if(multiTap&&Math.hypot(here.x-entry.startX,here.y-entry.startY)>16)multiTap.moved=true
    }
    if(g.kind==='pinch'){
      if(touches.size<2)return
      const a=pinch()
      const dt=clamp((e.timeStamp-g.time)/1000,.003,.15)
      const dx=a.center.x-g.center.x, dy=a.center.y-g.center.y
      if(Math.hypot(dx,dy)>3||Math.abs(a.span-g.span)>4)g.moved=true
      if(s.preferences?.zoomToPointer!==false){
        cam.x+=dx;cam.y+=dy
      }
      const alpha=1-Math.exp(-dt/.035)
      g.vx=(g.vx||0)*(1-alpha)+alpha*clamp(dx/dt,-3600,3600)
      g.vy=(g.vy||0)*(1-alpha)+alpha*clamp(dy/dt,-3600,3600)
      cam.zoom(zoomAnchor(a.center),a.span/g.span,true)
      Object.assign(g,a,{time:e.timeStamp})
      api.repaint(false)
      return
    }
    if(g.id!==e.pointerId)return
    const slop=g.pointerType==='touch'?6:2.5
    const newlyMoved=!g.moved&&dist(g.origin,here)>slop
    g.moved ||= newlyMoved
    if(newlyMoved){
      clearPressTimers()
      if(g.kind==='move'&&g.pendingExtract){
        const node=s.nodes.find(n=>n.id===g.targetId)||view.hit(g.start)
        if(node){
          Object.assign(g,{
            kind:'extract',
            sourceCanvasId:node.id,
            sourceRect:s.display(node),
            payload:g.pendingExtract,
            copy:Boolean(e.shiftKey),
            outside:false,
          })
          delete g.pendingExtract
        }
      }else if(g.kind==='touch-node'){
        if(g.armed){
          if(g.extracted){
            Object.assign(g,{
              kind:'extract',
              sourceCanvasId:g.targetNode.id,
              sourceRect:s.display(g.targetNode),
              payload:g.extracted,
              copy:Boolean(e.shiftKey),
              outside:false,
            })
          }else{
            g.kind='move'
            g.members=api.members()
            g.dragInk=new Set(s.selectedInk)
            const groups=s.nodes.filter(n=>n.type==='group'&&s.selected.has(n.id))
            if(groups.length)for(const stroke of s.strokes){
              if(groups.some(n=>contains(n,ink.bounds(stroke))))g.dragInk.add(stroke.id)
            }
          }
        }else{
          // 未武装快速划过卡片 → 防误拖直接切换为丝滑画布平移。
          g.kind='pan'
          g.previous=g.origin
          g.time=e.timeStamp
        }
      }else if(g.kind==='touch-blank'){
        if(g.armed){
          api.clear()
          g.kind='marquee'
          g.old=new Set()
          g.oldInk=new Set()
        }else{
          g.kind='pan'
          g.previous=g.origin
          g.time=e.timeStamp
        }
      }
    }
    if(g.kind==='pan'){
      if(g.right&&!g.moved)return
      const dt=clamp((e.timeStamp-g.time)/1000,.003,.15)
      const dx=here.x-g.previous.x,dy=here.y-g.previous.y
      cam.x+=dx;cam.y+=dy
      const alpha=1-Math.exp(-dt/.03)
      g.vx=(g.vx||0)*(1-alpha)+alpha*clamp(dx/dt,-4000,4000)
      g.vy=(g.vy||0)*(1-alpha)+alpha*clamp(dy/dt,-4000,4000)
      g.previous=here;g.time=e.timeStamp
    } else if(g.kind==='draw'){
      const samples=e.getCoalescedEvents?.()
      for(const event of samples?.length?samples:[e])ink.push(sample(event))
      return
    } else if(g.kind==='erase') {
      const next=ink.erase(s.strokes,p,Math.max(s.width/2,(g.pointerType==='touch'?10:4)/cam.z),e.shiftKey,g.to,s.hiddenInk)
      if(next!==s.strokes)s.board={...s.board,runeInk:next}
    } else if(g.kind==='wire')updateWire(g,p,e,releasing)
    else if(g.kind==='extract') {
      g.copy=Boolean(e.shiftKey)
      g.outside=Boolean(g.moved&&!contains(g.sourceRect,p))
    }
    else if(g.moved) {
      if(g.kind==='region-box'){
        g.marquee=rect(g.start,p)
        g.guides={box:g.marquee}
      } else if(g.kind==='marquee'){
        updateMarquee(g,p,e.altKey)
      } else if(g.kind==='shape') drawShape(g,p,e)
      else if(g.kind==='vertex') dragVertex(g,p,e)
      else if(['move','resize','ink-size'].includes(g.kind)) {
        sizeOrMove(g,p,e)
        if(g.kind==='move'&&(g.members?.size||g.dragInk?.size)){
          const nestedMod=isMod(e,isMac)&&e.altKey
          g.dropTarget=nestedMod
            ?(api.probeNestedDrop?.(p,e.clientX,e.clientY,g.members,g.dragInk,Boolean(e.shiftKey))??null)
            :null
          updateMoveLinkModes(g,e)
        }
      }
    }
    g.to=p
    api.repaint(g.kind!=='pan'&&g.kind!=='wire'&&g.kind!=='extract'&&g.kind!=='touch-node'&&g.kind!=='touch-blank')
  }
  on('pointermove',e=>{
    if(e.pointerType!=='touch'){
      lastClient={clientX:e.clientX,clientY:e.clientY}
      syncAltHover(e,false)
      updateHovered(e)
    }
    if(blankTap&&!s.gesture&&!nearby(blankTap,screen(e),e.timeStamp))blankTap=null
    if(s.polyline&&!s.gesture){
      updatePolylineCursor(cam.world(screen(e)),e)
      api.repaint(false)
    }
    if(!s.gesture||s.gesture.kind==='erase'){
      ink.cursor(cam.world(screen(e)),{brush:s.tool,width:s.width,color:s.color,opacity:s.opacity},cam.z)
    }
    move(e)
  })
  on('pointerleave',()=>{
    lastClient=null
    let changed=false
    if(s.altHover){s.altHover=null;changed=true}
    if(s.hovered){s.hovered=null;changed=true}
    if(!s.gesture&&s.modHeld){s.modHeld=false;view.cursor?.()}
    if(changed)api.repaint(false)
    ink.cursor(null)
  })
  function up(e){
    clearPressTimers()
    if(e.pointerType==='pen'){
      if(activePenId===e.pointerId)activePenId=null
      lastPenTime=e.timeStamp
    }
    release(e.pointerId)
    const wasTouch=touches.delete(e.pointerId)
    const g=s.gesture
    if(wasTouch&&touches.size===0){
      pinchCarry=null
      const tap=multiTap
      multiTap=null
      if(tap&&tap.peak>=2&&!tap.moved&&!tap.canceled&&e.timeStamp-tap.startTime<=320){
        s.gesture=null
        guard={here:screen(e),time:e.timeStamp,type:e.pointerType}
        if(tap.peak===2)api.touchUndo?.()
        else api.touchRedo?.()
        api.repaint()
        return
      }
    }
    if(wasTouch&&(!g||g.kind==='pinch'))guard={here:screen(e),time:e.timeStamp,type:e.pointerType}
    if(!g)return
    const here=screen(e)
    if(g.kind==='pinch'){
      if(touches.size===1&&g.moved){
        // 先立即结束捏合并通知媒体层补齐最终清晰度；若剩余单指随后继续拖动再无缝衔接为平移。
        const [[remainId, remain]]=[...touches.entries()]
        pinchCarry={id:remainId,pos:{x:remain.x,y:remain.y}}
        s.gesture=null
        api.repaint(false)
        return
      }
      if(touches.size<2){
        pinchCarry=null
        if(g.moved&&e.timeStamp-g.time<90){cam.vx=g.vx||0;cam.vy=g.vy||0}
        s.gesture=null
        api.repaint(false)
      }
      return
    }
    if(g.id!==e.pointerId)return
    if(g.kind!=='pan' || dist(here,g.previous)>0)move(e,true)
    const create=(g.kind==='marquee'||g.kind==='touch-blank')&&releaseBlank(g,e,here)
    if(g.kind==='touch-blank'&&!g.moved){
      api.clear()
    }else if(g.kind==='touch-node'&&!g.moved){
      api.clear()
      if(g.targetStroke!=null)for(const gid of inkGroupIds(g.targetStroke))s.selectedInk.add(gid)
      else if(g.targetId!=null)s.selected.add(g.targetId)
    }else if(!g.moved&&g.toggleOnClick){
      const set=g.toggleOnClick.isInk?s.selectedInk:s.selected
      for(const k of g.toggleOnClick.ids||[g.toggleOnClick.id])set.delete(k)
    }
    // 连线在首次点击选中后会重建 SVG <path>，导致浏览器/Electron 吞掉原生 dblclick。
    // 在指针抬起时以时间+距离+同 edgeId 主动判定连线双击，并抑制紧随的原生 dblclick 防重入。
    let editedEdgeByTap=false
    if(g.kind==='edge'&&!g.moved&&plain(e)&&g.edgeId!=null){
      if(edgeTap&&edgeTap.id===g.edgeId&&dist(here,edgeTap.here)<=8&&e.timeStamp-edgeTap.time<=tapLimit){
        edgeTap=null
        editedEdgeByTap=true
        e.preventDefault?.()
        guard={here,time:e.timeStamp,type:e.pointerType}
        s.gesture=null
        api.clear();s.edge=g.edgeId
        api.edit(null,e)
      }else{
        edgeTap={id:g.edgeId,here,time:e.timeStamp}
      }
    }else if(g.kind!=='edge'){
      edgeTap=null
    }
    if(editedEdgeByTap)return
    if(!g.moved&&g.kind==='move'&&g.editOnTap&&g.tapNode&&plain(e)&&!s.locked){
      const targetNode=g.tapNode
      guard={here,time:e.timeStamp,type:e.pointerType}
      s.gesture=null
      api.repaint()
      api.edit?.(targetNode,e)
      return
    }
    if(g.kind==='region-box'){
      const box=g.marquee
      const valid=Boolean(g.moved&&box&&box.width>=12/cam.z&&box.height>=12/cam.z&&!s.locked)
      guard={here,time:e.timeStamp,type:e.pointerType}
      s.gesture=null
      if(valid){
        api.dropRegionBox?.({rect:{...box},clientX:e.clientX,clientY:e.clientY,event:e})
      }else if(!g.moved){
        api.clear()
      }
      api.repaint()
      return
    }
    if(g.kind==='marquee'&&g.moved&&s.colorBrush&&s.tool==='select'&&!s.locked){
      const brushedBox=g.marquee?{...g.marquee}:null
      const intersectMode=Boolean(g.marqueeIntersect)
      guard={here,time:e.timeStamp,type:e.pointerType}
      s.gesture=null
      api.brushSelection?.(brushedBox,intersectMode)
      api.repaint()
      return
    }
    // Electron 可能不派发 dblclick，也可能在新卡片已获焦后才派发。
    // 仅普通节点和连线的点击继续交给原生双击编辑。
    if(g.moved||!plain(e)||!['move','edge','touch-node','brush-node'].includes(g.kind)){
      guard={here,time:e.timeStamp,type:e.pointerType}
    }
    if(g.kind==='pan'){
      if(g.right){
        e.preventDefault()
        rightRelease={here,origin:g.origin,time:e.timeStamp}
      }
      if(e.timeStamp-g.time<85){cam.vx=g.vx||0;cam.vy=g.vy||0}
    }else if(g.kind==='draw'){
      const stroke=ink.finish()
      if(stroke)s.board={...s.board,runeInk:[...s.strokes,stroke]}
    }else if(g.kind==='shape'){
      if(!g.moved&&linearPrimitives.includes(s.tool)&&api.makePolyline){
        // 点击点后进入 Excalidraw 风格的逐点折线/多边形绘制模式（拖动则保持快速两点绘制）。
        const start=snapPoint(g.start,e)
        s.polyline={
          key:g.key,tool:s.tool,points:[start],cursor:start,
          snapClose:false,lastClickTime:e.timeStamp,lastClickScreen:here
        }
        s.gesture=null
        api.repaint()
        return
      }
      if(!g.moved)drawShape(g,g.to,e)
      const created=s.nodes.find(n=>n.id===g.key)
      s.selected.add(g.key);s.tool='select'
      if(created?.excalidraw?.type==='text'){
        s.gesture=null
        if(g.before&&s.board!==g.before)api.commit(g.before)
        api.repaint()
        void api.edit?.(created)
        return
      }
    }else if(g.kind==='move'&&g.moved&&g.dropTarget&&(g.members?.size||g.dragInk?.size)){
      const finished={
        before:g.before,
        memberIds:[...(g.members||[])],
        strokeIds:[...(g.dragInk||[])],
        dropTarget:{...g.dropTarget,copy:Boolean(e.shiftKey)},
      }
      s.board=g.before
      s.gesture=null
      void api.completeInject?.(finished)
      api.repaint()
      return
    }else if(g.kind==='move'&&g.moved&&g.duplicating&&g.activeClone){
      s.selected=new Set(g.activeClone.selectedNodeIds)
      s.selectedInk=new Set(g.activeClone.selectedStrokeIds)
      s.edge=null
    }else if(g.kind==='move'&&g.moved&&g.autoLink){
      const {targetId,movingId,fromSide,toSide,replaceEdgeIds}=g.autoLink
      const prevEdge=replaceEdgeIds?.size?(s.edges||[]).find(edge=>replaceEdgeIds.has(edge.id)):null
      const nextEdges=(s.edges||[]).filter(edge=>!replaceEdgeIds?.has(edge.id))
      const newEdge={id:uid(),fromNode:targetId,fromSide,toNode:movingId,toSide}
      if(prevEdge?.color)newEdge.color=prevEdge.color
      if(prevEdge?.fromEnd)newEdge.fromEnd=prevEdge.fromEnd
      if(prevEdge?.toEnd)newEdge.toEnd=prevEdge.toEnd
      else if(api.mindmapEnabled?.())newEdge.toEnd='none'
      nextEdges.push(newEdge)
      s.board={...s.board,edges:nextEdges}
      api.syncMindmapDrag?.([...(g.activeMembers||g.members||[])],{reparented:true})
    }else if(g.kind==='move'&&g.moved&&g.detachEdges?.size){
      s.board={...s.board,edges:(s.edges||[]).filter(edge=>!g.detachEdges.has(edge.id))}
    }else if(g.kind==='move'&&g.moved&&!g.duplicating&&!g.dropTarget&&api.mindmapEnabled?.()){
      api.syncMindmapDrag?.([...(g.activeMembers||g.members||[])],{reparented:false})
    }else if(g.kind==='extract'){
      const finished=g.outside?{...g}:null
      s.gesture=null
      if(finished)void api.completeExtract?.(finished)
      api.repaint()
      return
    }else if(g.kind==='wire'&&g.moved&&g.magnet&&g.magnet.id!==g.fixed) {
      const edge=g.edge?{...g.edge}:{id:uid(),fromNode:g.fixed,fromSide:g.side}
      edge[g.end+'Node']=g.magnet.id;edge[g.end+'Side']=g.magnet.side
      s.board={...s.board,edges:g.edge?s.edges.map(old=>old===g.edge?edge:old):[...s.edges,edge]}
      api.clear();s.edge=edge.id
    }else if(g.kind==='wire'&&!g.edge&&g.moved&&!g.magnet&&!s.locked&&dist(g.origin,here)>=12) {
      const dropInfo={fromNode:g.fixed,fromSide:g.side,world:g.to,clientX:e.clientX,clientY:e.clientY,event:e}
      s.gesture=null
      api.dropWire?.(dropInfo)
      api.repaint()
      return
    }
    s.gesture=null
    if(g.before&&s.board!==g.before)api.commit(g.before)
    // addNote 自行建立历史并聚焦编辑器，不能再作为本次框选的修改重复提交。
    if(create)api.addNote(g.to)
    if(g.right&&!g.moved&&!s.locked)api.context?.(g.right,g.start)
    api.repaint()
  }
  function abort(e) {
    clearPressTimers()
    if(e.pointerType==='pen'&&activePenId===e.pointerId)activePenId=null
    release(e.pointerId)
    touches.delete(e.pointerId)
    if(pinchCarry?.id===e.pointerId||touches.size===0)pinchCarry=null
    if(touches.size===0)multiTap=null
    if(s.gesture?.id===e.pointerId || s.gesture?.kind==='pinch' && touches.size<2)cancel()
  }
  on('pointerup',up)
  on('pointercancel',abort)
  on('lostpointercapture',abort)
  on('contextmenu',e=>{
    if(interactive(e.target))return
    e.preventDefault()
    e.stopPropagation?.()
    blankTap=null
    // 部分宿主按下右键就派发 contextmenu，Windows 通常在松开后派发。
    // 有对应指针手势时统一由 pointerup 判定，拖拽结束不打开菜单。
    if(s.locked||s.gesture||touches.size)return
    const here=screen(e)
    if(rightRelease&&e.timeStamp-rightRelease.time<650&&
      (dist(here,rightRelease.here)<=6||dist(here,rightRelease.origin)<=6))return
    api.context?.(e,cam.world(here))
  })
  on('dblclick',e=>{
    const here=screen(e)
    blankTap=null
    if(s.polyline){
      e.preventDefault()
      e.stopPropagation?.()
      finishPolyline(false)
      return
    }
    if(e.target?.dataset?.vertexIndex!=null){
      e.preventDefault()
      e.stopPropagation?.()
      const nodeId=e.target.dataset.vertexNode
      const index=Number(e.target.dataset.vertexIndex)
      const info=api.getShapePoints?.(nodeId)
      const minPts=info?.closed?3:2
      if(info&&info.points.length>minPts&&Number.isInteger(index)&&index>=0&&index<info.points.length){
        const before=s.board
        const next=info.points.filter((_,i)=>i!==index)
        if(api.applyShapePoints?.(nodeId,next,info.closed)){
          api.commit(before)
          api.repaint()
        }
      }
      return
    }
    if(nearby(guard,here,e.timeStamp)){
      e.preventDefault()
      e.stopPropagation?.()
      return
    }
    if(s.gesture||touches.size||!plain(e)||control(e.target))return
    const id=e.target.closest('[data-edge]')?.dataset.edge
    const p=cam.world(here)
    if(id!=null){api.clear();s.edge=id;api.edit(null,e);return}
    if(ink.hit(s.strokes,p,5/cam.z,s.hiddenInk)!=null)return
    const n=view.hit(p)
    if(!n) {if(atRest()&&!s.selectedInk.size&&!e.target.closest('.rc-node'))api.addNote(p);return}
    if(n.type==='group')api.fold(n.id)
    else api.edit(n,e)
  })
  let wheelSession={kind:'',scroller:null,at:-1e9,x:-1e9,y:-1e9}
  const scrollHideTimers=new Map()
  const markCardScrolling=el=>{
    if(!el?.classList)return
    if(!(el.scrollHeight>el.clientHeight+1||el.scrollWidth>el.clientWidth+1))return
    el.classList.add('rc-scrolling')
    const prev=scrollHideTimers.get(el)
    if(prev!=null)stopDelay(doc,prev)
    const timer=delayCall(doc,()=>{
      scrollHideTimers.delete(el)
      el.classList?.remove?.('rc-scrolling')
    },900)
    scrollHideTimers.set(el,timer)
  }
  if(signal?.addEventListener){
    signal.addEventListener('abort',()=>{
      for(const [el,timer] of scrollHideTimers){
        stopDelay(doc,timer)
        el.classList?.remove?.('rc-scrolling')
      }
      scrollHideTimers.clear()
    },{once:true})
  }
  on('scroll',e=>{
    const target=e?.target
    const cl=target?.classList
    if(!cl||!(cl.contains('rc-note')||cl.contains('cm-scroller')||cl.contains('markdown-preview-view')))return
    markCardScrolling(target)
  },{capture:true,passive:true})
  let pinchWheelAt = -1e9
  const softWheelPan=v=>{
    const a=Math.abs(v)
    return a<=320?v:Math.sign(v)*(320+(a-320)*.5)
  }
  on('wheel',e=>{
    blankTap=null
    if(s.gesture)s.gesture.blank=false
    const zoomMod=Boolean(e.ctrlKey||e.metaKey)
    const interactiveEl=e.target.closest?.('[data-interactive]')
    const noteCard=e.target.closest?.('.rc-node:not(.rc-card-folded)')
    const stageInlineEditor=Boolean(e.target.closest?.('.rc-edge-editor, .rc-shape-editor'))
    const isNoteEditor=Boolean(
      interactiveEl&&noteCard&&noteCard.contains?.(interactiveEl)&&
      interactiveEl.closest?.('.rc-note, .rc-native-note, .rc-native-editing')
    )
    const isBaseScroller=Boolean(interactiveEl?.classList?.contains?.('rc-base-content'))
    // 仅放行画布外的 UI 浮层面板/菜单/弹窗，以及未按 Ctrl 时的 Bases 独立表格滚动区；
    // 卡片角标小按钮（折叠、脑图折叠、子画布入口、媒体按钮等）不再半路吞掉滚轮。
    if(interactiveEl&&!noteCard&&!stageInlineEditor)return
    if(isBaseScroller&&!zoomMod)return
    const factor=e.deltaMode===1?36:e.deltaMode===2?s.h:1
    const dx=e.deltaX*factor,dy=e.deltaY*factor
    const now=Number.isFinite(e.timeStamp)&&e.timeStamp>0?e.timeStamp:Date.now()
    const dtMs=now-wheelSession.at
    const cx=Number.isFinite(e.clientX)?e.clientX:0
    const cy=Number.isFinite(e.clientY)?e.clientY:0
    const sameSpot=dtMs>0&&dtMs<160&&Math.hypot(cx-wheelSession.x,cy-wheelSession.y)<8
    const lockedToCanvas=sameSpot&&wheelSession.kind==='canvas'&&!zoomMod
    if(!lockedToCanvas&&!zoomMod&&!e.altKey&&noteCard&&(noteCard.classList?.contains?.('rc-selected')||isNoteEditor)){
      const scroller=e.target.closest?.('.cm-scroller, .markdown-preview-view, .rc-note')||
        noteCard.querySelector?.('.cm-scroller, .markdown-preview-view, .rc-note')
      const horizontalIntent=Boolean(e.shiftKey||(Math.abs(dx)>Math.abs(dy)&&Math.abs(dx)>0))
      if(horizontalIntent){
        if(scroller&&scroller.scrollWidth>scroller.clientWidth+1){
          wheelSession={kind:'card',scroller,at:now,x:cx,y:cy}
          const hDelta=dx||dy
          if((hDelta>0&&scroller.scrollLeft+scroller.clientWidth<scroller.scrollWidth-0.5)||(hDelta<0&&scroller.scrollLeft>0.5))return
          e.preventDefault()
          return
        }
      }else if(dy!==0&&scroller&&scroller.scrollHeight>scroller.clientHeight+1){
        wheelSession={kind:'card',scroller,at:now,x:cx,y:cy}
        if((dy>0&&scroller.scrollTop+scroller.clientHeight<scroller.scrollHeight-0.5)||(dy<0&&scroller.scrollTop>0.5))return
        e.preventDefault()
        return
      }
    }
    wheelSession={kind:'canvas',scroller:null,at:now,x:cx,y:cy}
    e.preventDefault()
    if(s.gesture)return
    const mode=s.preferences?.wheelMode==='zoom'?'zoom':'pan'
    const speedMul=clamp((s.preferences?.wheelSpeed??100)/100,.4,2.5)
    const doZoom=zoomMod||(mode==='zoom'&&!e.shiftKey&&!e.altKey)
    if(!doZoom) {
      pinchWheelAt=-1e9
      cam.vx=cam.vy=0
      const panX=(e.shiftKey&&!dx?dy:dx)*speedMul
      const panY=(e.shiftKey&&!dx?0:dy)*speedMul
      cam.x-=softWheelPan(panX)
      cam.y-=softWheelPan(panY)
    } else {
      // 触控板双指捏合启用 180ms 会话锁，防止手指快速捏合时中途掉回鼠标档导致突然掉速。
      const absY=Math.abs(e.deltaY)
      const fractionalPinch=zoomMod&&e.deltaMode===0&&!Number.isInteger(e.deltaY)&&absY<48
      const smallPinchStart=zoomMod&&e.deltaMode===0&&absY>0&&absY<16
      const inPinchSession=zoomMod&&e.deltaMode===0&&now-pinchWheelAt>=0&&now-pinchWheelAt<180&&absY<80
      const isTrackpadPinch=fractionalPinch||smallPinchStart||inPinchSession
      pinchWheelAt=isTrackpadPinch?now:-1e9
      const rawLog=-dy*(isTrackpadPinch?.01:.0026)*speedMul
      const scale=Math.exp(1.4*Math.tanh(rawLog/1.4))
      const point=screen(e)
      if(api.nestedWheel?.(point,scale))return
      cam.zoom(zoomAnchor(point),scale,isTrackpadPinch)
    }
    api.repaint(false)
  },{passive:false})
  return {cancel,screen,finishPolyline,cancelPolyline,undoPolylinePoint,syncModifiers:syncAltHover}
}
