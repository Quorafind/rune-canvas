import {append,svg,icon} from './chrome.js'
import {detectMac,formatShortcut} from '../input/modifiers.js'
import {anchor,curve,arrow,sides,contains,bounds,clamp,colorOf,gridStep,visualBounds,isDarkSurface} from './geometry.js'
import {createSpatialIndex} from './spatial-index.js'
import {delayCall,stopDelay} from '../timers.js'
import {arrowPointsFromDir,buildEdgeGeometry,edgeDashArray,edgeWidthMultiplier,hasCustomEdgeStyle} from './edge-path.js'
import {edgeStyleClasses} from '../edge-style-menu.js'
import {createNote} from '../notes.js'
import {createMedia,mediaKind} from '../media.js'
import {renderShape,isShape,hitShape,isEditablePolyline,shapeWorldPoints,isTextBoxShape,shapeTextMetrics} from '../shapes.js'
import {createInk} from '../ink.js'
import {createEmbed,specOf} from '../embedded.js'
import {clearPdfCache} from '../pdf.js'
import {isCanvas} from '../nested.js'
import {runeSurface} from './rune-surface.js'
import {createImageAtlas} from './image-atlas.js'
import {planMedia} from './media-plan.js'
import {createVideoPool} from '../video-share.js'
import {isDrawing,drawFile} from './drawing-file.js'
import {
  VIRTUALIZE_THRESHOLD,KEEP_SELECTED_LIMIT,EDGE_MARGIN,viewportMargins,lodKindOf,
  shouldMountNode,cameraNeedsSync,edgeInViewport
} from './viewport-plan.js'
export const isBase=node=>node?.type==='file'&&/\.base$/i.test(node.file)

export const markdown = node => node?.type==='file' && /\.(?:md|markdown)$/i.test(node.file) && !/\.excalidraw\.md$/i.test(node.file)
const layer = (parent,name) => {
  const el = svg(parent.ownerDocument,'svg',{class:name,width:1,height:1,overflow:'visible'})
  parent.appendChild(el)
  return el
}
const rectAttrs = (r,pad=0) => ({x:r.x-pad,y:r.y-pad,width:r.width+2*pad,height:r.height+2*pad})

// 保留每个媒体节点的 DOM 和解码器，移动、选择、缩放仅更新几何信息。
export function createView(root,s,host,core,actions) {
  const doc=root.ownerDocument
  const stage=append(root,'rc-stage')
  stage.tabIndex=0
  const world=append(stage,'rc-world')
  const wires=layer(world,'rc-wires canvas-edges')
  const nodes=append(world,'rc-nodes')
  const inkLayer=layer(world,'rc-ink-layer')
  const ink=createInk(inkLayer,core)
  const floating=layer(world,'rc-floating')
  const entries=new Map(), sourceRequests=new Map()
  const byId = new Map(), indexById = new Map(), mediaEntries=new Map()
  const baseVersions=new Map(), dynamicRendered=new Map()
  const wireEntries=new Map()
  const nodeSpatial=createSpatialIndex(512)
  const edgeSpatial=createSpatialIndex(1024)
  const surface=runeSurface(stage,s,{getCurve,queryEdgesInBox,resolve},actions.repaint)
  const lodHelpers={isShape,isMarkdown:markdown,specOf}
  let atlas,disabled=false,batch=null,layout,layoutNodes,layoutFolds,indexedNodes
  let syncCam=null,syncRune=false,syncPending=false
  let wireCam=null,wiresStale=false,lastWireEdges=null
  let spatialNodes=null,spatialFolds=-1,spatialDrag=null,spatialValid=false
  let cachedCurves=[],edgeCacheNodes=null,edgeCacheEdges=null,edgeCacheFolds=-1,edgeCacheValid=false
  let portalHintId=null,portalHintTimer=null
  const videoPool=createVideoPool(doc)
  const safeRemove=el=>{
    if(!el)return
    if(typeof el.remove==='function'){el.remove();return}
    const list=el.parentNode?.children
    if(list){
      const idx=list.indexOf(el)
      if(idx>=0)list.splice(idx,1)
    }
    el.parentNode=null
  }
  const safeInsertBefore=(parent,child,ref)=>{
    if(!parent||!child||child===ref)return
    if(typeof parent.insertBefore==='function'){parent.insertBefore(child,ref);return}
    safeRemove(child)
    parent.appendChild(child)
  }
  const safeRemoveAttr=(el,name)=>{
    if(!el)return
    if(typeof el.removeAttribute==='function')el.removeAttribute(name)
    else if(el.attrs)delete el.attrs[name]
  }
  function clearWireEntries(){
    for(const rec of wireEntries.values())safeRemove(rec.group)
    wireEntries.clear()
  }
  function setNestedPortalHint(nodeId){
    stopDelay(doc,portalHintTimer)
    portalHintTimer=null
    const nextId=nodeId&&entries.has(nodeId)?nodeId:null
    if(portalHintId&&portalHintId!==nextId){
      const prev=entries.get(portalHintId)
      prev?.el?.classList?.remove?.('rc-sub-portal-arm')
      prev?.embed?.setPortalHint?.(false)
    }
    portalHintId=nextId
    if(!nextId)return
    const cur=entries.get(nextId)
    cur?.el?.classList?.add?.('rc-sub-portal-arm')
    cur?.embed?.setPortalHint?.(true)
    portalHintTimer=delayCall(doc,()=>{
      portalHintTimer=null
      setNestedPortalHint(null)
    },650)
  }
  function syncById(){
    if(indexedNodes===s.nodes)return
    indexedNodes=s.nodes
    byId.clear()
    indexById.clear()
    for(let i=0;i<s.nodes.length;i++){
      const n=s.nodes[i]
      byId.set(n.id,n)
      indexById.set(n.id,i)
    }
  }
  function isKeepAlive(entry,node){
    if(!entry)return false
    if(entry.base)return true
    if(entry.kind==='video'||entry.kind==='audio')return true
    if(isCanvas(node)&&entry.embed)return true
    return false
  }
  function shouldVirtualize(){
    return s.w>0&&s.h>0&&(s.nodes.length-(batch?.size||0))>VIRTUALIZE_THRESHOLD
  }
  function clearBatch(){
    atlas?.destroy()
    atlas=null;batch=null;currentDrag=null
    s.imagesBatched=false;s.imageBatchSize=0;s.surfaceNodes=null;s.mediaOnly=false
  }
  // 选择或播放器状态变化不会改变图片几何。只有模型或折叠关系变化才重新分批。
  function syncImages(){
    if(layout&&layoutNodes===s.nodes&&layoutFolds===s.foldVersion)return
    const threshold=disabled||!doc.defaultView?.HTMLCanvasElement?Infinity:atlas?128:256
    const plan=planMedia(s.nodes,s.hidden,threshold)
    layout=plan;layoutNodes=s.nodes;layoutFolds=s.foldVersion
    const items=plan.pictures
    if(!items.length){
      if(atlas)clearBatch()
      return
    }
    if(!atlas){
      atlas=createImageAtlas(stage,host,{
        invalidate:()=>actions.repaint(false),
        error:(message,fatal)=>{
          if(fatal){
            disabled=true
            const old=atlas
            queueMicrotask(()=>{
              if(atlas===old){clearBatch();layout=null;actions.repaint()}
            })
          }else actions.error(message)
        }
      })
      if(!atlas){disabled=true;return}
      stage.insertBefore(atlas.canvas,world)
      s.imagesBatched=true
      currentDrag=null
    }
    if(!batch||items.length!==batch.size||items.some(n=>!batch.has(n.id)))currentDrag=null
    batch=new Set(items.map(n=>n.id))
    s.imageBatchSize=batch.size
    s.surfaceNodes=plan.others
    s.mediaOnly=plan.mediaOnly
    atlas.sync(items)
  }
  let generation=0, lastScale=0, currentDrag=null
  function remove(entry) {
    entry.dead=true
    const key=entry.el.dataset.key
    mediaEntries.delete(key)
    dynamicRendered.delete(key)
    entry.note?.destroy()
    entry.media?.destroy()
    entry.base?.destroy()
    entry.embed?.destroy()
    if(entry.mmToggles?.length){while(entry.mmToggles.length)entry.mmToggles.pop().remove()}
    entry.cardFoldBtn?.remove()
    entry.el.remove()
  }
  function cardFoldTitle(node) {
    if (typeof node.alias === 'string' && node.alias.trim()) return node.alias.trim().slice(0, 32)
    let raw = ''
    if (node.type === 'text') raw = source(node) || ''
    else if (node.type === 'file') raw = (node.file || '').split('/').pop().replace(/\.md$/i, '')
    else if (node.type === 'link') raw = (node.url || '').replace(/^https?:\/\//i, '').replace(/\/$/, '')
    const line = raw.split(/\r?\n/).map(l => l.trim()).find(Boolean) || ''
    const clean = line.replace(/^#+\s*/, '').trim()
    if (!clean) return '空白卡片'
    return clean.length > 32 ? clean.slice(0, 32) + '…' : clean
  }
  const nowMs=()=>doc.defaultView?.performance?.now?.()??Date.now()
  function shouldEnterFinish() {
    const mode=s.preferences?.editEnterMode||'newline'
    if(mode==='finish')return true
    if(mode==='mindmap-finish')return Boolean(s.board?.runeMindmap?.enabled??s.preferences?.mindmapMode)
    return false
  }
  function isTransientBlurTarget(el) {
    return !el||el===doc.body||el===stage||Boolean(el.closest?.('.rc-choice,.rc-csm-pop'))
  }
  let edgeEditor=null
  function placeEdgeEditor() {
    if(!edgeEditor)return
    const edge=s.edges.find(e=>e.id===edgeEditor.id)
    if(!edge){closeEdgeEditor(false);return}
    const b=getCurve(edge)
    if(!b){closeEdgeEditor(false);return}
    const geo=buildEdgeGeometry(b,edge)
    const {x,y,z}=s.camera
    const sx=clamp(geo.mid.x*z+x, 84, Math.max(84, (s.w||600)-84))
    const sy=clamp(geo.mid.y*z+y, 32, Math.max(32, (s.h||400)-32))
    edgeEditor.box.style.left=Math.round(sx)+'px'
    edgeEditor.box.style.top=Math.round(sy)+'px'
  }
  function closeEdgeEditor(commit=false) {
    if(!edgeEditor)return
    const cur=edgeEditor
    edgeEditor=null
    s.editingEdge=null
    cur.box.remove()
    actions.onEditStateChange?.()
    if(commit&&cur.input.value!==cur.initial)cur.onCommit?.(cur.input.value)
    else actions.repaint?.(true)
  }
  function editEdgeLabel(id,initial,onCommit) {
    blur()
    const edge=s.edges.find(e=>e.id===id)
    if(!edge)return false
    s.editingEdge=id
    actions.onEditStateChange?.()
    const box=append(stage,'rc-edge-editor')
    box.dataset.interactive=''
    const input=append(box,'rc-edge-input',null,'input')
    input.type='text'
    input.value=initial||''
    input.placeholder='输入连线标签…'
    input.setAttribute('aria-label','编辑连线标签')
    let composing=false
    const openedAt=nowMs()
    const stop=e=>e.stopPropagation()
    box.addEventListener('pointerdown',stop)
    box.addEventListener('mousedown',stop)
    box.addEventListener('dblclick',stop)
    input.addEventListener('compositionstart',()=>{composing=true})
    input.addEventListener('compositionend',()=>{composing=false})
    input.addEventListener('keydown',e=>{
      e.stopPropagation()
      if(e.key==='Enter'&&!composing){
        e.preventDefault()
        closeEdgeEditor(true)
        stage.focus?.({preventScroll:true})
      }else if(e.key==='Escape'&&!composing){
        e.preventDefault()
        closeEdgeEditor(false)
        stage.focus?.({preventScroll:true})
      }
    })
    input.addEventListener('blur',e=>{
      if(edgeEditor?.input!==input)return
      if(nowMs()-openedAt<160&&isTransientBlurTarget(e?.relatedTarget||doc.activeElement)){
        queueMicrotask(()=>{
          if(edgeEditor?.input===input)input.focus?.({preventScroll:true})
        })
        return
      }
      closeEdgeEditor(true)
    })
    edgeEditor={id,initial:initial||'',box,input,onCommit}
    placeEdgeEditor()
    actions.repaint?.(true)
    input.focus?.({preventScroll:true})
    input.select?.()
    queueMicrotask(()=>{
      if(edgeEditor?.input===input&&doc.activeElement!==input){
        input.focus?.({preventScroll:true})
        input.select?.()
      }
    })
    return true
  }
  let shapeEditor=null
  function resizeShapeInput(editor) {
    if(!editor)return
    const {input,metrics}=editor
    const minH=Math.ceil(metrics.fontSize*metrics.lineHeight)
    input.style.removeProperty('height')
    const needed=Math.max(minH, input.scrollHeight||minH)
    input.style.height=Math.min(Math.max(metrics.height,minH), needed)+'px'
  }
  function placeShapeEditor() {
    if(!shapeEditor)return
    const node=s.nodes.find(n=>n.id===shapeEditor.id)
    if(!node||!isTextBoxShape(node)){closeShapeEditor(false);return}
    const m=shapeTextMetrics(node,core,s.palette,isDarkSurface(root))
    if(!m){closeShapeEditor(false);return}
    shapeEditor.metrics=m
    const {x,y,z}=s.camera
    const sx=(node.x+m.cx)*z+x
    const sy=(node.y+m.cy)*z+y
    const {box,input}=shapeEditor
    box.style.left=sx+'px'
    box.style.top=sy+'px'
    box.style.width=m.width+'px'
    box.style.height=m.height+'px'
    box.style.transform=`translate(-50%,-50%) rotate(${m.angle}rad) scale(${z})`
    box.style.alignItems=m.verticalAlign==='top'?'flex-start':m.verticalAlign==='bottom'?'flex-end':'center'
    input.style.fontSize=m.fontSize+'px'
    input.style.lineHeight=String(m.lineHeight)
    input.style.fontFamily=m.fontFamily
    input.style.textAlign=m.textAlign
    input.style.color=m.color
    resizeShapeInput(shapeEditor)
  }
  function closeShapeEditor(commit=false) {
    if(!shapeEditor)return
    const cur=shapeEditor
    shapeEditor=null
    s.editingShape=null
    cur.box.remove()
    actions.onEditStateChange?.()
    if(commit){
      const normalized=cur.initial.replace(/\r\n?/g,'\n')
      if(cur.input.value!==normalized){
        const out=cur.initial.includes('\r\n')?cur.input.value.replaceAll('\n','\r\n'):cur.input.value
        cur.onCommit?.(out)
        return
      }
    }
    actions.repaint?.(true)
  }
  function editShapeText(id,initial,onCommit) {
    blur()
    const node=s.nodes.find(n=>n.id===id)
    if(!node||!isTextBoxShape(node))return false
    const m=shapeTextMetrics(node,core,s.palette,isDarkSurface(root))
    if(!m)return false
    s.editingShape=id
    actions.onEditStateChange?.()
    const box=append(stage,'rc-shape-editor')
    box.dataset.interactive=''
    if(m.linear)box.classList.add('rc-shape-editor-linear')
    const input=append(box,'rc-shape-input',null,'textarea')
    input.rows=1
    input.value=(initial||'').replace(/\r\n?/g,'\n')
    input.placeholder='输入文字…'
    input.setAttribute('aria-label','编辑图形文字')
    let composing=false
    const openedAt=nowMs()
    const stop=e=>e.stopPropagation()
    box.addEventListener('pointerdown',stop)
    box.addEventListener('mousedown',stop)
    box.addEventListener('dblclick',stop)
    input.addEventListener('compositionstart',()=>{composing=true})
    input.addEventListener('compositionend',()=>{composing=false})
    input.addEventListener('input',()=>{ if(shapeEditor?.input===input)resizeShapeInput(shapeEditor) })
    input.addEventListener('keydown',e=>{
      e.stopPropagation()
      if(e.key==='Escape'&&!composing){
        e.preventDefault()
        closeShapeEditor(false)
        stage.focus?.({preventScroll:true})
        return
      }
      if(e.key==='Enter'&&!composing){
        const mod=e.ctrlKey||e.metaKey
        const finish=mod||(!e.shiftKey&&shouldEnterFinish())
        if(finish){
          e.preventDefault()
          closeShapeEditor(true)
          stage.focus?.({preventScroll:true})
        }
      }
    })
    input.addEventListener('blur',e=>{
      if(shapeEditor?.input!==input)return
      if(nowMs()-openedAt<160&&isTransientBlurTarget(e?.relatedTarget||doc.activeElement)){
        queueMicrotask(()=>{
          if(shapeEditor?.input===input)input.focus?.({preventScroll:true})
        })
        return
      }
      closeShapeEditor(true)
    })
    shapeEditor={id,initial:initial||'',box,input,metrics:m,onCommit}
    placeShapeEditor()
    actions.repaint?.(true)
    input.focus?.({preventScroll:true})
    input.select?.()
    queueMicrotask(()=>{
      if(shapeEditor?.input===input&&doc.activeElement!==input){
        input.focus?.({preventScroll:true})
        input.select?.()
      }
    })
    return true
  }
  function reset() {
    setNestedPortalHint(null)
    closeEdgeEditor(false)
    closeShapeEditor(false)
    clearBatch()
    clearWireEntries()
    nodeSpatial.clear()
    edgeSpatial.clear()
    spatialValid=false;spatialNodes=null;spatialDrag=null
    cachedCurves=[];edgeCacheValid=false;edgeCacheNodes=edgeCacheEdges=null
    layout=layoutNodes=indexedNodes=undefined
    syncCam=wireCam=null;syncPending=wiresStale=false;lastWireEdges=null
    disabled=false
    generation++
    currentDrag=null
    for(const entry of entries.values()) remove(entry)
    clearPdfCache(host)
    entries.clear(); sourceRequests.clear(); byId.clear(); indexById.clear()
    baseVersions.clear(); dynamicRendered.clear()
    ink.cancel()
  }
  function sourceKey(node) {
    return node?.file + (node?.subpath || '')
  }
  function source(node) {
    if(markdown(node)){
      const key=sourceKey(node)
      return node.subpath ? s.originals.get(key) : s.drafts.get(node.file) ?? s.originals.get(node.file)
    }
    return node.text
  }
  function upstreamBasesOf(nodeId) {
    syncById()
    const primary=[], secondary=[]
    for(const e of s.edges){
      if(!e||e.fromNode===e.toNode)continue
      if(e.toNode===nodeId){
        const src=byId.get(e.fromNode)
        if(isBase(src)&&!primary.includes(src.id))primary.push(src.id)
      }else if(e.fromNode===nodeId){
        const dst=byId.get(e.toNode)
        if(isBase(dst)&&!primary.includes(dst.id)&&!secondary.includes(dst.id))secondary.push(dst.id)
      }
    }
    return secondary.length?[...primary,...secondary.filter(id=>!primary.includes(id))]:primary
  }
  function syncDynamicNote(entry,node,force=false) {
    if(!entry?.note||entry.dead||!node||typeof host.renderDynamicCard!=='function'||typeof host.hasDynamicSyntax!=='function')return
    const raw=source(node)||''
    const baseIds=upstreamBasesOf(node.id)
    const isDynamic=baseIds.length>0&&Boolean(host.hasDynamicSyntax(raw))
    entry.el.classList.toggle('rc-dynamic-card',isDynamic)
    entry.el.classList.toggle('rc-base-linked',baseIds.length>0)
    if(!isDynamic){
      entry.dynamicKey=''
      entry.dynamicSeq=(entry.dynamicSeq||0)+1
      dynamicRendered.delete(node.id)
      entry.note.setDynamicPreview?.(null)
      return
    }
    if(s.active===node.id){
      entry.dynamicKey=''
      return
    }
    const key=baseIds.map(id=>id+':'+(baseVersions.get(id)||0)).join(',')+'\n'+raw
    if(!force&&entry.dynamicKey===key)return
    entry.dynamicKey=key
    const seq=(entry.dynamicSeq=(entry.dynamicSeq||0)+1)
    Promise.resolve().then(()=>host.renderDynamicCard(node,raw,baseIds)).then(rendered=>{
      if(entry.dead||entry.dynamicSeq!==seq)return
      if(typeof rendered==='string'){
        dynamicRendered.set(node.id,rendered)
        if(s.active!==node.id)entry.note.setDynamicPreview?.(rendered)
      }
    }).catch(()=>{
      if(!entry.dead&&entry.dynamicSeq===seq)entry.dynamicKey=''
    })
  }
  function notifyBaseData(baseId) {
    if(!baseId)return
    baseVersions.set(baseId,(baseVersions.get(baseId)||0)+1)
    syncById()
    for(const [id,entry] of entries){
      if(!entry.note||entry.dead)continue
      const node=byId.get(id)
      if(node&&upstreamBasesOf(id).includes(baseId))syncDynamicNote(entry,node,true)
    }
  }
  function edit(id,event) {
    syncById()
    const node=byId.get(id)
    if(markdown(node)&&node.subpath)return false
    let entry=entries.get(id)
    if(!entry){
      if(!node||batch?.has(id))return false
      s.active=id
      arrange()
      entry=entries.get(id)
    }
    if(!entry?.note) {
      if(s.active===id)s.active=null
      return false
    }
    s.active=id
    entry.el.classList.add('rc-editing')
    entry.note.edit(event)
    return true
  }
  function blur() {
    closeEdgeEditor(true)
    closeShapeEditor(true)
    if(s.active!=null) entries.get(s.active)?.note?.blur()
    s.active=null
  }
  function renderNote(entry,node,body) {
    const parent=append(body,'rc-annotation')
    const install=()=>{
      if(entry.dead)return
      parent.replaceChildren()
      const hooks={
        core,
        editable:!node.subpath,
        shouldEnterFinish:()=>{
          const mode=s.preferences?.editEnterMode||'newline'
          if(mode==='finish')return true
          if(mode==='mindmap-finish')return Boolean(s.board?.runeMindmap?.enabled??s.preferences?.mindmapMode)
          return false
        },
        onChange:value=>actions.editText(node.id,value),
        onBlur() {
          entry.el.classList.remove('rc-editing')
          if(s.active===node.id) {
            s.active=null
            syncDynamicNote(entry,byId.get(node.id)||node,true)
            actions.leftEdit()
          }
        }
      }
      const initial=source(node)||''
      entry.note=host.mountNote?.(parent,node,initial,hooks,{readOnly:Boolean(node.subpath)}) || createNote(parent,initial,hooks)
      syncDynamicNote(entry,byId.get(node.id)||node)
    }
    if(!markdown(node) || source(node)!=null) return install()
    const wait=append(parent,'rc-file-message','读取中…')
    const requestKey=sourceKey(node)
    if(!sourceRequests.has(requestKey)) {
      const rev=generation
      const request=Promise.resolve().then(()=>host.readText(node.file,node.subpath)).then(raw=>{
        if(typeof raw!=='string') throw new Error('无法读取笔记')
        if(/(?:```|~~~)/.test(raw)&&core.isExcalidrawMarkdown(raw))throw new Error('该笔记是 Excalidraw 画布，请单独打开')
        if(generation===rev&&sourceRequests.get(requestKey)===request)s.originals.set(requestKey,raw)
      })
      sourceRequests.set(requestKey,request)
    }
    sourceRequests.get(requestKey).then(install).catch(err=>{wait.textContent=String(err.message||err)})
  }
  function refreshNotes(match, fragment) {
    let changed = false
    for (const id of [...sourceRequests.keys()]) {
      if (!match(id.slice(0, id.length - (/(#.*)$/.exec(id)?.[1].length || 0)))) continue
      sourceRequests.delete(id)
      if (fragment) {
        s.originals.delete(id)
        changed = true
      } else if (s.originals.has(id)) {
        s.originals.delete(id)
        changed = true
      }
    }
    if (changed) {
      syncById()
      s.nodes = [...s.nodes]
      arrange()
      actions.repaint?.(true)
    }
    return true
  }
  async function renderFile(entry,node,body,group=false) {
    const file=group?node.background:node.file
    const kind=mediaKind(file)
    if(!kind){if(!group)append(body,'rc-file-message',file);return}
    try{
      const url=await host.resolve(file)
      if(entry.dead)return
      if(!url)throw new Error('未找到附件')
      entry.media=createMedia(body,url,file,{
        backgroundStyle:group?(node.backgroundStyle||'cover'):undefined,
        videoPool:!group&&kind==='video'&&layout?.repeated.has(file)?videoPool:null,
        onError:message=>{if(!entry.dead)actions.error(message)}
      })
      mediaEntries.set(node.id,entry)
      entry.kind=kind
      if (node.excalidraw?.type==='image') {
        const raw=node.excalidraw, img=body.querySelector('img')
        if(img) {
          img.style.transform='scale('+(raw.scale?.[0]===-1?-1:1)+','+(raw.scale?.[1]===-1?-1:1)+')'
          img.style.opacity=String(clamp((raw.opacity??100)/100,0,1))
        }
      }
      actions.repaint(false)
    }catch(err){if(!entry.dead)append(body,'rc-file-message',file+'\n'+(err.message||'附件不可用'))}
  }
  function makeEntry(node,signature,spec) {
    const el=append(nodes,'rc-node rc-'+(spec||isCanvas(node)||isBase(node)?'embed':isShape(node)?'shape':node.type))
    el.dataset.key=node.id
    const body=append(el,'rc-node-body')
    const entry={el,body,signature}
    if(isDrawing(node)){
      el.classList.add('rc-draw-node')
      Promise.resolve().then(()=>host.readText(node.file)).then(raw=>{
        if(!entry.dead){entry.drawRaw=raw;body.replaceChildren(drawFile(doc,raw,body))}
      }).catch(e=>{if(!entry.dead)append(body,'rc-file-message',e.message)})
    }else if(isCanvas(node)&&actions.child){
      entry.embed=actions.child(body,node)
      mediaEntries.set(node.id,entry)
    }else if(isBase(node)){
      const header=append(body,'rc-base-title')
      header.append(icon(doc,'file',16))
      append(header,'','Bases · '+node.file.split('/').pop()+(node.subpath||''),'span')
      const button=append(header,'rc-base-open',host.openBase?'打开 ↗':'编辑源码','button')
      button.type='button'
      button.dataset.interactive=''
      button.onclick=()=>Promise.resolve(actions.openBase(node)).catch(actions.error)
      const region=append(body,'rc-base-content')
      if(host.mountBase){
        region.dataset.interactive=''
        entry.base=host.mountBase(region,node)
      }else{
        const pre=append(region,'rc-source-yaml','读取中…','pre')
        entry.baseSource=pre
        actions.baseSource(node).then(text=>{if(!entry.dead)pre.textContent=text}).catch(e=>{pre.textContent=e.message})
      }
    }else if(spec){
      entry.embed=createEmbed(body,host)
      mediaEntries.set(node.id,entry)
    }
    else if(node.type==='group') {
      if(node.background) {el.classList.add('rc-has-bg'); void renderFile(entry,node,body,true)}
      const bar=append(el,'rc-fold')
      entry.flip=append(bar,'rc-fold-toggle')
      entry.flip.dataset.fold=node.id
      entry.title=append(bar,'',node.label||'分组','span')
      entry.foldCount=append(bar,'rc-fold-count','','span')
      entry.foldCount.hidden=true
    } else if(node.type==='link') {
      const area=append(body,'rc-link-card')
      append(area,'rc-ico').append(icon(doc,'link',22))
      const content=append(area,'')
      let hostName='网页链接'
      try{hostName=new URL(node.url).host||hostName}catch{ /* 无效 URL 时保留默认标签 */ }
      append(content,'',hostName,'strong')
      append(content,'',node.url,'span')
    } else if(!isShape(node) && (node.type==='text'||markdown(node))) {
      if(markdown(node)) {
        const name=append(body,'rc-md-header')
        name.append(icon(doc,'file',15))
        append(name,'',node.file+(node.subpath||''),'span')
      } else entry.stripe=append(body,'rc-text-accent')
      renderNote(entry,node,body)
    } else if(node.type==='file') void renderFile(entry,node,body)
    return entry
  }
  function placeNode(el,r){
    el.style.left=r.x+'px'; el.style.top=r.y+'px'
    el.style.width=Math.max(1,r.width)+'px'
    el.style.height=Math.max(1,r.height)+'px'
  }
  function syncShape(entry,node,r){
    const hideText=s.editingShape===node.id
    const stamp=JSON.stringify([r.width,r.height,node.color,node.text,node.excalidraw,node.excalidrawBoundText,isDarkSurface(root),s.themeId,hideText])
    if(stamp!==entry.stamp){entry.stamp=stamp;renderShape(entry.body,node,core,s.palette,{hideText})}
  }
  function updateEntry(entry,node,r){
    const {el}=entry, group=node.type==='group', spec=specOf(node)
    el.hidden=s.hidden.has(node.id)
    placeNode(el,r)
    entry.el.classList.toggle('rc-selected',s.selected.has(node.id))
    const editableCard=!group&&!isDrawing(node)&&!spec&&!isCanvas(node)&&!isBase(node)&&
      !isShape(node)&&(node.type==='text'||(markdown(node)&&!node.subpath&&!host.readOnly))
    el.classList.toggle('rc-editable-card',editableCard)
    el.classList.toggle('rc-node-neighbor',Boolean(s.connected?.neighbors?.has(node.id)))
    el.classList.toggle('rc-search-hit',Boolean(s.searchHits?.has(node.id)))
    el.classList.toggle('rc-search-current',s.searchCurrent?.kind==='node'&&s.searchCurrent.id===node.id)
    const mmCollapsed=Boolean(node.collapsed)
    el.classList.toggle('rc-mm-collapsed',mmCollapsed)
    const sideRaw=node.type!=='group'?s.mmParents?.get(node.id):null
    const mmSides=Array.isArray(sideRaw)?sideRaw:sideRaw?[sideRaw]:null
    if(mmSides?.length){
      const count=s.mmCounts?.get(node.id)||0
      const list=entry.mmToggles??=[]
      while(list.length>mmSides.length)list.pop().remove()
      for(let i=0;i<mmSides.length;i++){
        let btn=list[i]
        if(!btn){
          btn=append(el,'rc-mm-toggle',null,'button')
          btn.type='button'
          btn.dataset.interactive=''
          list.push(btn)
        }
        btn.dataset.mmCollapse=node.id
        btn.dataset.side=mmSides[i]
        btn.dataset.collapsed=String(mmCollapsed)
        btn.textContent=mmCollapsed?(count>0?'+'+count:'+'):'−'
        const label=mmCollapsed?`展开子树（已折叠 ${count} 个节点） · Ctrl+/`:'折叠子树 · Ctrl+/'
        btn.title=label
        btn.setAttribute('aria-label',label)
      }
    }else if(entry.mmToggles?.length){
      while(entry.mmToggles.length)entry.mmToggles.pop().remove()
    }
    const foldableCard=!group&&!isDrawing(node)&&(spec||isCanvas(node)||isBase(node)||!isShape(node))
    const cardFolded=foldableCard&&Boolean(node.runeFolded)
    const showCardFoldBtn=foldableCard&&(cardFolded?r.width>=90:(r.width>=110&&r.height>=64))
    el.classList.toggle('rc-card-folded',cardFolded)
    el.classList.toggle('rc-card-fold-compact',cardFolded&&!showCardFoldBtn)
    if(foldableCard){
      if(!entry.cardFoldBtn){
        const fbtn=append(el,'rc-card-fold',null,'button')
        fbtn.type='button'
        fbtn.dataset.interactive=''
        entry.cardFoldBtn=fbtn
      }
      entry.cardFoldBtn.hidden=!showCardFoldBtn
      entry.cardFoldBtn.dataset.cardFold=node.id
      if(entry.cardFoldState!==cardFolded){
        entry.cardFoldState=cardFolded
        entry.cardFoldBtn.replaceChildren(icon(doc,cardFolded?'right':'down',14))
        const tip=cardFolded?'展开卡片':'折叠卡片为标题栏'
        entry.cardFoldBtn.title=tip
        entry.cardFoldBtn.setAttribute('aria-label',tip)
      }
      if(cardFolded){
        if(!entry.cardFoldBar){
          const bar=append(entry.body,'rc-card-fold-bar')
          bar.append(icon(doc,node.type==='link'?'link':node.type==='file'?'file':'note',15))
          entry.cardFoldLabel=append(bar,'','','span')
          entry.cardFoldBar=bar
        }
        entry.cardFoldLabel.textContent=cardFoldTitle(node)
      }
    }else if(entry.cardFoldBtn){
      entry.cardFoldBtn.remove()
      entry.cardFoldBtn=null
    }
    if(entry.baseSource){
      const src=s.drafts.get(node.file)??s.originals.get(node.file)
      if(src!=null&&entry.baseSource.textContent!==src)entry.baseSource.textContent=src
    }
    if(spec)entry.embed.set(spec)
    else if(!isCanvas(node)&&!isBase(node)&&!isDrawing(node)&&isShape(node)){
      syncShape(entry,node,r)
      return
    }
    const color=colorOf(node.color,group?'#478881':'',s.palette)
    el.style.setProperty('--outline',color?'color-mix(in srgb,'+color+' 52%,var(--rc-line))':'var(--rc-line)')
    el.style.backgroundColor=isDrawing(node)?'transparent':group ? 'color-mix(in srgb,'+(color||'#478881')+' 10%,transparent)' :
      node.color ? 'color-mix(in srgb,'+color+' 10%,var(--rc-card,white))' : 'var(--rc-card,white)'
    if(entry.title) {
      entry.title.textContent=node.label||'分组'
      const folded=s.collapsed.has(node.id)
      if(folded!==entry.folded) {
        entry.folded=folded
        entry.flip.replaceChildren(icon(doc,folded?'right':'down',16))
      }
      if(entry.foldCount){
        const count=folded?(s.collapsedCounts?.get(node.id)??s.collapsed.get(node.id)?.size??0):0
        entry.foldCount.hidden=!folded||count<=0
        if(!entry.foldCount.hidden)entry.foldCount.textContent=count+' 项'
      }
    }
    if(entry.stripe){entry.stripe.hidden=!node.color;entry.stripe.style.backgroundColor=color}
    if(entry.note && s.active!==node.id)entry.note.setText(source(node)||'')
    if(entry.note)syncDynamicNote(entry,node)
    if(node.excalidraw?.type==='image' && Number.isFinite(node.excalidraw.angle)) el.style.transform='rotate('+node.excalidraw.angle+'rad)'
  }
  function isUnbakedHeavyCard(node, runeActive) {
    if (!runeActive || typeof host?.hasCachedNote !== 'function') return false
    if (!node || isShape(node) || specOf(node) || isDrawing(node) || isCanvas(node) || isBase(node)) return false
    if (node.type === 'text') return !host.hasCachedNote(node, node.text || '')
    if (markdown(node) && !node.subpath) {
      const raw = source(node)
      if (raw == null) return false
      return !host.hasCachedNote(node, raw)
    }
    return false
  }
  function arrange(viewportOnly=false,nav=null) {
    syncImages()
    const drag=s.gesture?.geometry
    // 首帧同步选择状态，此后的拖动不会改变图层顺序，只写选区几何。
    if(!viewportOnly&&drag&&currentDrag===drag){
      indexedNodes=s.nodes
      for(const i of drag.nodes){
        const node=s.nodes[i],entry=entries.get(node.id),r=s.display(node)
        byId.set(node.id,node)
        if(!entry)continue
        placeNode(entry.el,r)
        if(s.gesture.kind==='resize'&&!entry.embed&&isShape(node))syncShape(entry,node,r)
      }
      return
    }
    syncById()
    if(!viewportOnly)currentDrag=drag
    const virtualize=shouldVirtualize()
    const runeActive=Boolean(surface?.active?.())
    const margins=virtualize?viewportMargins(s.w,s.h):null
    const keepSelected=s.selected.size<=KEEP_SELECTED_LIMIT
    const dragIds=drag?.nodes?.length&&drag.nodes.length<=KEEP_SELECTED_LIMIT
      ? new Set(drag.nodes.map(i=>s.nodes[i]?.id).filter(Boolean)) : null
    const ctx=virtualize?{
      w:s.w,h:s.h,camera:s.camera,runeActive,activeId:s.active,keepSelected,margins,
      rect:null,mounted:false,hidden:false,selected:false,dragging:false,keepAlive:false,lodKind:null
    }:null
    for(const [id,e] of entries){
      const node=byId.get(id)
      if(!node||batch?.has(id)){remove(e);entries.delete(id);continue}
      if(!virtualize)continue
      ctx.rect=s.display(node)
      ctx.mounted=true
      ctx.hidden=s.hidden.has(id)
      ctx.selected=s.selected.has(id)
      ctx.dragging=Boolean(dragIds?.has(id))
      ctx.keepAlive=isKeepAlive(e,node)
      ctx.lodKind=lodKindOf(node,lodHelpers)
      if(!shouldMountNode(node,ctx)){remove(e);entries.delete(id)}
    }
    let iterNodes=s.nodes
    if(viewportOnly&&virtualize&&!drag&&s.nodes.length>256){
      syncSpatial()
      const invZ=1/Math.max(1e-4,s.camera.z)
      const pad=margins.out
      const worldBox={
        x:(-pad-s.camera.x)*invZ,
        y:(-pad-s.camera.y)*invZ,
        width:(s.w+pad*2)*invZ,
        height:(s.h+pad*2)*invZ,
      }
      const candidateSet=new Set()
      nodeSpatial.queryRect(worldBox,idx=>{candidateSet.add(idx)})
      for(const id of entries.keys()){
        const idx=indexById.get(id)
        if(idx!=null)candidateSet.add(idx)
      }
      if(s.active!=null){
        const idx=indexById.get(s.active)
        if(idx!=null)candidateSet.add(idx)
      }
      if(keepSelected&&s.selected.size){
        for(const id of s.selected){
          const idx=indexById.get(id)
          if(idx!=null)candidateSet.add(idx)
        }
      }
      const sorted=[...candidateSet]
      if(sorted.length>1)sorted.sort((a,b)=>a-b)
      iterNodes=sorted.map(i=>s.nodes[i]).filter(Boolean)
    }
    let previous=null, mountedThisFrame=0, freshHeavyMounted=0, mountBudgetExceeded=false
    const arrangeStart=virtualize?nowMs():0
    for(const node of iterNodes){
      if(batch?.has(node.id))continue
      let entry=entries.get(node.id)
      if(virtualize&&!entry){
        ctx.rect=s.display(node)
        ctx.mounted=false
        ctx.hidden=s.hidden.has(node.id)
        ctx.selected=s.selected.has(node.id)
        ctx.dragging=Boolean(dragIds?.has(node.id))
        ctx.keepAlive=false
        ctx.lodKind=lodKindOf(node,lodHelpers)
        if(!shouldMountNode(node,ctx))continue
        // 缓存优先 + 速度自适应新卡限烘：命中 LRU 冻结 HTML 当帧无限制直出，全新未缓存卡在高速飞掠时跳过过客、慢移限烘 1 张、停手全速补齐。
        if(s.active!==node.id){
          const unbakedHeavy=isUnbakedHeavyCard(node,runeActive)
          if(unbakedHeavy){
            if(nav?.fastFly){
              mountBudgetExceeded=true
              continue
            }
            if(nav?.moving){
              if(freshHeavyMounted>=1||nowMs()-arrangeStart>=2.5){
                mountBudgetExceeded=true
                continue
              }
            }else if(freshHeavyMounted>=6&&nowMs()-arrangeStart>=8){
              mountBudgetExceeded=true
              continue
            }
          }else if(typeof host?.hasCachedNote==='function'){
            if(mountedThisFrame>=48&&nowMs()-arrangeStart>=10){
              mountBudgetExceeded=true
              continue
            }
          }else{
            const minBatch=host?.mountNote?6:16
            const budgetMs=host?.mountNote?7:12
            if(mountedThisFrame>=minBatch&&nowMs()-arrangeStart>=budgetMs){
              mountBudgetExceeded=true
              continue
            }
          }
          if(unbakedHeavy)freshHeavyMounted++
        }
      }
      const fresh=!entry
      if(viewportOnly&&!fresh){
        previous=entry.el
        continue
      }
      const spec=specOf(node)
      const signature=JSON.stringify([node.type,node.file,node.url,spec?spec.type:node.subpath,node.background,node.backgroundStyle,!spec&&isShape(node)])
      if(entry && entry.signature!==signature) {remove(entry);entries.delete(node.id);entry=null}
      if(!entry){
        entry=makeEntry(node,signature,spec)
        entries.set(node.id,entry)
        mountedThisFrame++
      }
      const {el}=entry
      const pred=previous ? previous.nextElementSibling : nodes.firstElementChild
      // 不重复挂载 video，层级变更时才挪动已有元素。
      if(pred!==el) (nodes.insertBefore ? nodes.insertBefore(el,pred) : nodes.appendChild(el))
      previous=el
      updateEntry(entry,node,s.display(node))
    }
    syncCam={x:s.camera.x,y:s.camera.y,z:s.camera.z,w:s.w,h:s.h}
    syncRune=runeActive
    syncPending=mountBudgetExceeded
    if(!viewportOnly){spatialValid=false;edgeCacheValid=false}
    if(mountBudgetExceeded)actions.repaint?.(false)
  }
  function resolve(id) {
    syncById()
    if(s.hidden.has(id)){
      const proxy=s.hidden.get(id)
      return proxy?byId.get(proxy):null
    }
    return byId.get(id)
  }
  function getCurve(edge) {
    const a=resolve(edge.fromNode), b=resolve(edge.toNode)
    if(!a||!b||a.id===b.id)return null
    return curve(s.display(a),s.display(b),a.id===edge.fromNode?edge.fromSide:null,b.id===edge.toNode?edge.toSide:null)
  }
  function syncEdgeSpatial() {
    const drag=s.gesture?.geometry??null
    if(edgeCacheValid&&!drag&&edgeCacheNodes===s.nodes&&edgeCacheEdges===s.edges&&edgeCacheFolds===s.foldVersion)return
    syncById()
    const list=s.edges
    cachedCurves=new Array(list.length)
    edgeSpatial.build(list,(edge,i)=>{
      const c=getCurve(edge)
      cachedCurves[i]=c
      if(!c)return null
      const minX=Math.min(c.p.x,c.q.x,c.c.x,c.d.x)
      const minY=Math.min(c.p.y,c.q.y,c.c.y,c.d.y)
      const maxX=Math.max(c.p.x,c.q.x,c.c.x,c.d.x)
      const maxY=Math.max(c.p.y,c.q.y,c.c.y,c.d.y)
      return {x:minX,y:minY,width:maxX-minX,height:maxY-minY}
    })
    edgeCacheNodes=s.nodes
    edgeCacheEdges=s.edges
    edgeCacheFolds=s.foldVersion
    edgeCacheValid=!drag
  }
  function queryEdgesInBox(worldBox,fn) {
    syncEdgeSpatial()
    const hits=[]
    edgeSpatial.queryRect(worldBox,idx=>hits.push(idx))
    if(hits.length>1)hits.sort((a,b)=>a-b)
    for(let i=0;i<hits.length;i++){
      const idx=hits[i]
      fn(idx,cachedCurves[idx])
    }
  }
  function resolveEdgeGeometry(edge,rec) {
    const a=resolve(edge.fromNode), b=resolve(edge.toNode)
    if(!a||!b||a.id===b.id)return null
    const ra=s.display(a), rb=s.display(b)
    const fromSide=a.id===edge.fromNode?edge.fromSide:null
    const toSide=b.id===edge.toNode?edge.toSide:null
    if(rec&&rec.edgeRef===edge&&rec.fromId===a.id&&rec.toId===b.id&&
      rec.fromX===ra.x&&rec.fromY===ra.y&&rec.fromW===ra.width&&rec.fromH===ra.height&&
      rec.toX===rb.x&&rec.toY===rb.y&&rec.toW===rb.width&&rec.toH===rb.height&&
      rec.fromSide===fromSide&&rec.toSide===toSide&&rec.curve&&rec.geo){
      return {curve:rec.curve,geo:rec.geo}
    }
    const c=curve(ra,rb,fromSide,toSide)
    if(!c)return null
    const geo=buildEdgeGeometry(c,edge)
    if(rec){
      rec.edgeRef=edge;rec.fromId=a.id;rec.toId=b.id
      rec.fromX=ra.x;rec.fromY=ra.y;rec.fromW=ra.width;rec.fromH=ra.height
      rec.toX=rb.x;rec.toY=rb.y;rec.toW=rb.width;rec.toH=rb.height
      rec.fromSide=fromSide;rec.toSide=toSide
      rec.curve=c;rec.geo=geo
    }
    return {curve:c,geo}
  }
  function syncPooledWire(rec,b,geo,edge,active=false,visual=true) {
    const raw=edge.excalidraw
    const native=hasCustomEdgeStyle(edge)
    const d=geo.d
    const mid=geo.mid
    const connEdges=s.connected?.edges
    const hasFocus=Boolean(connEdges&&connEdges.size>0)
    const searchHitEdge=edge.id!=null&&s.searchCurrent?.kind==='edge'&&s.searchCurrent.id===edge.id
    const focused=searchHitEdge||(hasFocus&&edge.id!=null&&connEdges.has(edge.id))
    const dimmed=hasFocus&&!active&&!focused
    const tint=(active||focused)?'var(--rc-accent, #22675e)':colorOf(edge.color,'var(--rc-dim, #899d99)',s.palette)
    const scale=clamp(Math.sqrt(s.camera.z),.55,2)/s.camera.z
    const width=raw&&Number.isFinite(raw.strokeWidth)?clamp(raw.strokeWidth,.5,24):null
    const mult=edgeWidthMultiplier(geo.thickness)
    const dash=edgeDashArray(geo.dash,scale)
    const wireClass=focused?'rc-wire-focus':dimmed?'rc-wire-dim':''
    const csmClasses=edgeStyleClasses(edge,s.edgeMenuConfig)
    const groupCls=['rc-edge-group',...csmClasses,wireClass].filter(Boolean).join(' ')
    const group=rec.group
    if(rec.groupCls!==groupCls){
      group.setAttribute('class',groupCls)
      rec.groupCls=groupCls
    }
    if(rec.tint!==tint){
      group.style?.setProperty?.('--canvas-color',tint)
    }
    const wantHit=edge.id!=null
    const hitW=(s.touchMode?26:14)/s.camera.z
    if(wantHit){
      if(!rec.hit){
        const hit=svg(doc,'path',{d,class:'rc-link-hit',fill:'none',stroke:'transparent','stroke-width':hitW})
        hit.dataset.edge=edge.id
        safeInsertBefore(group,hit,group.firstElementChild||null)
        rec.hit=hit
        rec.hitD=d;rec.hitW=hitW;rec.hitEdgeId=edge.id
      }else{
        if(rec.hitD!==d){rec.hit.setAttribute('d',d);rec.hitD=d}
        if(rec.hitW!==hitW){rec.hit.setAttribute('stroke-width',String(hitW));rec.hitW=hitW}
        if(rec.hitEdgeId!==edge.id){rec.hit.dataset.edge=edge.id;rec.hitEdgeId=edge.id}
      }
    }else if(rec.hit){
      safeRemove(rec.hit)
      rec.hit=null;rec.hitD=null;rec.hitW=null;rec.hitEdgeId=null
    }
    const showVisual=Boolean(visual||native||focused||csmClasses.length)
    if(showVisual){
      const strokeW=width?Math.max(width,scale*(active||focused?2.5:1.6)):scale*(active?2.8:focused?2.5:1.85)*mult
      const linecap=geo.dash==='dashed'?'butt':'round'
      const displayCls=['canvas-display-path',(native||csmClasses.length)?'rc-native-wire':'',focused?'rc-wire-focus':''].filter(Boolean).join(' ')
      if(!rec.display){
        const attrs={
          d,stroke:tint,'stroke-width':strokeW,
          fill:'none','stroke-linecap':linecap,'stroke-linejoin':'round',class:displayCls
        }
        if(dash)attrs['stroke-dasharray']=dash
        const displayPath=svg(doc,'path',attrs)
        displayPath.style?.setProperty?.('--rc-wire-stroke',tint)
        displayPath.style?.setProperty?.('--rc-wire-width',strokeW+'px')
        safeInsertBefore(group,displayPath,rec.startArrow||rec.endArrow||rec.labelGroup||null)
        rec.display=displayPath
        rec.dispD=d;rec.dispCls=displayCls;rec.dispStroke=tint;rec.dispW=strokeW;rec.dispCap=linecap;rec.dispDash=dash
      }else{
        const dp=rec.display
        if(rec.dispD!==d){dp.setAttribute('d',d);rec.dispD=d}
        if(rec.dispCls!==displayCls){dp.setAttribute('class',displayCls);rec.dispCls=displayCls}
        if(rec.dispStroke!==tint){
          dp.setAttribute('stroke',tint)
          dp.style?.setProperty?.('--rc-wire-stroke',tint)
          rec.dispStroke=tint
        }
        if(rec.dispW!==strokeW){
          dp.setAttribute('stroke-width',String(strokeW))
          dp.style?.setProperty?.('--rc-wire-width',strokeW+'px')
          rec.dispW=strokeW
        }
        if(rec.dispCap!==linecap){dp.setAttribute('stroke-linecap',linecap);rec.dispCap=linecap}
        if(rec.dispDash!==dash){
          if(dash)dp.setAttribute('stroke-dasharray',dash)
          else safeRemoveAttr(dp,'stroke-dasharray')
          rec.dispDash=dash
        }
      }
      const arrowSize=10*scale*Math.min(1.6,1+(mult-1)*0.28)
      const wantStart=edge.fromEnd==='arrow'
      if(wantStart){
        const pts=arrowPointsFromDir(b.p,geo.startDir[0],geo.startDir[1],arrowSize)
        if(!rec.startArrow){
          const poly=svg(doc,'polygon',{points:pts,fill:tint})
          safeInsertBefore(group,poly,rec.endArrow||rec.labelGroup||null)
          rec.startArrow=poly;rec.startPts=pts;rec.startFill=tint
        }else{
          if(rec.startPts!==pts){rec.startArrow.setAttribute('points',pts);rec.startPts=pts}
          if(rec.startFill!==tint){rec.startArrow.setAttribute('fill',tint);rec.startFill=tint}
        }
      }else if(rec.startArrow){
        safeRemove(rec.startArrow);rec.startArrow=null;rec.startPts=null;rec.startFill=null
      }
      const wantEnd=edge.toEnd!=='none'
      if(wantEnd){
        const pts=arrowPointsFromDir(b.q,geo.endDir[0],geo.endDir[1],arrowSize)
        if(!rec.endArrow){
          const poly=svg(doc,'polygon',{points:pts,fill:tint})
          safeInsertBefore(group,poly,rec.labelGroup||null)
          rec.endArrow=poly;rec.endPts=pts;rec.endFill=tint
        }else{
          if(rec.endPts!==pts){rec.endArrow.setAttribute('points',pts);rec.endPts=pts}
          if(rec.endFill!==tint){rec.endArrow.setAttribute('fill',tint);rec.endFill=tint}
        }
      }else if(rec.endArrow){
        safeRemove(rec.endArrow);rec.endArrow=null;rec.endPts=null;rec.endFill=null
      }
    }else{
      if(rec.display){safeRemove(rec.display);rec.display=null;rec.dispD=null;rec.dispCls=null;rec.dispStroke=null;rec.dispW=null;rec.dispCap=null;rec.dispDash=null}
      if(rec.startArrow){safeRemove(rec.startArrow);rec.startArrow=null;rec.startPts=null;rec.startFill=null}
      if(rec.endArrow){safeRemove(rec.endArrow);rec.endArrow=null;rec.endPts=null;rec.endFill=null}
    }
    const wantLabel=Boolean(edge.label&&s.editingEdge!==edge.id)
    if(wantLabel){
      const compact=s.preferences?.compactEdgeLabels&&!active&&!focused&&edge.label.length>14
      const displayLabel=compact?edge.label.slice(0,12)+'…':edge.label
      const w=18+Array.from(displayLabel).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)
      const tf='translate('+mid.x+' '+mid.y+')'
      const op=focused?.85:.45
      if(!rec.labelGroup){
        const g=svg(doc,'g',{transform:tf,'pointer-events':'all',cursor:'pointer'})
        if(edge.id!=null)g.dataset.edge=edge.id
        const rectEl=svg(doc,'rect',{x:-w/2,y:-11,width:w,height:22,rx:8,fill:'var(--rc-paper, #f6f7f4)',stroke:tint,'stroke-opacity':op})
        const labelEl=svg(doc,'text',{'text-anchor':'middle',y:4,fill:tint,'font-size':12,'font-weight':600})
        labelEl.textContent=displayLabel
        g.append(rectEl,labelEl)
        group.append(g)
        rec.labelGroup=g;rec.labelRect=rectEl;rec.labelText=labelEl
        rec.labelTf=tf;rec.labelStr=displayLabel;rec.labelW=w;rec.labelStroke=tint;rec.labelOp=op;rec.labelEdgeId=edge.id
      }else{
        if(rec.labelTf!==tf){rec.labelGroup.setAttribute('transform',tf);rec.labelTf=tf}
        if(rec.labelEdgeId!==edge.id){
          if(edge.id!=null)rec.labelGroup.dataset.edge=edge.id
          else delete rec.labelGroup.dataset.edge
          rec.labelEdgeId=edge.id
        }
        if(rec.labelW!==w){
          rec.labelRect.setAttribute('x',String(-w/2))
          rec.labelRect.setAttribute('width',String(w))
          rec.labelW=w
        }
        if(rec.labelStroke!==tint){
          rec.labelRect.setAttribute('stroke',tint)
          rec.labelText.setAttribute('fill',tint)
          rec.labelStroke=tint
        }
        if(rec.labelOp!==op){rec.labelRect.setAttribute('stroke-opacity',String(op));rec.labelOp=op}
        if(rec.labelStr!==displayLabel){rec.labelText.textContent=displayLabel;rec.labelStr=displayLabel}
      }
    }else if(rec.labelGroup){
      safeRemove(rec.labelGroup)
      rec.labelGroup=rec.labelRect=rec.labelText=null
      rec.labelTf=rec.labelStr=rec.labelW=rec.labelStroke=rec.labelOp=rec.labelEdgeId=null
    }
    rec.tint=tint
  }
  function drawWire(layer,b,edge,active=false,visual=true) {
    const raw=edge.excalidraw
    const native=hasCustomEdgeStyle(edge)
    const geo=buildEdgeGeometry(b,edge)
    const d=geo.d
    const mid=geo.mid
    const connEdges=s.connected?.edges
    const hasFocus=Boolean(connEdges&&connEdges.size>0)
    const searchHitEdge=edge.id!=null&&s.searchCurrent?.kind==='edge'&&s.searchCurrent.id===edge.id
    const focused=searchHitEdge||(hasFocus&&edge.id!=null&&connEdges.has(edge.id))
    const dimmed=hasFocus&&!active&&!focused
    const tint=(active||focused)?'var(--rc-accent, #22675e)':colorOf(edge.color,'var(--rc-dim, #899d99)',s.palette)
    const scale=clamp(Math.sqrt(s.camera.z),.55,2)/s.camera.z
    const width=raw&&Number.isFinite(raw.strokeWidth)?clamp(raw.strokeWidth,.5,24):null
    const mult=edgeWidthMultiplier(geo.thickness)
    const dash=edgeDashArray(geo.dash,scale)
    const wireClass=focused?'rc-wire-focus':dimmed?'rc-wire-dim':''
    const csmClasses=edgeStyleClasses(edge,s.edgeMenuConfig)
    const groupCls=['rc-edge-group',...csmClasses,wireClass].filter(Boolean).join(' ')
    const group=svg(doc,'g',{class:groupCls})
    group.style?.setProperty?.('--canvas-color',tint)
    if(edge.id!=null){
      const hit=svg(doc,'path',{d,class:'rc-link-hit',fill:'none',stroke:'transparent','stroke-width':(s.touchMode?26:14)/s.camera.z})
      hit.dataset.edge=edge.id
      group.append(hit)
    }
    if(visual||native||focused||csmClasses.length){
      const strokeW=width?Math.max(width,scale*(active||focused?2.5:1.6)):scale*(active?2.8:focused?2.5:1.85)*mult
      const pathAttrs={
        d,stroke:tint,'stroke-width':strokeW,
        fill:'none','stroke-linecap':geo.dash==='dashed'?'butt':'round','stroke-linejoin':'round'
      }
      if(dash)pathAttrs['stroke-dasharray']=dash
      // 透明度仅由外层 .rc-edge-group 统一承载，避免父子叠加导致 rc-wire-dim 变成 0.22²≈4.8% 隐形。
      const cls=['canvas-display-path',native?'rc-native-wire':'',focused?'rc-wire-focus':''].filter(Boolean).join(' ')
      pathAttrs.class=cls
      const displayPath=svg(doc,'path',pathAttrs)
      displayPath.style?.setProperty?.('--rc-wire-stroke',tint)
      displayPath.style?.setProperty?.('--rc-wire-width',strokeW+'px')
      group.append(displayPath)
      const arrowSize=10*scale*Math.min(1.6,1+(mult-1)*0.28)
      for(const [p,dir,on] of [[b.p,geo.startDir,edge.fromEnd==='arrow'],[b.q,geo.endDir,edge.toEnd!=='none']]) {
        if(on){
          const poly=svg(doc,'polygon',{points:arrowPointsFromDir(p,dir[0],dir[1],arrowSize),fill:tint})
          group.append(poly)
        }
      }
    }
    if(edge.label&&s.editingEdge!==edge.id){
      const compact=s.preferences?.compactEdgeLabels&&!active&&!focused&&edge.label.length>14
      const displayLabel=compact?edge.label.slice(0,12)+'…':edge.label
      const w=18+Array.from(displayLabel).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)
      const g=svg(doc,'g',{transform:'translate('+mid.x+' '+mid.y+')','pointer-events':'all',cursor:'pointer'})
      if(edge.id!=null)g.dataset.edge=edge.id
      g.append(svg(doc,'rect',{x:-w/2,y:-11,width:w,height:22,rx:8,fill:'var(--rc-paper, #f6f7f4)',stroke:tint,'stroke-opacity':focused?.85:.45}))
      const label=svg(doc,'text',{'text-anchor':'middle',y:4,fill:tint,'font-size':12,'font-weight':600})
      label.textContent=displayLabel
      g.append(label)
      group.append(g)
    }
    layer.append(group)
  }
  function resize(layer,x,y,id,isInk=false,dir='se',secondary=false){
    const n=(s.touchMode?18:(secondary?8.5:10))/s.camera.z
    const r=svg(doc,'rect',{
      x:x-n/2,y:y-n/2,width:n,height:n,rx:n/5,
      fill:secondary?'var(--rc-card, white)':'var(--rc-accent, #22675e)',
      stroke:secondary?'var(--rc-accent, #22675e)':'var(--rc-card, white)',
      'stroke-width':(secondary?1.6:1.2)/s.camera.z,
      class:'rc-resize rc-resize-'+dir+(secondary?' rc-resize-secondary':'')
    })
    if(isInk)r.dataset.inkResize=''
    else { r.dataset.resize=id; r.dataset.resizeDir=dir }
    layer.append(r)
  }
  function resizeEdges(layer,r,id){
    const sw=(s.touchMode?16:8)/s.camera.z
    const segs=[
      ['n',r.x,r.y,r.x+r.width,r.y],
      ['s',r.x,r.y+r.height,r.x+r.width,r.y+r.height],
      ['w',r.x,r.y,r.x,r.y+r.height],
      ['e',r.x+r.width,r.y,r.x+r.width,r.y+r.height],
    ]
    for(const [dir,x1,y1,x2,y2] of segs){
      const line=svg(doc,'line',{
        x1,y1,x2,y2,stroke:'transparent','stroke-width':sw,
        class:'rc-resize-edge rc-resize-'+dir
      })
      line.dataset.resize=id
      line.dataset.resizeDir=dir
      layer.append(line)
    }
  }
  function knob(layer,p,id,side,focus=false,edge=null,end='',hoverOnly=false){
    const unit=1/s.camera.z
    const radius=(s.touchMode?(focus?10:7.5):(focus?8:5))*unit
    if(s.touchMode){
      const halo=svg(doc,'circle',{cx:p.x,cy:p.y,r:16*unit,fill:'transparent',class:'rc-knob'})
      halo.dataset.port=id; halo.dataset.side=side
      if(edge){halo.dataset.rewire=edge.id;halo.dataset.end=end}
      layer.append(halo)
    }
    const c=svg(doc,'circle',{cx:p.x,cy:p.y,r:radius,fill:focus?'var(--rc-accent, #22675e)':'var(--rc-card, white)',stroke:'var(--rc-accent, #22675e)','stroke-width':1.8*unit,class:hoverOnly?'rc-knob rc-knob-hover':'rc-knob'})
    c.dataset.port=id; c.dataset.side=side
    if(edge){c.dataset.rewire=edge.id;c.dataset.end=end}
    layer.append(c)
  }
  function drawGuides(layer,guides,unit){
    const {box}=guides
    const group=svg(doc,'g',{class:'rc-guides','pointer-events':'none'})
    const badges=[]
    const accent='var(--rc-accent, #22675e)',tint='#a569bd',centerTint='#2898e0'
    const line=(x1,y1,x2,y2,stroke,dashed=false,dash='4 3')=>{
      const el=svg(doc,'line',{x1,y1,x2,y2,stroke,'stroke-width':unit})
      if(dashed){
        const [a,b]=dash.split(' ').map(Number)
        el.setAttribute('stroke-dasharray',a*unit+' '+b*unit)
      }
      group.append(el)
    }
    // 线和端点使用世界坐标，标签保持恒定的屏幕字号和留白。
    function badge(text,x,y,color,kind){
      const width=text.length*7+14
      const screen=s.camera.screen({x,y})
      const point=s.camera.world({
        x:clamp(screen.x,width/2+4,s.w-width/2-4),y:clamp(screen.y,14,s.h-14)
      })
      const tag=svg(doc,'g',{class:'rc-guide-'+kind,transform:'translate('+point.x+' '+point.y+') scale('+unit+')'})
      const label=svg(doc,'text',{'text-anchor':'middle','font-size':11.5,'font-weight':600,fill:'white',y:4})
      label.textContent=text
      tag.append(svg(doc,'rect',{x:-width/2,y:-10,width,height:20,rx:6,fill:color}),label)
      badges.push(tag)
    }
    function renderGuide(axis,guide){
      const vertical=axis==='x'
      const cross=vertical?'y':'x',size=vertical?'height':'width'
      const {at,refs,kind}=guide
      const isCenter=kind==='center'
      const from=box[cross],to=from+box[size]
      let low=from,high=to
      for(const other of refs){
        const a=other[cross],b=a+other[size]
        low=Math.min(low,a);high=Math.max(high,b)
        const start=Math.min(to,b),end=Math.max(from,a)
        if(end-start<.5)continue
        const mid=(start+end)/2
        const label=String(Math.round((end-start)*10)/10)
        const markerColor=isCenter?centerTint:tint
        if(vertical)badge(label,at+24*unit,mid,markerColor,'gap')
        else badge(label,mid,at-14*unit,markerColor,'gap')
        for(const k of [start,end]){
          if(vertical)line(at-4*unit,k,at+4*unit,k,markerColor)
          else line(k,at-4*unit,k,at+4*unit,markerColor)
        }
      }
      const stroke=isCenter?centerTint:refs.length?tint:accent
      if(vertical)line(at,low-12*unit,at,high+12*unit,stroke,true,isCenter?'5.5 3.5':'4 3')
      else line(low-12*unit,at,high+12*unit,at,stroke,true,isCenter?'5.5 3.5':'4 3')
      if(isCenter){
        const cx=box.x+box.width/2, cy=box.y+box.height/2
        const pts=[vertical?[at,cy]:[cx,at],...refs.map(o=>vertical?[at,o.y+o.height/2]:[o.x+o.width/2,at])]
        for(const [px,py] of pts){
          group.append(svg(doc,'circle',{
            cx:px,cy:py,r:3*unit,fill:'var(--rc-card, white)',stroke:centerTint,'stroke-width':1.5*unit,class:'rc-guide-center-dot'
          }))
        }
      }
    }
    for(const axis of ['x','y']){
      const guide=guides[axis]
      if(!guide)continue
      renderGuide(axis,guide)
      if(Array.isArray(guide.extra)){
        for(const extra of guide.extra)renderGuide(axis,extra)
      }
    }
    const below=box.y+box.height+22*unit
    const y=s.camera.screen({x:0,y:below}).y<s.h-14?below:box.y-22*unit
    badge(Math.round(box.width)+' × '+Math.round(box.height),box.x+box.width/2,y,accent,'size')
    group.append(...badges)
    layer.append(group)
  }
  function drawEdges(full=true,moving=false) {
    const controls=doc.createDocumentFragment()
    const unit=1/s.camera.z
    const g=s.gesture
    const runeActive=Boolean(surface?.active?.())
    const farEdgeLod=runeActive&&s.camera.z<0.18&&s.edges.length>400
    const wireReuse=g?.kind==='wire'&&g.moved&&g.wiresDrawn&&lastScale===s.camera.z
    const zoomJumped=!wireCam||(wireCam.z>0&&(s.camera.z/wireCam.z>1.25||s.camera.z/wireCam.z<0.8))
    const staleHeavyWires=wireEntries.size>256&&(farEdgeLod||zoomJumped)
    // Rune 激活且缩放/平移进行中时，视觉连线由 WebGPU 实时绘制，停稳后再刷新 SVG 命中层；
    // 若残留大量屏外 SVG 边且大幅缩放/进入远景 LOD，立即卸载以防拖慢近景合成。
    const skipWires=wireReuse||(!staleHeavyWires&&!full&&moving&&runeActive&&g?.kind!=='wire')
    const detaching=g?.kind==='move'&&g.moved?g.detachEdges:null
    const replacing=g?.kind==='move'&&g.moved&&g.autoLink?.replaceEdgeIds?.size?g.autoLink.replaceEdgeIds:null
    const flippingEdgeId=g?.kind==='move'&&g.moved&&g.mindmapFlip?g.mindmapFlip.edgeId:null
    if(!skipWires){
      const visibleKeys=new Set()
      const ordered=[]
      const edgesChanged=lastWireEdges!==s.edges
      let allKeys=null
      if(edgesChanged){
        allKeys=new Set()
        for(let idx=0;idx<s.edges.length;idx++){
          allKeys.add(s.edges[idx].id??('__idx_'+idx))
        }
        lastWireEdges=s.edges
      }
      const connEdges=s.connected?.edges
      const searchEdgeId=s.searchCurrent?.kind==='edge'?s.searchCurrent.id:null
      const processEdge=(idx,preCurve)=>{
        const edge=s.edges[idx]
        if(!edge)return
        const key=edge.id??('__idx_'+idx)
        if(visibleKeys.has(key))return
        if(edge===g?.edge&&g.moved)return
        const selected=edge.id===s.edge
        const focused=(searchEdgeId!=null&&edge.id===searchEdgeId)||Boolean(connEdges&&edge.id!=null&&connEdges.has(edge.id))
        if(farEdgeLod&&!selected&&!focused&&!hasCustomEdgeStyle(edge)&&!edgeStyleClasses(edge,s.edgeMenuConfig).length)return
        const existing=wireEntries.get(key)
        let resolved
        if(preCurve&&existing&&existing.edgeRef===edge&&existing.curve===preCurve&&existing.geo){
          resolved={curve:preCurve,geo:existing.geo}
        }else{
          resolved=resolveEdgeGeometry(edge,existing)
        }
        if(!resolved)return
        const {curve:b,geo}=resolved
        if(!selected&&!edgeInViewport(b,s.camera,s.w,s.h))return
        const willCut=Boolean(detaching?.has(edge.id)||replacing?.has(edge.id))
        if(willCut){
          controls.append(svg(doc,'path',{
            d:b.path,fill:'none',stroke:'var(--rc-danger, #ae4e42)','stroke-width':2.4*unit,
            'stroke-dasharray':6*unit+' '+4*unit,'stroke-linecap':'round',class:'rc-detach-wire','pointer-events':'none'
          }))
          return
        }
        if(flippingEdgeId!=null&&edge.id===flippingEdgeId){
          return
        }
        let rec=existing
        if(!rec){
          rec={key,group:svg(doc,'g',{})}
          wireEntries.set(key,rec)
          resolveEdgeGeometry(edge,rec)
        }
        syncPooledWire(rec,b,geo,edge,selected,!runeActive)
        visibleKeys.add(key)
        ordered.push(rec.group)
        if(selected){
          knob(controls,b.p,edge.fromNode,b.start,false,edge,'from')
          knob(controls,b.q,edge.toNode,b.end,false,edge,'to')
        }
      }
      if(!farEdgeLod&&s.edges.length>512&&!g?.geometry&&s.w>0&&s.h>0&&s.camera.z>0){
        const {x:ox,y:oy,z}=s.camera
        const worldBox={
          x:(-EDGE_MARGIN-ox)/z,
          y:(-EDGE_MARGIN-oy)/z,
          width:(s.w+EDGE_MARGIN*2)/z,
          height:(s.h+EDGE_MARGIN*2)/z,
        }
        queryEdgesInBox(worldBox,(idx,cachedCurve)=>processEdge(idx,cachedCurve))
        if(s.edge!=null){
          const selIdx=s.edges.findIndex(e=>e.id===s.edge)
          if(selIdx>=0)processEdge(selIdx,null)
        }
      }else{
        for(let idx=0;idx<s.edges.length;idx++)processEdge(idx,null)
      }
      for(const [key,rec] of wireEntries){
        if(!visibleKeys.has(key))safeRemove(rec.group)
        if(allKeys&&!allKeys.has(key))wireEntries.delete(key)
      }
      let cursor=wires.firstElementChild
      for(const group of ordered){
        if(group!==cursor)safeInsertBefore(wires,group,cursor)
        else cursor=cursor.nextElementSibling
      }
      wireCam={x:s.camera.x,y:s.camera.y,z:s.camera.z,w:s.w,h:s.h}
      wiresStale=false
    }else if(!wireReuse){
      if(s.edge!=null){
        const edge=s.edges.find(e=>e.id===s.edge)
        const b=edge&&getCurve(edge)
        if(b){
          knob(controls,b.p,edge.fromNode,b.start,false,edge,'from')
          knob(controls,b.q,edge.toNode,b.end,false,edge,'to')
        }
      }
      wiresStale=true
    }
    if(g?.kind==='wire'&&!g.suppressPreview){
      const fixed=s.display(byId.get(g.fixed))
      const free=g.magnet?s.display(byId.get(g.magnet.id)):{...g.to,width:0,height:0}
      const b=g.end==='from'?curve(free,fixed,g.magnet?.side,g.side):curve(fixed,free,g.side,g.magnet?.side)
      if(b)drawWire(controls,b,{fromEnd:g.edge?.fromEnd,toEnd:g.edge?.toEnd},true,true)
    } else if(s.pendingWire){
      const src=byId.get(s.pendingWire.fromNode)
      if(src){
        const fixed=s.display(src)
        const free={...s.pendingWire.to,width:0,height:0}
        const b=curve(fixed,free,s.pendingWire.fromSide,s.pendingWire.toSide)
        if(b)drawWire(controls,b,{toEnd:'arrow'},true,true)
        controls.append(svg(doc,'circle',{
          cx:s.pendingWire.to.x,cy:s.pendingWire.to.y,r:5.5*unit,
          fill:'var(--rc-card, white)',stroke:'var(--rc-accent, #22675e)','stroke-width':2.2*unit
        }))
      }
    }
    const showHovered=s.hovered&&!g&&s.tool==='select'&&!s.space&&!s.locked&&!s.polyline&&s.active!==s.hovered
    const controlsFor=g?.kind==='wire'
      ?(g.nearby??[g.fixed])
      :showHovered&&!s.selected.has(s.hovered)
        ?[...s.selected,s.hovered]
        :s.selected
    for(const id of controlsFor){
      const n=byId.get(id)
      if(!n||s.hidden.has(id)||s.active===id)continue
      const r=s.display(n)
      const isSelected=s.selected.has(id)
      const hoverOnly=!isSelected&&g?.kind!=='wire'
      if(isSelected&&batch?.has(id))controls.append(svg(doc,'rect',{...rectAttrs(r,unit),fill:'none',stroke:'var(--rc-accent, #22675e)','stroke-width':2*unit}))
      const canResize=isSelected&&!s.collapsed.has(id)&&!n.runeFolded
      const allResize=canResize&&s.preferences?.resizeMode!=='corner'
      if(allResize)resizeEdges(controls,r,id)
      for(const side of sides)knob(controls,anchor(r,side),id,side,g?.magnet?.id===id&&g.magnet.side===side,null,'',hoverOnly)
      if(canResize){
        if(allResize&&Math.min(r.width,r.height)*s.camera.z>=28){
          resize(controls,r.x,r.y,id,false,'nw',true)
          resize(controls,r.x+r.width,r.y,id,false,'ne',true)
          resize(controls,r.x,r.y+r.height,id,false,'sw',true)
        }
        resize(controls,r.x+r.width,r.y+r.height,id,false,'se',false)
      }
    }
    // 单选折线/箭头/多边形时渲染顶点拖拽手柄与线段中点插点手柄。
    if(s.selected.size===1&&!s.selectedInk.size&&(!g||g.kind==='vertex')){
      const onlyId=[...s.selected][0]
      const onlyNode=byId.get(onlyId)
      if(onlyNode&&!s.hidden.has(onlyId)&&s.active!==onlyId&&isEditablePolyline(onlyNode)){
        const info=shapeWorldPoints(onlyNode,core)
        if(info&&info.points.length>=2&&info.points.length<=64){
          const pts=info.points
          const segCount=info.closed?pts.length:pts.length-1
          for(let i=0;i<segCount;i++){
            const a=pts[i], b=pts[(i+1)%pts.length]
            if(Math.hypot(b[0]-a[0],b[1]-a[1])*s.camera.z<22)continue
            const mx=(a[0]+b[0])/2, my=(a[1]+b[1])/2
            const mid=svg(doc,'circle',{
              cx:mx,cy:my,r:(s.touchMode?6.5:4)*unit,fill:'var(--rc-card, white)',stroke:'var(--rc-accent, #22675e)',
              'stroke-width':1.4*unit,'fill-opacity':.9,'stroke-opacity':.75,class:'rc-midpoint-handle'
            })
            mid.dataset.midpointNode=onlyId
            mid.dataset.midpointIndex=String(i)
            controls.append(mid)
          }
          for(let i=0;i<pts.length;i++){
            const [vx,vy]=pts[i]
            const activeVertex=g?.kind==='vertex'&&g.index===i
            const dot=svg(doc,'circle',{
              cx:vx,cy:vy,r:(activeVertex?(s.touchMode?10:6.5):(s.touchMode?8.5:5.2))*unit,
              fill:activeVertex?'var(--rc-accent, #22675e)':'var(--rc-card, white)',
              stroke:'var(--rc-accent, #22675e)','stroke-width':2*unit,class:'rc-vertex-handle'
            })
            dot.dataset.vertexNode=onlyId
            dot.dataset.vertexIndex=String(i)
            controls.append(dot)
          }
        }
      }
    }
    // 活跃逐点折线/多边形绘制预览（已落折线 + 末尾橡皮筋 + 闭合吸附环）。
    if(s.polyline&&s.polyline.points.length){
      const poly=s.polyline
      const pts=poly.points
      const stroke=colorOf(s.color,'var(--rc-accent, #22675e)',s.palette)
      const sw=Math.max(s.width||2,1.5*unit)
      if(pts.length>=2){
        const fixedD=pts.map(([x,y],i)=>(i?'L':'M')+x+' '+y).join(' ')
        controls.append(svg(doc,'path',{
          d:fixedD,fill:'none',stroke,'stroke-width':sw,'stroke-linecap':'round','stroke-linejoin':'round',
          opacity:clamp(s.opacity??1,.15,1)
        }))
      }
      if(poly.cursor){
        const last=pts.at(-1), cur=poly.cursor
        const previewPts=poly.tool==='elbow-arrow'&&Math.abs(cur[0]-last[0])>1e-3&&Math.abs(cur[1]-last[1])>1e-3
          ?(Math.abs(cur[0]-last[0])>=Math.abs(cur[1]-last[1])?[last,[cur[0],last[1]],cur]:[last,[last[0],cur[1]],cur])
          :[last,cur]
        const rubberD=previewPts.map(([x,y],i)=>(i?'L':'M')+x+' '+y).join(' ')
        controls.append(svg(doc,'path',{
          d:rubberD,fill:'none',stroke:'var(--rc-accent, #22675e)','stroke-width':Math.max(1.8*unit,sw*.85),
          'stroke-dasharray':6*unit+' '+4*unit,'stroke-linecap':'round','stroke-linejoin':'round'
        }))
        if(['arrow','elbow-arrow','curve-arrow'].includes(poly.tool)){
          const from=previewPts.at(-2), to=previewPts.at(-1)
          const len=Math.hypot(to[0]-from[0],to[1]-from[1])
          if(len>4*unit){
            const ang=Math.atan2(to[1]-from[1],to[0]-from[0]), sz=12*unit
            const a1=[to[0]-sz*Math.cos(ang-.45),to[1]-sz*Math.sin(ang-.45)]
            const a2=[to[0]-sz*Math.cos(ang+.45),to[1]-sz*Math.sin(ang+.45)]
            controls.append(svg(doc,'path',{
              d:`M${a1[0]} ${a1[1]}L${to[0]} ${to[1]}L${a2[0]} ${a2[1]}`,
              fill:'none',stroke:'var(--rc-accent, #22675e)','stroke-width':Math.max(1.8*unit,sw*.85),
              'stroke-linecap':'round','stroke-linejoin':'round'
            }))
          }
        }
      }
      for(let i=0;i<pts.length;i++){
        const [px,py]=pts[i]
        const closing=i===0&&poly.snapClose
        controls.append(svg(doc,'circle',{
          cx:px,cy:py,r:(closing?8:4.5)*unit,
          fill:closing?'var(--rc-accent, #22675e)':'var(--rc-card, white)',
          stroke:'var(--rc-accent, #22675e)','stroke-width':(closing?2.4:1.8)*unit,'fill-opacity':closing?.35:1
        }))
      }
    }
    const inkBox=s.selectedInk.size&&bounds(s.strokes.filter(stroke=>s.selectedInk.has(stroke.id)).map(ink.bounds))
    if(inkBox) {
      controls.append(svg(doc,'rect',{...rectAttrs(inkBox,4*unit),fill:'none',stroke:'var(--rc-accent, #22675e)','stroke-width':unit}))
      resize(controls,inkBox.x+inkBox.width+4*unit,inkBox.y+inkBox.height+4*unit,'',true)
    }
    if(g?.marquee){
      const isRegion=g.kind==='region-box'
      const attrs={
        ...rectAttrs(g.marquee),
        fill:'var(--rc-accent, #22675e)',
        'fill-opacity':isRegion?.1:.12,
        stroke:'var(--rc-accent, #22675e)',
        'stroke-width':isRegion?1.8*unit:unit,
        class:isRegion?'rc-region-box':'',
      }
      if(isRegion)attrs['stroke-dasharray']=6*unit+' '+4*unit
      else if(g.marqueeIntersect)attrs['stroke-dasharray']=4.5*unit+' '+3*unit
      controls.append(svg(doc,'rect',attrs))
    } else if(s.pendingRegion){
      const r=s.pendingRegion
      controls.append(svg(doc,'rect',{
        ...rectAttrs(r),fill:'var(--rc-accent, #22675e)','fill-opacity':.1,
        stroke:'var(--rc-accent, #22675e)','stroke-width':1.8*unit,
        'stroke-dasharray':6*unit+' '+4*unit,class:'rc-region-box'
      }))
      drawGuides(controls,{box:r},unit)
    }
    if(s.altHover?.parentBox&&!g){
      const hb=s.altHover.parentBox
      const stroke=s.altHover.copy?'var(--rc-warn, #bf713d)':'var(--rc-accent, #22675e)'
      const rx=Math.min(12,Math.min(hb.width,hb.height)*.2)
      const hl=svg(doc,'g',{class:'rc-alt-hover','pointer-events':'none'})
      hl.append(svg(doc,'rect',{
        x:hb.x,y:hb.y,width:Math.max(4,hb.width),height:Math.max(4,hb.height),rx,
        fill:stroke,'fill-opacity':.14,stroke,'stroke-width':2.4*unit
      }))
      const viewIsMac=detectMac(doc?.defaultView)
      const tagText=formatShortcut(s.altHover.copy?'Ctrl+Alt+Shift 复制':'Ctrl+Alt 拖动移出',viewIsMac)+(s.altHover.title?' · '+s.altHover.title.slice(0,16):'')
      const pillW=Math.max(108,Array.from(tagText).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)+18)
      const badge=svg(doc,'g',{transform:`translate(${hb.x+hb.width/2} ${hb.y-14*unit}) scale(${unit})`})
      badge.append(svg(doc,'rect',{x:-pillW/2,y:-11,width:pillW,height:22,rx:7,fill:stroke}))
      const bt=svg(doc,'text',{'text-anchor':'middle',y:4,fill:'white','font-size':11.5,'font-weight':600})
      bt.textContent=tagText
      badge.append(bt)
      hl.append(badge)
      controls.append(hl)
    }
    if(g?.kind==='extract'&&g.moved&&(g.payload?.scaledBox||g.payload?.box)){
      const box=g.payload.scaledBox||g.payload.box
      const gx=g.to.x-box.width/2, gy=g.to.y-box.height/2
      const ready=Boolean(g.outside)
      const stroke=ready?'var(--rc-accent, #22675e)':'var(--rc-warn, #bf713d)'
      const ghost=svg(doc,'g',{class:'rc-extract-ghost','pointer-events':'none'})
      const frameAttrs={
        x:gx,y:gy,width:Math.max(40,box.width),height:Math.max(32,box.height),rx:14,
        fill:ready?'var(--rc-card, white)':'var(--rc-paper, #f6f7f4)','fill-opacity':ready?.86:.62,
        stroke,'stroke-width':2.2*unit
      }
      if(!ready)frameAttrs['stroke-dasharray']=6*unit+' '+4*unit
      ghost.append(svg(doc,'rect',frameAttrs))
      const count=(g.payload.nodes?.length||0)+(g.payload.strokes?.length||0) || 1
      const title=g.payload.title||'卡片'
      const modeText=!ready?'拖出子画布边界以释放':g.copy?`复制到当前画布（${count} 项）`:`移出到当前画布（${count} 项）`
      const pillW=Math.max(120,Array.from(modeText).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)+20)
      const badge=svg(doc,'g',{transform:`translate(${g.to.x} ${gy-16*unit}) scale(${unit})`})
      badge.append(svg(doc,'rect',{x:-pillW/2,y:-12,width:pillW,height:24,rx:8,fill:stroke}))
      const bt=svg(doc,'text',{'text-anchor':'middle',y:4,fill:'white','font-size':12,'font-weight':600})
      bt.textContent=modeText
      badge.append(bt)
      ghost.append(badge)
      const previewLabel=svg(doc,'text',{
        x:gx+16,y:gy+28,fill:'var(--rc-ink, #213130)','font-size':14,'font-weight':600,'fill-opacity':.88
      })
      previewLabel.textContent=title.length>22?title.slice(0,22)+'…':title
      ghost.append(previewLabel)
      controls.append(ghost)
    }
    if(g?.kind==='move'&&g.dropTarget?.targetRect){
      const tr=g.dropTarget.targetRect
      const stroke=g.dropTarget.copy?'var(--rc-warn, #bf713d)':'var(--rc-accent, #22675e)'
      const hl=svg(doc,'g',{class:'rc-inject-target','pointer-events':'none'})
      hl.append(svg(doc,'rect',{
        x:tr.x,y:tr.y,width:Math.max(40,tr.width),height:Math.max(32,tr.height),rx:14,
        fill:stroke,'fill-opacity':.14,stroke,'stroke-width':2.6*unit
      }))
      const count=(g.members?.size||0)+(g.dragInk?.size||0) || 1
      const label=(g.dropTarget.copy?`松手复制到子画布（${count} 项）`:`松手移入子画布（${count} 项）`)+
        (g.dropTarget.title?' · '+g.dropTarget.title.slice(0,18):'')
      const pillW=Math.max(136,Array.from(label).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)+20)
      const badge=svg(doc,'g',{transform:`translate(${tr.x+tr.width/2} ${tr.y-16*unit}) scale(${unit})`})
      badge.append(svg(doc,'rect',{x:-pillW/2,y:-12,width:pillW,height:24,rx:8,fill:stroke}))
      const bt=svg(doc,'text',{'text-anchor':'middle',y:4,fill:'white','font-size':12,'font-weight':600})
      bt.textContent=label
      badge.append(bt)
      hl.append(badge)
      controls.append(hl)
    }
    if(g?.kind==='move'&&g.moved&&g.autoLink){
      const al=g.autoLink
      const src=byId.get(al.targetId), dst=byId.get(al.movingId)
      if(src&&dst){
        const sr=s.display(src), dr=s.display(dst)
        const b=curve(sr,dr,al.fromSide,al.toSide)
        const accent='var(--rc-accent, #22675e)'
        const grp=svg(doc,'g',{class:'rc-autolink-preview','pointer-events':'none'})
        grp.append(svg(doc,'rect',{
          x:sr.x,y:sr.y,width:Math.max(4,sr.width),height:Math.max(4,sr.height),rx:14,
          fill:accent,'fill-opacity':.1,stroke:accent,'stroke-width':2.2*unit
        }))
        if(b){
          grp.append(svg(doc,'path',{
            d:b.path,fill:'none',stroke:accent,'stroke-width':2.4*unit,
            'stroke-dasharray':6*unit+' '+4*unit,'stroke-linecap':'round'
          }))
          grp.append(svg(doc,'polygon',{points:arrow(b.q,b.end,10*unit),fill:accent}))
          grp.append(svg(doc,'circle',{cx:b.p.x,cy:b.p.y,r:5.5*unit,fill:accent,stroke:'var(--rc-card, white)','stroke-width':1.6*unit}))
          grp.append(svg(doc,'circle',{cx:b.q.x,cy:b.q.y,r:5.5*unit,fill:accent,stroke:'var(--rc-card, white)','stroke-width':1.6*unit}))
        }
        const label=al.switchSide
          ? (al.fromSide==='left'?'松手切换至左侧':'松手切换至右侧')
          : (al.replaceEdgeIds?.size?'松手改接到 ':'松手连接到 ')+al.title
        const pillW=Math.max(116,Array.from(label).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)+20)
        const badge=svg(doc,'g',{transform:`translate(${dr.x+dr.width/2} ${dr.y-18*unit}) scale(${unit})`})
        badge.append(svg(doc,'rect',{x:-pillW/2,y:-12,width:pillW,height:24,rx:8,fill:accent}))
        const bt=svg(doc,'text',{'text-anchor':'middle',y:4,fill:'white','font-size':12,'font-weight':600})
        bt.textContent=label
        badge.append(bt)
        grp.append(badge)
        controls.append(grp)
      }
    }else if(g?.kind==='move'&&g.moved&&g.mindmapFlip){
      const fl=g.mindmapFlip
      const src=byId.get(fl.parentId), dst=byId.get(fl.movingId)
      if(src&&dst){
        const sr=s.display(src), dr=s.display(dst)
        const b=curve(sr,dr,fl.fromSide,fl.toSide)
        const accent='var(--rc-accent, #22675e)'
        const grp=svg(doc,'g',{class:'rc-mindmap-flip-preview','pointer-events':'none'})
        if(b){
          grp.append(svg(doc,'path',{
            d:b.path,fill:'none',stroke:accent,'stroke-width':2.4*unit,
            'stroke-dasharray':6*unit+' '+4*unit,'stroke-linecap':'round'
          }))
          grp.append(svg(doc,'circle',{cx:b.p.x,cy:b.p.y,r:5.5*unit,fill:accent,stroke:'var(--rc-card, white)','stroke-width':1.6*unit}))
          grp.append(svg(doc,'circle',{cx:b.q.x,cy:b.q.y,r:5.5*unit,fill:accent,stroke:'var(--rc-card, white)','stroke-width':1.6*unit}))
        }
        const label=fl.fromSide==='left'?'松手移至左侧':'松手移至右侧'
        const pillW=Math.max(108,Array.from(label).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)+20)
        const badge=svg(doc,'g',{transform:`translate(${dr.x+dr.width/2} ${dr.y-18*unit}) scale(${unit})`})
        badge.append(svg(doc,'rect',{x:-pillW/2,y:-12,width:pillW,height:24,rx:8,fill:accent}))
        const bt=svg(doc,'text',{'text-anchor':'middle',y:4,fill:'white','font-size':12,'font-weight':600})
        bt.textContent=label
        badge.append(bt)
        grp.append(badge)
        controls.append(grp)
      }
    }else if(detaching?.size){
      const movingBox=g.guides?.box||bounds([...(g.activeMembers||g.members||[])].map(id=>byId.get(id)).filter(Boolean).map(n=>s.display(n)))
      if(movingBox){
        const danger='var(--rc-danger, #ae4e42)'
        const label=g.detachMindmap?'松手脱离父节点':`松手断开 ${detaching.size} 条连线`
        const pillW=Math.max(112,Array.from(label).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)+20)
        const badge=svg(doc,'g',{class:'rc-detach-badge','pointer-events':'none',transform:`translate(${movingBox.x+movingBox.width/2} ${movingBox.y-18*unit}) scale(${unit})`})
        badge.append(svg(doc,'rect',{x:-pillW/2,y:-12,width:pillW,height:24,rx:8,fill:danger}))
        const bt=svg(doc,'text',{'text-anchor':'middle',y:4,fill:'white','font-size':12,'font-weight':600})
        bt.textContent=label
        badge.append(bt)
        controls.append(badge)
      }
    }
    if(g?.guides&&s.preferences?.smartGuides!==false)drawGuides(controls,g.guides,unit)
    if(g?.kind==='wire'&&g.moved)g.wiresDrawn=true
    floating.replaceChildren(controls)
  }
  let previousX,previousY,previousGrid,previousGridStyle,gridOn,hadOverlay=false,lastHovered=null
  let previousBgApplied=false,lastBgSize='',lastBgPos=''
  const mediaUpdates=[]
  function camera(moving) {
    const {x,y,z}=s.camera
    const moved=x!==previousX||y!==previousY||z!==lastScale
    if(moved)world.style.transform='translate('+x+'px,'+y+'px) scale('+z+')'
    if(z!==lastScale){
      world.style.setProperty('--rc-unit',1/z+'px')
      stage.classList.toggle('rc-zoom-far',z<.45)
      if(s.active!=null)entries.get(s.active)?.note?.onZoom?.(z)
    }
    const enabled=s.preferences?.gridVisible!==false
    const gridStyle=s.preferences?.gridStyle||'dots'
    const styleChanged=gridStyle!==previousGridStyle
    if(styleChanged)stage.dataset.gridStyle=gridStyle
    if(gridOn!==enabled)stage.style.backgroundImage=enabled?'':'none'
    if(!enabled){
      previousBgApplied=false
    }else{
      const step=gridStep(s.preferences,z)
      if(!previousBgApplied||step!==previousGrid||styleChanged){
        const sizeStr=gridStyle==='blueprint'
          ? `${step*5}px ${step*5}px, ${step*5}px ${step*5}px, ${step}px ${step}px, ${step}px ${step}px`
          : step+'px '+step+'px'
        if(sizeStr!==lastBgSize){
          stage.style.backgroundSize=sizeStr
          lastBgSize=sizeStr
        }
      }
      if(!previousBgApplied||moved||step!==previousGrid||styleChanged){
        const centered=gridStyle==='dots'||gridStyle==='cross'
        const ox=centered?(x-step*.5):x
        const oy=centered?(y-step*.5):y
        const posStr=ox+'px '+oy+'px'
        if(posStr!==lastBgPos){
          stage.style.backgroundPosition=posStr
          lastBgPos=posStr
        }
      }
      previousGrid=step
      previousBgApplied=true
    }
    if(edgeEditor)placeEdgeEditor()
    if(shapeEditor)placeShapeEditor()
    previousX=x;previousY=y;previousGridStyle=gridStyle;gridOn=enabled
    mediaUpdates.length=0
    let videoCount=0
    const targetZ=Math.max(z,Number.isFinite(s.camera.target)?s.camera.target:z)
    const hostZ=Number.isFinite(s.hostZoom)&&s.hostZoom>0?s.hostZoom:1
    for(const [id,e] of mediaEntries){
      const n=s.display(byId.get(id))
      const r=visualBounds(n)
      const visible=!e.el.hidden && r.x*z+x<s.w && r.y*z+y<s.h &&
        (r.x+r.width)*z+x>=0 && (r.y+r.height)*z+y>=0
      if(e.embed){
        const maxDim=Math.max(n.width,n.height)
        e.embed.update(visible,maxDim*z*hostZ,maxDim*targetZ*hostZ,z*hostZ,moving)
        continue
      }
      if(visible && e.kind==='video')videoCount++
      const update=e.update??={}
      if(e.kind!=='video'&&update.visible===visible)continue
      update.visible=visible;update.width=n.width*z;update.height=n.height*z
      update.zoom=z;update.moving=moving
      mediaUpdates.push(e)
    }
    for(const entry of mediaUpdates){
      entry.update.videoCount=videoCount
      entry.media.update(entry.update)
    }
    mediaUpdates.length=0
  }
  function syncSpatial() {
    const drag=s.gesture?.geometry??null
    if(spatialValid&&!drag&&spatialNodes===s.nodes&&spatialFolds===s.foldVersion&&spatialDrag===null)return
    nodeSpatial.build(s.nodes,n=>(s.hidden.has(n.id)?null:visualBounds(s.display(n))))
    spatialNodes=s.nodes
    spatialFolds=s.foldVersion
    spatialDrag=drag
    spatialValid=!drag
  }
  function hit(p,preferNodes=false) {
    syncSpatial()
    const shapePad=(s.touchMode?14:6)/Math.max(1e-4,s.camera.z)
    let found=null
    let group
    nodeSpatial.queryPoint(p.x,p.y,shapePad,idx=>{
      const n=s.nodes[idx]
      if(!n||s.hidden.has(n.id))return false
      const matched=!specOf(n)&&isShape(n)?hitShape(n,p,shapePad):contains(s.display(n),p)
      if(!matched)return false
      if(preferNodes&&n.type==='group'){
        group??=n
        return false
      }
      found=n
      return true
    })
    return found||group
  }
  function cursor() {
    const totalSelected=(s.selected?.size||0)+(s.selectedInk?.size||0)+(s.edge!=null?1:0)
    const movingObj=(s.gesture?.kind==='move'||s.gesture?.kind==='touch-node')&&Boolean(s.gesture.moved)
    const copyingObj=movingObj&&Boolean(s.gesture.duplicating)
    const soleEditable=totalSelected===1&&s.selected.size===1&&
      s.tool==='select'&&!s.space&&!s.locked&&!s.colorBrush&&
      s.active==null&&s.editingShape==null&&!movingObj&&!s.modHeld
    stage.classList.toggle('rc-hand',s.space||s.tool==='hand')
    stage.classList.toggle('rc-panning',s.gesture?.kind==='pan')
    stage.classList.toggle('rc-drawing',!['select','hand'].includes(s.tool))
    stage.classList.toggle('rc-extracting',s.gesture?.kind==='extract')
    stage.classList.toggle('rc-alt-extract',Boolean(s.altHover&&!s.altHover.copy&&s.gesture?.kind!=='extract'))
    stage.classList.toggle('rc-alt-copy',Boolean(s.altHover?.copy&&s.gesture?.kind!=='extract'))
    stage.classList.toggle('rc-multi-selected',totalSelected>1)
    stage.classList.toggle('rc-sole-select',soleEditable)
    stage.classList.toggle('rc-dragging',movingObj&&!copyingObj)
    stage.classList.toggle('rc-copy-dragging',copyingObj)
  }
  function draw(full=true,animating=false) {
    const dxPx=previousX!==undefined?Math.abs(s.camera.x-previousX):0
    const dyPx=previousY!==undefined?Math.abs(s.camera.y-previousY):0
    const scaleDelta=previousX!==undefined&&lastScale>0
      ? Math.abs(Math.log(Math.max(1e-4,s.camera.z)/lastScale))
      : 0
    const shifted=previousX!==undefined&&(dxPx>0||dyPx>0||lastScale!==s.camera.z)
    const moving=animating||shifted||!!s.gesture?.moved
    const fastFly=Boolean(moving&&!s.gesture&&(Math.hypot(dxPx,dyPx)>=28||scaleDelta>=0.035))
    const nav={moving,fastFly}
    if(full) {
      const drag=s.gesture?.geometry
      const redrawInk=!drag||currentDrag!==drag||drag.strokes.length
      arrange(false,nav)
      if(redrawInk)ink.render(s.strokes,s.selectedInk,s.hiddenInk)
    }else if(shouldVirtualize()){
      const margins=viewportMargins(s.w,s.h)
      const runeNow=Boolean(surface?.active?.())
      if(shifted)syncPending=true
      if(runeNow!==syncRune||syncPending||cameraNeedsSync(syncCam,s.camera,s.w,s.h,margins)){
        arrange(true,nav)
      }
    }
    stage.classList.toggle('rc-navigating',moving)
    camera(moving)
    surface?.draw(full)
    atlas?.draw(s.camera,s.w,s.h,doc.defaultView.devicePixelRatio||1,moving)
    const edgesShifted=s.edges.length>0&&s.w>0&&s.h>0&&
      cameraNeedsSync(wireCam,s.camera,s.w,s.h,viewportMargins(s.w,s.h))
    const needHeavyWirePrune=wireEntries.size>256&&(
      (Boolean(surface?.active?.())&&s.camera.z<0.18&&s.edges.length>400)||
      !wireCam||(wireCam.z>0&&(s.camera.z/wireCam.z>1.25||s.camera.z/wireCam.z<0.8))
    )
    const hasOverlay=Boolean(s.polyline||s.pendingWire||s.pendingRegion||s.altHover||s.gesture?.dropTarget||s.gesture?.autoLink||s.gesture?.mindmapFlip||s.gesture?.detachEdges?.size||s.gesture?.kind==='wire'||s.gesture?.kind==='vertex'||s.gesture?.kind==='extract'||s.gesture?.kind==='region-box')
    const hoverChanged=s.hovered!==lastHovered
    // 平移复用整个世界图层。仅在缩放改变屏幕线宽、大范围平移新入屏、连线端点或叠加层显隐变化时增量同步 SVG。
    if(full||hasOverlay||hadOverlay||hoverChanged||(!moving&&wiresStale)||edgesShifted||needHeavyWirePrune||(lastScale!==s.camera.z&&
       (s.edges.length||s.selected.size||s.selectedInk.size||s.hovered!=null||s.gesture?.guides))){
      drawEdges(full,moving)
      hadOverlay=hasOverlay
      lastHovered=s.hovered??null
    }
    if(shifted&&!animating&&!s.gesture&&(wiresStale||syncPending||Boolean(atlas)||mediaEntries.size>0)){
      actions.repaint?.(false)
    }
    lastScale=s.camera.z
    cursor()
  }
  return {stage,world,ink,reset,draw,edit,editEdgeLabel,editShapeText,blur,resolve,hit,getCurve,cursor,
    upstreamBasesOf,notifyBaseData,refreshNotes,setNestedPortalHint,
    hasDirtyNested(){
      for(const entry of entries.values()){
        if(entry.embed?.studio?.isDirty?.())return true
      }
      return false
    },
    async saveDirtyNested(){
      for(const entry of entries.values()){
        const childStudio=entry.embed?.studio
        if(!childStudio?.isDirty?.())continue
        childStudio.flushEdit?.()
        const ok=typeof childStudio.saveAll==='function'
          ? await childStudio.saveAll()
          : await childStudio.save?.()
        entry.embed?.syncDirtyBadge?.()
        if(!ok)return false
      }
      return true
    },
    getDynamicText:id=>dynamicRendered.get(id)??null,
    refreshDynamicCard(id){
      syncById()
      const entry=entries.get(id), node=byId.get(id)
      if(entry?.note&&node)syncDynamicNote(entry,node,true)
    },
    destroy(){setNestedPortalHint(null);surface?.destroy();reset();videoPool.destroy()},
    enter(id){
      let entry=entries.get(id)
      if(!entry){
        syncById()
        const node=byId.get(id)
        if(node&&isCanvas(node)){
          const prevActive=s.active
          s.active=id;arrange();s.active=prevActive
          entry=entries.get(id)
        }
      }
      return entry?.embed?.enter?.()
    },
    probeNested(id, clientX, clientY){
      return entries.get(id)?.embed?.hitAtClient?.(clientX, clientY) ?? null
    },
    projectNestedDrop(id, clientX, clientY){
      return entries.get(id)?.embed?.projectDrop?.(clientX, clientY) ?? null
    },
    injectIntoNested(id, payload){
      return entries.get(id)?.embed?.acceptInjected?.(payload)
    },
    removeFromNested(id, sourceIds, strokeIds){
      return entries.get(id)?.embed?.removeExtracted?.(sourceIds, strokeIds)
    },
    restoreToNested(id, payload){
      return entries.get(id)?.embed?.restoreExtracted?.(payload)
    },
    nestedCapture(id){
      return entries.get(id)?.embed?.studio?.captureContext?.() ?? null
    },
    refreshTheme(){
      atlas?.refreshTheme?.()
      for(const entry of entries.values()){
        entry.stamp=undefined
        if(entry.drawRaw!=null){
          try{entry.body.replaceChildren(drawFile(doc,entry.drawRaw,entry.body))}catch{ /* 忽略失效笔迹重绘 */ }
        }
        entry.embed?.refreshTheme?.()
      }
      actions.repaint(true)
    },
    updateChildren:prefs=>{for(const item of mediaEntries.values())item.embed?.updatePreferences?.(prefs)}}
}
