import {anchor,bounds,clamp,dist,contains,gridTarget,guideIndex,objectGuide,ports,rect,sides,uid,visualBounds} from './geometry.js'
import {transform} from '../ink.js'
import {delayCall,stopDelay} from '../timers.js'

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
  let blankTap=null,guard=null,rightRelease=null
  let longPressTimer=null, menuPressTimer=null
  let multiTap=null, pinchCarry=null, activePenId=null, lastPenTime=-1e9
  let lastClient=null, lastMods={altKey:false,shiftKey:false,ctrlKey:false,metaKey:false}
  const doc=stage.ownerDocument
  function sameAltHover(a,b){
    if(a===b)return true
    if(!a||!b)return false
    return a.sourceCanvasId===b.sourceCanvasId&&a.hitId===b.hitId&&a.copy===b.copy&&
      Math.abs((a.parentBox?.x||0)-(b.parentBox?.x||0))<0.5&&
      Math.abs((a.parentBox?.y||0)-(b.parentBox?.y||0))<0.5&&
      Math.abs((a.parentBox?.width||0)-(b.parentBox?.width||0))<0.5&&
      Math.abs((a.parentBox?.height||0)-(b.parentBox?.height||0))<0.5
  }
  function syncAltHover(mods = lastMods) {
    lastMods = {
      altKey: Boolean(mods?.altKey),
      shiftKey: Boolean(mods?.shiftKey),
      ctrlKey: Boolean(mods?.ctrlKey),
      metaKey: Boolean(mods?.metaKey),
    }
    if (s.gesture?.kind === 'move' && s.gesture.moved && (s.gesture.members?.size || s.gesture.dragInk?.size) && lastClient) {
      const p = cam.world(screen(lastClient))
      const nextDrop = lastMods.altKey && !lastMods.ctrlKey && !lastMods.metaKey
        ? (api.probeNestedDrop?.(p, lastClient.clientX, lastClient.clientY, s.gesture.members, s.gesture.dragInk, lastMods.shiftKey) ?? null)
        : null
      const prevDrop = s.gesture.dropTarget ?? null
      const changed = (prevDrop?.targetCanvasId ?? null) !== (nextDrop?.targetCanvasId ?? null) ||
        Boolean(prevDrop?.copy) !== Boolean(nextDrop?.copy)
      s.gesture.dropTarget = nextDrop
      if (changed) api.repaint(false)
    } else if (s.gesture?.kind === 'extract' && Boolean(s.gesture.copy) !== lastMods.shiftKey) {
      s.gesture.copy = lastMods.shiftKey
      api.repaint(false)
    }
    let next = null
    if (lastClient && lastMods.altKey && !lastMods.ctrlKey && !lastMods.metaKey &&
        !s.gesture && s.active == null && !s.locked && !s.space && s.tool === 'select') {
      const p = cam.world(screen(lastClient))
      if (ink.hit(s.strokes, p, 5 / cam.z) == null) {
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
  const interactive=el=>el?.isContentEditable||el?.closest?.('input,textarea,[contenteditable]:not([contenteditable="false"]),[data-interactive]')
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
      stage.focus({preventScroll:true})
      view.blur()
      api.hideMenu()
      api.toggleCardFold?.(cardFoldBtn.dataset.cardFold)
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
      g.initial=s.nodes.find(n=>n.id===g.key)
    } else if(e.target.dataset.inkResize!=null) {
      g.kind='ink-size'
    } else if(e.target.closest('[data-edge]')) {
      const edgeId=e.target.closest('[data-edge]').dataset.edge
      if(s.colorBrush&&s.tool==='select'&&e.button===0){
        api.brushTarget?.(null,edgeId)
        g.kind='noop'
      }else{
        api.clear();s.edge=edgeId
        g.kind='edge'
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
      const st=ink.hit(s.strokes,at,(isTouch?12:5)/cam.z)
      const node=st==null?view.hit(at):null
      const id=st??node?.id, selection=st==null?s.selected:s.selectedInk
      s.edge=null
      if(e.target.closest('[data-fold]')){
        g.kind='fold';api.fold(e.target.closest('[data-fold]').dataset.fold)
      } else if(e.altKey&&!e.ctrlKey&&!e.metaKey&&e.button===0&&s.tool==='select'&&!s.space&&st==null&&node){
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
          g.members=api.members()
          g.dragInk=new Set(s.selectedInk)
        }
      } else if(id!=null&&st==null&&node&&s.colorBrush&&s.tool==='select'&&e.button===0){
        api.brushTarget?.(node,null)
        g.kind='noop'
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
            selection.add(id)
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
        if(!e.shiftKey&&!selection.has(id))api.clear()
        if(e.shiftKey&&selection.has(id)) { selection.delete(id);g.kind='toggle' }
        else {
          selection.add(id)
          g.kind='move'
          g.members=api.members()
          g.dragInk=new Set(s.selectedInk)
          const groups=s.nodes.filter(n=>n.type==='group'&&s.selected.has(n.id))
          if(groups.length)for(const stroke of s.strokes){
            if(groups.some(n=>contains(n,ink.bounds(stroke))))g.dragInk.add(stroke.id)
          }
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
      } else {
        g.kind='marquee'
        g.blank=mayTap&&!control(e.target)&&!e.target.closest('.rc-node')
        if(!e.shiftKey)api.clear()
        g.old=new Set(s.selected);g.oldInk=new Set(s.selectedInk)
      }
    }
    if(!g.blank)blankTap=null
    api.repaint()
  })
  // 只扫描一次原始文档，选区整体作为一个矩形，移动中的组成员不参与吸附。
  function dragGeometry(g) {
    const moving=[],others=[],nodes=[],strokes=[]
    const targets=s.preferences?.snapObjects!==false||s.preferences?.smartGuides!==false
    for(const [i,n] of (g.before.nodes||[]).entries()){
      const active=g.members?.has(n.id)||n===g.initial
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
    return {nodes,strokes,box:bounds(moving),index:others.length?guideIndex(others):null}
  }
  function sizeOrMove(g,p,e) {
    const {nodes,strokes,index,box:r}=g.geometry??=dragGeometry(g)
    if(!r)return
    const prefs=s.preferences,resize=g.kind!=='move'
    const tolerance=(prefs?.guideTolerance??6)/cam.z
    const rawX=p.x-g.start.x,rawY=p.y-g.start.y
    const proposed=resize?{...r,width:r.width+rawX,height:r.height+rawY}:{...r,x:r.x+rawX,y:r.y+rawY}
    function align(key,delta) {
      if(e.altKey||Math.abs(delta)<.5)return Math.round(delta)
      const match=prefs?.snapObjects!==false&&objectGuide(index,key,proposed,resize,tolerance)
      if(match)return Math.round(delta+match.delta)
      const value=proposed[key]+(resize?(key==='x'?proposed.width:proposed.height):0)
      const grid=gridTarget(value,prefs,cam.z)
      return Math.round(grid==null?delta:delta+grid-value)
    }
    const dx=align('x',rawX),dy=align('y',rawY)
    const next={...g.before}
    let box
    if(g.kind==='resize') {
      const n=g.initial
      let width=Math.max(16,n.width+dx),height=Math.max(16,n.height+dy)
      if(e.shiftKey)height=Math.max(16,Math.round(width*n.height/Math.max(1,n.width)))
      box={...n,width,height}
      if(width!==n.width||height!==n.height){
        next.nodes=g.before.nodes.slice()
        next.nodes[nodes[0]]=box
      }
    } else if(g.kind==='ink-size') {
      const scaleX=clamp((r.width+dx)/Math.max(r.width,.01),.05,32)
      const scaleY=e.shiftKey?scaleX:clamp((r.height+dy)/Math.max(r.height,.01),.05,32)
      box={...r,width:r.width*scaleX,height:r.height*scaleY}
      if(scaleX!==1||scaleY!==1){
        next.runeInk=g.before.runeInk.slice()
        for(const i of strokes)next.runeInk[i]=transform(next.runeInk[i],{scaleX,scaleY,originX:r.x,originY:r.y})
      }
    } else {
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
    g.guides=null
    if(!e.altKey&&prefs?.smartGuides!==false){
      g.guides={box}
      for(const key of ['x','y']){
        const active=Math.abs(key==='x'?rawX:rawY)>=.5
        const match=objectGuide(index,key,box,resize,active?tolerance:1e-6)
        const at=box[key]+(resize?(key==='x'?box.width:box.height):0)
        if(match)g.guides[key]=match
        else if(active&&gridTarget(at,prefs,cam.z)===at)g.guides[key]={at,refs:[]}
      }
    }
    s.board=next.nodes===g.before.nodes&&next.runeInk===g.before.runeInk?g.before:next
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
      const next=ink.erase(s.strokes,p,Math.max(s.width/2,(g.pointerType==='touch'?10:4)/cam.z),e.shiftKey,g.to)
      if(next!==s.strokes)s.board={...s.board,runeInk:next}
    } else if(g.kind==='wire')updateWire(g,p,e,releasing)
    else if(g.kind==='extract') {
      g.copy=Boolean(e.shiftKey)
      g.outside=Boolean(g.moved&&!contains(g.sourceRect,p))
    }
    else if(g.moved) {
      if(g.kind==='marquee'){
        g.marquee=rect(g.start,p)
        s.selected=new Set(g.old);s.selectedInk=new Set(g.oldInk)
        for(const n of s.nodes)if(!s.hidden.has(n.id)&&contains(g.marquee,s.display(n)))s.selected.add(n.id)
        for(const stroke of s.strokes)if(contains(g.marquee,ink.bounds(stroke)))s.selectedInk.add(stroke.id)
      } else if(g.kind==='shape') drawShape(g,p,e)
      else if(g.kind==='vertex') dragVertex(g,p,e)
      else if(['move','resize','ink-size'].includes(g.kind)) {
        sizeOrMove(g,p,e)
        if(g.kind==='move'&&(g.members?.size||g.dragInk?.size)){
          g.dropTarget=e.altKey&&!e.ctrlKey&&!e.metaKey
            ?(api.probeNestedDrop?.(p,e.clientX,e.clientY,g.members,g.dragInk,Boolean(e.shiftKey))??null)
            :null
        }
      }
    }
    g.to=p
    api.repaint(g.kind!=='pan'&&g.kind!=='wire'&&g.kind!=='extract'&&g.kind!=='touch-node'&&g.kind!=='touch-blank')
  }
  on('pointermove',e=>{
    if(e.pointerType!=='touch'){
      lastClient={clientX:e.clientX,clientY:e.clientY}
      syncAltHover(e)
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
    if(s.altHover){s.altHover=null;api.repaint(false)}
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
      if(g.targetStroke!=null)s.selectedInk.add(g.targetStroke)
      else if(g.targetId!=null)s.selected.add(g.targetId)
    }
    // Electron 可能不派发 dblclick，也可能在新卡片已获焦后才派发。
    // 仅普通节点和连线的点击继续交给原生双击编辑。
    if(g.moved||!plain(e)||!['move','edge','touch-node'].includes(g.kind)){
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
    const id=e.target.closest('[data-edge]')?.dataset.edge ?? s.edge
    const p=cam.world(here)
    if(id!=null){api.clear();s.edge=id;api.edit(null,e);return}
    if(ink.hit(s.strokes,p,5/cam.z)!=null)return
    const n=view.hit(p)
    if(!n) {if(atRest()&&!s.selectedInk.size&&!e.target.closest('.rc-node'))api.addNote(p);return}
    if(n.type==='group')api.fold(n.id)
    else api.edit(n,e)
  })
  on('wheel',e=>{
    blankTap=null
    if(s.gesture)s.gesture.blank=false
    if(e.target.closest('[data-interactive]'))return
    e.preventDefault()
    if(s.gesture)return
    const factor=e.deltaMode===1?16:e.deltaMode===2?s.h:1
    const dx=e.deltaX*factor,dy=e.deltaY*factor
    if(e.shiftKey||(!e.ctrlKey&&(dx||Math.abs(dy)<18))) {
      cam.stop()
      cam.x-=e.shiftKey&&!dx?dy:dx;cam.y-=e.shiftKey&&!dx?0:dy
    } else {
      const factor=Math.exp(clamp(-dy*(e.ctrlKey?.012:.002),-.8,.8))
      const point=screen(e)
      if(api.nestedWheel?.(point,factor))return
      cam.zoom(zoomAnchor(point),factor)
    }
    api.repaint(false)
  },{passive:false})
  return {cancel,screen,finishPolyline,cancelPolyline,undoPolylinePoint,syncModifiers:syncAltHover}
}
