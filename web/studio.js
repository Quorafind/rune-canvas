import { append, ask, chrome } from './ui/chrome.js'
import { Camera, bounds, colorOf, contains, uid } from './ui/geometry.js'
import { createView, markdown, isBase } from './ui/view.js'
import { showContextMenu } from './ui/context-menu.js'
import { canvasMenuItems } from './ui/menu-items.js'
import { installTooltips } from './ui/tooltips.js'
import {isCanvas,nestedCard} from './nested.js'
import {isDrawing} from './ui/drawing-file.js'
import { brushes, primitives, installGestures } from './ui/gestures.js'
import { createRecorder, mediaKind } from './media.js'
import { transform } from './ink.js'
import { isShape } from './shapes.js'
import {specOf,withSpec} from './embedded.js'
import {editEmbed} from './embedded-editor.js'
import {arrangeSelection,contents} from './arrangement.js'
import {normalizePreferences} from './preferences.js'

const clone = value => structuredClone(value)
const documentName = /\.(canvas|excalidraw(?:\.md)?)$/i
const tools = ['select','hand', ...brushes,...primitives]
const brushDefaults = {pen:[4,1],pencil:[2,.82],highlighter:[18,.34],eraser:[24,1]}
const letters = {v:'select',h:'hand',p:'pen',b:'pencil',m:'highlighter',e:'eraser',r:'rectangle',o:'ellipse',d:'diamond',l:'line',a:'arrow',t:'note',g:'group',f:'fit',c:'palette','?':'help','+':'plus','=':'plus','-':'minus','0':'one'}
const modKeys = {n:'new',o:'open',s:'save',a:'select-all',k:'link',i:'import',z:'undo',y:'redo',g:'group-selection',d:'duplicate',c:'copy',v:'paste',x:'cut'}

function recolor(n,c) {
  const next={...n}
  if(c)next.color=c
  else delete next.color
  if(isShape(next)) next.excalidraw={...next.excalidraw,strokeColor:colorOf(c,'#213130')}
  return next
}

// 宿主负责实际 I/O，浏览器和 Obsidian 的事件、渲染和历史共享同一实例模型。
export function mount(root,host,core,navigation={}) {
  const doc=root.ownerDocument
  const win=doc.defaultView
  const lifetime=new win.AbortController()
  const {signal}=lifetime
  const listen=(el,key,handler,extra={})=>el.addEventListener(key,handler,{signal,...extra})
  root.classList.add('rc-studio')
  root.tabIndex=-1
  root.replaceChildren()
  const s={
    preferences:normalizePreferences(host.preferences),
    board:{},title:host.title||'未命名',format:host.format||'canvas',camera:new Camera(),
    w:root.clientWidth,h:root.clientHeight, tool:'select',color:'#22675e',width:4,opacity:1,
    selected:new Set(),selectedInk:new Set(),edge:null,active:null,hidden:new Map(),collapsed:new Map(),
    drafts:new Map(), originals:new Map(), saving:false,locked:false,pinned:false,
    get nodes(){return this.board.nodes||[]},
    get edges(){return this.board.edges||[]},
    get strokes(){return this.board.runeInk||[]},
    display(n){return this.collapsed.has(n.id)?{...n,height:40}:n}
  }
  const past=[],future=[]
  let dirty=false,revision=0,savedRevision=0,sequence=0,docGeneration=0,clipboard=null
  let frame=null,lastFrame=0,full=true,recorder=null,editGroup=null,loading=false
  let shouldFit=true
  let layoutRequest=0,historyRequest=0,defaults=normalizePreferences(host.preferences),overrides={}
  let restored=false,composing=false
  const {depth=0,ancestors=[],leave,inline=false}=navigation
  let expanded=null,returnScale=0,enteredAt=0,assetDirty=false
  if(inline)root.classList.add('rc-inline-view')
  if(host.openNested)host.nestedChanged=()=>{assetDirty=dirty=true;repaint()}
  function updatePreferences(values){
    const previous=s.preferences
    defaults=normalizePreferences(values)
    s.preferences={...defaults,...overrides}
    view.updateChildren(s.preferences)
    host.onPreferencesChange?.({...s.preferences},previous)
    repaint()
  }
  const view=createView(root,s,host,core,{repaint,error,editText,leftEdit,child,baseSource,openBase:node=>edit(node)})
  async function baseSource(node){
    const token=docGeneration
    if(!s.originals.has(node.file)){
      const source=await host.readText(node.file)
      if(signal.aborted||token!==docGeneration)throw Error('文档已切换')
      s.originals.set(node.file,source)
    }
    return s.drafts.get(node.file)??s.originals.get(node.file)
  }
  function child(body,node){
    return nestedCard(body,node,{host,root,depth,ancestors,error,
      build(el,session,back,chain){
        session.host.preferences={...s.preferences,saveMode:'manual'}
        const instance=mount(el,session.host,core,{depth:depth+1,ancestors:chain,leave:back,inline})
        instance.load(session.board,session.title,session.format)
        return instance
      },
      activate(card){
        if(s.locked||expanded||s.gesture||recorder||s.saving||inline)return false
        ui.toggle('');view.blur();s.camera.stop();expanded=card;return true
      },
      deactivate(card){
        if(expanded!==card)return
        expanded=null
        enteredAt=win.performance.now()
        view.stage.focus({preventScroll:true});repaint()
      }
    })
  }
  function nestedWheel(point,factor){
    if(inline||expanded||s.locked||!factor)return false
    if(enteredAt&&win.performance.now()-enteredAt<280)return true
    if(factor<1&&leave&&s.camera.target*factor<returnScale*.70){
      leave();return true
    }
    if(factor<=1)return false
    const node=view.hit(s.camera.world(point))
    if(!isCanvas(node))return false
    const ratio=Math.max(node.width/s.w,node.height/s.h)
    if(s.camera.target*factor*ratio<.85)return false
    void view.enter(node.id)
    return true
  }
  const historyHooks = host.history ? {
    onOpen(){ void refreshHistory(true) },
    checkpoint(){ void recordCheckpoint() },
    restore(entry){ void restoreHistoryEntry(entry) },
    remove(id){ void deleteHistoryEntry(id) },
    clear(){ void clearHistoryEntries() },
  } : null
  const ui=chrome(root,action,Boolean(host.pin),typeof host.package==='function',{
    global:host.openSettings,
    change(patch){
      const values=normalizePreferences({...s.preferences,...patch})
      for(const key of Object.keys(patch))if(Object.hasOwn(defaults,key))overrides[key]=values[key]
      updatePreferences(defaults)
    },
    reset(){overrides={};updatePreferences(defaults)}
  }, historyHooks, Boolean(host.revealFile))
  async function refreshHistory(showLoading=false){
    if(!host.history||!ui.history||signal.aborted)return
    const req=++historyRequest, token=docGeneration
    if(showLoading)ui.history.setLoading(true)
    try{
      const items=await host.history.list()
      if(req===historyRequest&&token===docGeneration&&!signal.aborted)ui.history.setEntries(items)
    }catch(e){
      if(req===historyRequest&&token===docGeneration&&!signal.aborted){
        ui.history.setEntries([])
        error(e)
      }
    }
  }
  async function recordCheckpoint(){
    if(!host.history||!ui.history||s.saving||s.locked||loading||recorder||signal.aborted)return
    const token=docGeneration
    view.blur()
    ui.history.setBusy(true)
    try{
      const result=await host.history.record(serialize(),'checkpoint')
      if(token!==docGeneration||signal.aborted)return
      ui.history.setEntries(result?.entries??await host.history.list())
      ui.notice(result?.added===false?'当前内容与最近快照一致，无需重复保存':'已保存当前版本快照')
    }catch(e){error(e)}
    finally{if(!signal.aborted)ui.history.setBusy(false)}
  }
  function restoreBoard(nextBoard){
    if(s.saving||s.locked||loading||recorder||signal.aborted||!nextBoard||typeof nextBoard!=='object')return false
    view.blur()
    if(s.gesture)gestures.cancel()
    const next=core.removeSvgProxy?core.removeSvgProxy(nextBoard):clone(nextBoard)
    const prev=s.board
    s.board=next
    s.active=null
    clear()
    s.collapsed.clear()
    refreshFolds()
    commit(prev,s.drafts,null)
    return true
  }
  async function restoreHistoryEntry(entry){
    if(!host.history||!ui.history||!entry?.board||s.saving||s.locked||loading||recorder||signal.aborted)return
    const token=docGeneration
    view.blur()
    ui.history.setBusy(true)
    try{
      const backup=await host.history.record(serialize(),'backup')
      if(token!==docGeneration||signal.aborted)return
      if(restoreBoard(entry.board)){
        ui.history.setEntries(backup?.entries??await host.history.list())
        ui.notice('已回档至所选版本（可 Ctrl+Z 撤销）')
      }
    }catch(e){error(e)}
    finally{if(!signal.aborted)ui.history.setBusy(false)}
  }
  async function deleteHistoryEntry(id){
    if(!host.history||!ui.history||signal.aborted)return
    const token=docGeneration
    ui.history.setBusy(true)
    try{
      const entries=await host.history.remove(id)
      if(token===docGeneration&&!signal.aborted)ui.history.setEntries(entries)
    }catch(e){error(e)}
    finally{if(!signal.aborted)ui.history.setBusy(false)}
  }
  async function clearHistoryEntries(){
    if(!host.history||!ui.history||signal.aborted)return
    const token=docGeneration
    ui.history.setBusy(true)
    try{
      const entries=await host.history.clear()
      if(token===docGeneration&&!signal.aborted){
        ui.history.setEntries(entries)
        ui.notice('已清空当前画布的历史记录')
      }
    }catch(e){error(e)}
    finally{if(!signal.aborted)ui.history.setBusy(false)}
  }
  const gestures=installGestures(s,view,{clear,hideMenu,fold,edit,addNote,repaint,commit,makeShape,members,context,nestedWheel},signal)
  if(leave&&!inline){
    const back=append(root,'rc-sub-back','← 返回上一级  ·  第 '+depth+' 层','button')
    back.dataset.interactive=''
    back.type='button'
    back.onclick=leave
  }
  installTooltips(root,signal)
  let contextMenu=null, importAt
  function context(event,at){
    if(s.locked||s.gesture||signal.aborted||loading)return
    contextMenu?.hide?.()
    ui.toggle('')
    const edge=s.edges.find(e=>e.id===event.target?.closest?.('[data-edge]')?.dataset.edge)
    const stroke=edge?null:view.ink.hit(s.strokes,at,5/s.camera.z)
    const node=stroke==null&&!edge?view.hit(at):null
    if(edge){clear();s.edge=edge.id}
    else if(stroke!=null){if(!s.selectedInk.has(stroke)){clear();s.selectedInk.add(stroke)}}
    else if(node){if(!s.selected.has(node.id)){clear();s.selected.add(node.id)}}
    else clear()
    const generation=docGeneration
    const chosen=selectedNodes()
    const items=canvasMenuItems({edge,target:node,count:chosen.length+s.selectedInk.size,
      groups:chosen.filter(n=>n.type==='group').length,canPaste:!!clipboard,vault:!!host.pickVaultFile,
      canReveal:Boolean(host.revealFile),
      canEdit:node&&!isDrawing(node)&&(node.type!=='file'||markdown(node)||isBase(node)||isCanvas(node)||specOf(node))},(name,val)=>{
      if(generation===docGeneration&&!signal.aborted)return action(name,val,at)
    })
    repaint()
    contextMenu=host.contextMenu?host.contextMenu(event,items):showContextMenu(root,event,items,signal)
  }
  const drop=append(root,'rc-drop','松开以插入文件')
  const mic=append(root,'rc-audio-box')
  mic.dataset.interactive=''
  drop.hidden=true

  function error(value) {
    if(signal.aborted)return
    const message=value?.message||String(value)
    if(host.notice)host.notice(message)
    else ui.notice(message)
  }
  function chromeUpdate(){
    const edge=s.edges.find(b=>b.id===s.edge)
    const target=s.selected.size?s.nodes.find(n=>s.selected.has(n.id)):null
    const selectedGroups=s.selected.size>1?s.nodes.reduce((sum,n)=>sum+Number(n.type==='group'&&s.selected.has(n.id)),0):Number(target?.type==='group')
    ui.update({
      preferences:s.preferences,
      title:s.title,format:s.format,saving:s.saving,loading,dirty,pinned:s.pinned,recording:!!recorder,
      tool:s.space?'hand':s.tool,selection:s.selected.size+s.selectedInk.size+(edge?1:0),
      selectedNodes:s.selected.size,selectedGroups,selectedInk:s.selectedInk.size,edge,target,editing:s.active!=null,
      canEdit:!!edge||s.selected.size===1&&target&&!isDrawing(target)&&(target.type!=='file'||markdown(target)||isBase(target)||isCanvas(target)),
      undo:!!past.length,redo:!!future.length,zoom:s.camera.z,
      nodeCount:s.nodes.length,edgeCount:s.edges.filter(e=>e.fromNode!==e.toNode).length,inkCount:s.strokes.length,
      color:s.color,width:s.width,opacity:s.opacity
    })
  }
  function repaint(all=true) {
    full ||= all
    if(frame===null&&!signal.aborted) frame=win.requestAnimationFrame(draw)
  }
  function draw(t) {
    frame=null
    if(signal.aborted)return
    const dt=lastFrame?Math.max(.001,Math.min(.05,(t-lastFrame)/1000)):1/60
    lastFrame=t
    const moving=s.camera.tick(dt)
    view.draw(full,moving)
    if(full)chromeUpdate()
    else ui.zoom(s.camera.z)
    ui.place(s,view)
    full=false
    if(moving)repaint(false)
  }
  function clear() { s.selected.clear();s.selectedInk.clear();s.edge=null }
  function hideMenu() { if(ui.opened!=='palette')ui.toggle('') }
  function selectedNodes(){return s.nodes.filter(n=>s.selected.has(n.id))}
  function members(){
    const ids=new Set(s.selected)
    for(const n of selectedNodes()){
      if(n.type!=='group')continue
      const contained=s.collapsed.get(n.id)
      for(const item of s.nodes){
        if(contained?contained.has(item.id):contains(n,item))ids.add(item.id)
      }
    }
    return ids
  }
  function fold(id) {
    const n=s.nodes.find(item=>item.id===id)
    if(n?.type!=='group')return
    if(s.collapsed.has(id))s.collapsed.delete(id)
    else s.collapsed.set(id,new Set(s.nodes.filter(item=>item!==n&&contains(n,item)).map(item=>item.id)))
    refreshFolds()
    clear();s.selected.add(id);repaint()
  }
  function refreshFolds() {
    s.foldVersion=(s.foldVersion||0)+1
    const ids=new Set(s.nodes.map(n=>n.id))
    s.hidden.clear()
    // 先折叠子组，再由外层组接管组内全部连线。
    for(const [group,children] of s.collapsed) {
      if(!ids.has(group)){s.collapsed.delete(group);continue}
      for(const child of children)if(child!==group)s.hidden.set(child,group)
    }
  }
  const viewportCenter=()=>({x:s.w/2,y:s.h/2})
  const middle=()=>s.camera.world(viewportCenter())
  function fit() {
    shouldFit=true
    const box=bounds([...s.nodes.filter(n=>!s.hidden.has(n.id)).map(n=>s.display(n)),...s.strokes.map(view.ink.bounds)])
    s.camera.fit(box,s.w,s.h)
    if(inline&&box){
      const scale=Math.max(.015625,Math.min((s.w-28)/Math.max(1,box.width),(s.h-24)/Math.max(1,box.height),1))
      s.camera.zoom(viewportCenter(),scale/s.camera.target,true)
    }
    returnScale=s.camera.z
    repaint()
  }
  function resize(){
    s.w=root.clientWidth;s.h=root.clientHeight
    if(!s.w||!s.h)return
    if(shouldFit)fit()
    else repaint()
  }
  const observer=new win.ResizeObserver(resize)
  observer.observe(root)
  function drafts() {return Object.fromEntries(s.drafts)}
  function serialize() {return clone(s.board)}
  function notify(){
    dirty=assetDirty||revision!==savedRevision
    if(host.onChange) {try {host.onChange(s.board,drafts())} catch(e){error(e)}}
    repaint()
  }
  // 历史仅引用不可变版本，媒体数据和未修改的长笔画不随每次拖动重复复制。
  function snapshot(){return {board:s.board,drafts:s.drafts,revision}}
  function commit(before,oldDrafts=s.drafts,group=null){
    if(before===s.board && oldDrafts===s.drafts)return
    if(group==null||group!==editGroup) {
      past.push({board:before,drafts:oldDrafts,revision})
      if(past.length>100)past.shift()
    }
    editGroup=group
    revision=++sequence
    future.length=0
    notify()
  }
  function change(values){
    const prev=s.board
    s.board={...prev,...values}
    commit(prev)
  }
  function history(undo) {
    const take=undo?past:future, put=undo?future:past
    if(!take.length)return
    const item=take.pop()
    put.push(snapshot())
    s.board=item.board
    s.drafts=item.drafts
    revision=item.revision
    clear();refreshFolds();notify()
  }
  function leftEdit(){editGroup=null;repaint()}
  function editText(id,text) {
    const node=s.nodes.find(n=>n.id===id)
    if(!node)return
    const prev=snapshot()
    if(markdown(node)||isBase(node)){
      s.drafts=new Map(s.drafts)
      if(s.originals.get(node.file)===text)s.drafts.delete(node.file)
      else s.drafts.set(node.file,text)
    }else if(node.text!==text)s.board={...s.board,nodes:s.nodes.map(n=>n.id===id?{...n,text}:n)}
    commit(prev.board,prev.drafts,s.active===id?id:null)
  }
  async function prompt(title,initial,accept,multiline=false) {
    if(s.locked||signal.aborted)return null
    s.locked=true
    const token=docGeneration
    try{
      const result=await ask(root,title,initial,accept,multiline||/[\r\n]/.test(initial))
      return token===docGeneration&&!signal.aborted?result:null
    }finally{s.locked=false;view.stage.focus({preventScroll:true})}
  }
  function edgeChange(patch){
    if(s.edge==null)return
    change({edges:s.edges.map(e=>e.id===s.edge?{...e,...patch}:e)})
  }
  async function editSpecial(node,initial,at) {
    if(s.locked||signal.aborted)return
    const generation=docGeneration
    s.locked=true
    ui.toggle('')
    try{
      const next=await editEmbed(root,initial,host,signal)
      if(!next||signal.aborted||generation!==docGeneration)return
      if(node) {
        if(JSON.stringify(next)===JSON.stringify(initial))return
        change({nodes:s.nodes.map(n=>n.id===node.id?withSpec(n,next):n)})
      }else{
        const [w,h]=next.type==='pdf'?[460,340]:next.type==='latex'?[346,134]:[454,254]
        add(withSpec(newItem(next.type==='pdf'?'file':'text',w,h,at),next))
      }
    }catch(e){error(e)}
    finally{s.locked=false;if(!signal.aborted)view.stage.focus({preventScroll:true})}
    repaint()
  }
  async function choosePdf(at){
    const generation=docGeneration
    let path
    if(host.pickPdf) path=await host.pickPdf()
    else {
      const input=doc.createElement('input')
      input.type='file';input.accept='.pdf,application/pdf'
      const selected=await new Promise(resolve=>{
        input.onchange=()=>resolve(input.files?.[0])
        input.oncancel=()=>resolve(null)
        input.click()
      })
      if(!selected||signal.aborted||generation!==docGeneration)return
      path=(await host.importFiles([selected]))[0]?.file
    }
    if(path&&!signal.aborted&&generation===docGeneration)
      await editSpecial(null,{type:'pdf',file:path,page:1,rect:null},at)
  }
  async function edit(node,event) {
    if(isDrawing(node))return
    if(s.edge!=null){
      const edge=s.edges.find(e=>e.id===s.edge)
      if(!edge)return
      const result=await prompt('连线标签',edge.label||'')
      if(result!==null)edgeChange({label:result})
    }else if(node){
      clear();s.selected.add(node.id)
      const spec=specOf(node)
      if(spec)await editSpecial(node,spec)
      else if(isCanvas(node))await view.enter(node.id)
      else if(isBase(node)){
        if(host.openBase)await host.openBase(node)
        else {
          const before=await baseSource(node)
          const raw=await prompt('编辑 Bases 配置 · YAML',before,'应用',true)
          if(raw!=null&&raw!==before)editText(node.id,raw)
        }
      }
      else if(markdown(node)||node.type==='text'&&!isShape(node)){
        if(!view.edit(node.id,event))error('笔记尚未加载')
      }else if(node.type==='link'&&event){
        try {
          const url=new URL(node.url)
          if(!['http:','https:'].includes(url.protocol))throw new Error()
          win.open(url.href,'_blank','noopener,noreferrer')
        }catch{error('链接格式不受支持')}
      }else if(node.type!=='file'){
        const field=node.type==='link'?'url':node.type==='group'?'label':'text'
        const value=await prompt(field==='url'?'编辑链接':field==='label'?'分组名称':'图形文字',node[field]||'',undefined,field==='text')
        if(value!=null&&value!==node[field]) change({nodes:s.nodes.map(n=>n===node?{...n,[field]:value}:n)})
      }
      repaint()
    }
  }
  function add(node,behind=false){
    clear();s.selected.add(node.id);s.tool='select'
    change({nodes:behind?[node,...s.nodes]:[...s.nodes,node]})
  }
  function newItem(type,width,height,p=middle()){
    const n={type,id:uid(),x:Math.round(p.x-width/2),y:Math.round(p.y-height/2),width,height}
    if(s.color&&type!=='file')n.color=s.color
    return n
  }
  function addNote(at=middle()) {
    const item={...newItem('text',290,190,at),text:''}
    add(item)
    view.draw(true)
    view.edit(item.id)
  }
  function makeShape(id,x,y,w,h){
    const n=core.makeShape(id,s.tool,x,y,w,h,colorOf(s.color))
    if(n.excalidraw) {
      n.excalidraw.strokeWidth=s.width
      n.excalidraw.opacity=s.opacity*100
    }
    return n
  }
  function groupSelection(){
    const box=bounds(selectedNodes())
    if(!box)return
    add({...newItem('group',box.width+48,box.height+78),x:box.x-24,y:box.y-54,label:'新分组'},true)
  }
  function groupContents(ungroup) {
    const groups=selectedNodes().filter(n=>n.type==='group' && !(ungroup&&(n.locked||n.excalidraw?.locked)))
    if(!groups.length)return
    const ids=new Set(groups.map(n=>n.id))
    const {selected,strokes}=contents(s,groups,view.ink)
    if(!ungroup&&!selected.size&&!strokes.size){ui.notice('组内没有可选内容');return}
    for(const id of ids)s.collapsed.delete(id)
    refreshFolds()
    if(!ungroup)clear()
    for(const id of selected)if(!s.hidden.has(id))s.selected.add(id)
    for(const id of strokes)s.selectedInk.add(id)
    for(const id of ids)s.selected.delete(id)
    if(ungroup){
      const patch={nodes:s.nodes.filter(n=>!ids.has(n.id))}
      if(s.board.edges)patch.edges=s.edges.filter(e=>!ids.has(e.fromNode)&&!ids.has(e.toNode))
      change(patch)
    }
    repaint()
  }
  async function arrange(options) {
    const id=++layoutRequest,token=docGeneration
    const group=s.selected.size===1&&!s.selectedInk.size && selectedNodes()[0]
    const patch=await arrangeSelection(s,view.ink,core,options,
      ()=>id===layoutRequest&&token===docGeneration&&!signal.aborted&&!s.locked)
    if(!patch)return
    if(group&&s.collapsed.delete(group.id))refreshFolds()
    change(patch)
  }
  function applyStyle(key,value){
    if(key==='opacity')value/=100
    s[key]=value
    const update={}
    if(s.selected.size) update.nodes=s.nodes.map(n=>{
      if(!s.selected.has(n.id))return n
      if(key==='color')return recolor(n,value)
      if(!isShape(n))return n
      const style=key==='width'?{strokeWidth:value}:{opacity:value*100}
      return {...n,excalidraw:{...n.excalidraw,...style}}
    })
    if(s.selectedInk.size)update.runeInk=s.strokes.map(st=>s.selectedInk.has(st.id)?{...st,[key]:key==='color'?colorOf(value,'#213130'):value}:st)
    if(s.edge!=null&&key==='color') update.edges=s.edges.map(e=>e.id===s.edge?recolor(e,value):e)
    if(Object.keys(update).length)change(update)
    repaint()
  }
  function reorder(front) {
    const ids=members()
    const arrange=(list,set)=>[...list].sort((a,b)=>(Number(set.has(a.id))-Number(set.has(b.id)))*(front?1:-1))
    const patch={}
    if(ids.size)patch.nodes=arrange(s.nodes,ids)
    if(s.selectedInk.size)patch.runeInk=arrange(s.strokes,s.selectedInk)
    if(Object.keys(patch).length)change(patch)
  }
  function eraseSelection(){
    if(!s.selected.size&&!s.selectedInk.size&&s.edge==null)return
    const values={}
    if(s.selected.size)values.nodes=s.nodes.filter(n=>!s.selected.has(n.id))
    if(s.edges.length)values.edges=s.edges.filter(e=>e.id!==s.edge&&!s.selected.has(e.fromNode)&&!s.selected.has(e.toNode))
    if(s.selectedInk.size)values.runeInk=s.strokes.filter(st=>!s.selectedInk.has(st.id))
    clear();change(values);refreshFolds()
  }
  function capture(){
    const set=members()
    if(!set.size&&!s.selectedInk.size)return null
    return {nodes:s.nodes.filter(n=>set.has(n.id)),edges:s.edges.filter(e=>e.fromNode!==e.toNode&&set.has(e.fromNode)&&set.has(e.toNode)),
      strokes:s.strokes.filter(st=>s.selectedInk.has(st.id))}
  }
  function paste(contents,at){
    if(!contents)return
    const ids=new Map(contents.nodes.map(n=>[n.id,uid()]))
    const box=at&&bounds([...contents.nodes,...contents.strokes.map(view.ink.bounds)])
    const x=box?Math.round(at.x-box.x-box.width/2):30,y=box?Math.round(at.y-box.y-box.height/2):30
    const copies=contents.nodes.map(n=>({...n,id:ids.get(n.id),x:n.x+x,y:n.y+y}))
    const edges=contents.edges.map(e=>({...e,id:uid(),fromNode:ids.get(e.fromNode),toNode:ids.get(e.toNode)}))
    const strokes=contents.strokes.map(st=>({...transform(st,{x,y}),id:uid()}))
    clear()
    s.selected=new Set(copies.map(n=>n.id));s.selectedInk=new Set(strokes.map(st=>st.id))
    const patch={}
    if(copies.length)patch.nodes=[...s.nodes,...copies]
    if(edges.length)patch.edges=[...s.edges,...edges]
    if(strokes.length)patch.runeInk=[...s.strokes,...strokes]
    change(patch)
  }
  function insertFiles(items,clientX,clientY,world){
    if(expanded)return expanded.studio.insertFiles(items,clientX,clientY,world)
    if(!items?.length||signal.aborted)return
    const p=world??(clientX==null?middle():s.camera.world(gestures.screen({clientX,clientY})))
    const added=[]
    let x=0,y=0,rowH=0
    for(const item of items) {
      if(!item?.file)continue
      const pdf=/\.pdf$/i.test(item.file)
      const base=/\.(?:base|canvas)$/i.test(item.file)
      const kind=mediaKind(item.file)
      const scale=item.width&&item.height?Math.min(440/item.width,340/item.height,1):null
      const w=base?560:pdf?460:scale?Math.max(40,Math.round(item.width*scale)):kind==='audio'?320:360
      const h=base?360:pdf?340:scale?Math.max(40,Math.round(item.height*scale)):kind==='audio'?110:kind==='video'?203:255
      if(x>0&&x+w>Math.max(w,s.w*.88/s.camera.z)){x=0;y+=rowH+22;rowH=0}
      const n={...newItem('file',w,h,p),file:item.file}
      if(base&&item.subpath)n.subpath=item.subpath
      if(items.length>1){n.x=Math.round(p.x+x);n.y=Math.round(p.y+y)}
      x+=w+22;rowH=Math.max(rowH,h)
      added.push(pdf?withSpec(n,{type:'pdf',file:item.file,page:item.page||1,rect:item.rect||null}):n)
    }
    if(!added.length)return
    clear();s.tool='select'
    for(const n of added)s.selected.add(n.id)
    change({nodes:[...s.nodes,...added]})
    if(added.length>1)fit()
  }
  async function importFiles(files,x,y) {
    if(!files.length)return
    const g=docGeneration
    const items=await host.importFiles(Array.from(files))
    if(g===docGeneration)insertFiles(items,x,y)
  }
  function record(){
    if(recorder){recorder.stop();return}
    recorder=createRecorder(mic,{
      onError:error,
      onClip:file=>importFiles([file]),
      onStop(){recorder=null;repaint()}
    })
    repaint()
  }
  function load(board,title=host.title||'未命名',format='canvas',draft={},unsaved=false){
    contextMenu?.hide?.()
    if(signal.aborted)return
    if(recorder)throw new Error('请先停止录音')
    const next=core.removeSvgProxy?core.removeSvgProxy(board):clone(board)
    drop.hidden=true
    gestures.cancel()
    view.reset();clear()
    if(s.title!==title||s.format!==format){overrides={};s.preferences={...defaults}}
    restored=unsaved;composing=false;assetDirty=false
    docGeneration++;s.board=next;s.active=null;s.title=title;s.format=format
    s.drafts=new Map(Object.entries(draft||{}));s.originals.clear()
    s.collapsed.clear();s.hidden.clear()
    past.length=future.length=0
    clipboard=null;editGroup=null;dirty=unsaved;revision=++sequence;s.tool='select'
    savedRevision=unsaved?null:revision
    ui.toggle('')
    fit()
    view.draw()
    chromeUpdate()
  }
  function canAutoSave(){return !restored&&!expanded&&!composing&&!s.locked&&!loading&&!s.saving&&!s.gesture&&!recorder&&!signal.aborted}
  async function save(format=s.format,as=format!==s.format,automatic=false){
    if(automatic&&(!canAutoSave()||!dirty))return false
    if(s.saving||s.locked||s.gesture||signal.aborted)return false
    if(recorder){error('请先停止录音');return false}
    if(!automatic)view.blur()
    editGroup=null
    const mark=revision,token=docGeneration
    const files=drafts(), board=serialize()
    s.saving=true;chromeUpdate()
    try{
      const result=await host.save(board,format,as,files,automatic)
      if(result===false||token!==docGeneration||signal.aborted)return false
      if(!host.saveWithNotes)for(const [file,text] of Object.entries(files)) await host.writeText(file,text)
      if(token!==docGeneration||signal.aborted)return false
      s.title=result?.title||s.title
      s.format=result?.format||format
      // 只标记实际写入的版本。撤销回该版本即为干净，撤销后再编辑会产生新编号。
      savedRevision=mark
      assetDirty=false
      if(result?.nested)ui.notice('子画布已更新，请下载主画布或附件包以保留更改')
      dirty=revision!==savedRevision
      if(!automatic)restored=false
      // 草稿映射中缺少某个键意味着使用当时的磁盘原文。保存结束后，当前编辑与
      // 两个历史栈都要切换到新的基准，否则等待保存时的撤销会被下次保存吞掉。
      const written=Object.entries(files)
      if(written.length){
        for(const state of [s,...past,...future]){
          const next=new Map(state.drafts)
          for(const [file,text] of written){
            const content=state.drafts.get(file)??s.originals.get(file)
            if(content===text)next.delete(file)
            else if(content!=null)next.set(file,content)
          }
          state.drafts=next
        }
        for(const [file,text] of written)s.originals.set(file,text)
      }
      if(!automatic&&!dirty)host.onManualSave?.()
      if(host.history?.record){
        const savedToken=docGeneration
        void Promise.resolve(host.history.record(board,automatic?'auto':'manual')).then(result=>{
          if(savedToken===docGeneration&&!signal.aborted&&ui.opened==='history'&&result?.entries){
            ui.history?.setEntries(result.entries)
          }
        }).catch(()=>{})
      }
      return true
    }catch(e){error(e);return false}
    finally{s.saving=false;if(!signal.aborted)chromeUpdate()}
  }
  async function replace(open,files=null){
    if(recorder||s.saving){error('请等待保存或录音完成');return}
    if(dirty&&!await prompt('放弃未保存的更改？',null,'放弃并继续'))return
    view.blur()
    s.locked=true;loading=true;view.stage.inert=true
    chromeUpdate()
    try{
      let result
      if(files)result=host.openDroppedFiles?await host.openDroppedFiles(files):await host.openDropped(files[0])
      else if(open)result=await host.open()
      else result=host.new?await host.new():{board:{},title:'未命名',format:'canvas'}
      if(result)load(result.board,result.title,result.format)
    }finally{
      s.locked=false;loading=false;view.stage.inert=false
      if(!signal.aborted)chromeUpdate()
    }
  }
  function switchTool(name) {
    gestures.cancel()
    view.ink.cursor(null)
    s.tool=name
    if(brushes.includes(name)) {
      ;[s.width,s.opacity]=brushDefaults[name]
      if(name==='highlighter')s.color='#ffcf45'
      if(ui.opened!=='palette')ui.toggle('palette')
    }else {
      if(primitives.includes(name)){s.width=2;s.opacity=1}
      ui.toggle('')
    }
    if(name!=='select')clear()
    repaint()
  }
  async function action(name,value,at) {
    if(expanded)return expanded.studio.action(name,value,at)
    if(leave&&['open','new','save-as','package','save-canvas','save-excalidraw','save-excalidraw.md'].includes(name)){
      error('请先返回主画布，再使用文档菜单');return
    }
    if(signal.aborted||loading||s.locked)return
    try{
      if(['menu','help','palette','settings','history'].includes(name)||name==='arrange'&&!value?.mode) {ui.toggle(name);return}
      if(ui.opened!=='palette')ui.toggle('')
      view.blur()
      if(tools.includes(name)){switchTool(name);return}
      if(s.gesture)gestures.cancel()
      switch(name) {
        case 'new':case 'open':await replace(name==='open');break
        case 'reveal-file':await host.revealFile?.(value??null);break
        case 'save':await save();break
        case 'save-as':await save(s.format,true);break
        case 'save-canvas':case 'save-excalidraw':case 'save-excalidraw.md':await save(name.slice(5),true);break
        case 'package':
          if(!s.saving&&!recorder&&host.package)await host.package(serialize(),s.format,drafts())
          break
        case 'import':importAt=at;fileInput.click();break
        case 'vault-file':case 'base':{
          const token=docGeneration
          const path=await host.pickVaultFile?.(name==='base')
          if(path&&token===docGeneration)insertFiles([{file:path}],null,null,at)
          break
        }
        case 'formula':await editSpecial(null,{type:'latex',source:'\\int_0^1 x^2\\,dx = \\frac{1}{3}'},at);break
        case 'mermaid':await editSpecial(null,{type:'mermaid',source:'flowchart LR\n    A[构思] --> B[绘制]\n    B --> C[交付]'},at);break
        case 'pdf':await choosePdf(at);break
        case 'record':record();break
        case 'pin':s.pinned=!!(await host.pin?.(!s.pinned));repaint();break
        case 'note':addNote(at);break
        case 'group':add({...newItem('group',420,310,at),label:'新分组'},true);break
        case 'link':{
          const url=await prompt('网页链接','https://','添加')
          if(url&&url.trim())add({...newItem('link',276,100,at),url:url.trim()})
          break
        }
        case 'edit':await edit(selectedNodes()[0]);break
        case 'front':case 'back':reorder(name==='front');break
        case 'start':case 'end':{
          const edge=s.edges.find(e=>e.id===s.edge)
          if(edge)edgeChange(name==='start'?{fromEnd:edge.fromEnd==='arrow'?'none':'arrow'}:{toEnd:edge.toEnd==='none'?'arrow':'none'})
          break
        }
        case 'width':case 'opacity':case 'color':applyStyle(name,value);break
        case 'group-selection':groupSelection();break
        case 'ungroup':groupContents(true);break
        case 'select-contents':groupContents(false);break
        case 'arrange':await arrange(value);break
        case 'copy':clipboard=capture();break
        case 'cut':clipboard=capture();if(clipboard)eraseSelection();break
        case 'paste':paste(clipboard,at);break
        case 'duplicate':paste(capture());break
        case 'delete':eraseSelection();break
        case 'select-all':{
          clear()
          for(const n of s.nodes)if(!s.hidden.has(n.id))s.selected.add(n.id)
          for(const st of s.strokes)s.selectedInk.add(st.id)
          repaint()
          break
        }
        case 'undo':case 'redo':history(name==='undo');break
        case 'plus':case 'minus':case 'one':{
          shouldFit=false
          s.camera.zoom(viewportCenter(),name==='plus'?1.25:name==='minus'?.8:1/s.camera.target)
          repaint(false);break
        }
        case 'fit':fit();break
      }
    }catch(e){error(e)}
  }
  function keydown(e) {
    if(expanded||inline)return
    if(e.target.closest?.('.rc-arrange,.rc-quick-settings,.rc-history,.rc-context-menu,.rc-base-content'))return
    const mod=e.ctrlKey||e.metaKey
    const key=e.key.toLowerCase()
    const input=e.target.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only],.rc-native-editing')
    if(s.locked||e.isComposing||input&&!(mod&&(key==='s'||key==='m'&&e.shiftKey)))return
    const order=mod&&e.shiftKey?({arrowleft:'left',arrowright:'right',arrowup:'top',arrowdown:'bottom'})[key]:
      e.altKey&&!mod?({h:'distribute-x',v:'distribute-y'})[key]:null
    if(order&&s.selected.size+s.selectedInk.size){
      e.preventDefault();e.stopPropagation()
      if(!e.repeat)void action('arrange',{...ui.arrangeOptions(),mode:order})
      return
    }
    if(e.altKey)return
    let command=mod?modKeys[key]:letters[key]
    if(mod&&key==='z'&&e.shiftKey)command='redo'
    if(mod&&key==='g'&&e.shiftKey)command='ungroup'
    if(mod&&key==='l'&&e.shiftKey)command='arrange'
    if(mod&&key==='s'&&e.shiftKey)command='save-as'
    if(mod&&key==='m'&&e.shiftKey)command='save-excalidraw.md'
    if(!mod && ['delete','backspace'].includes(key))command='delete'
    if(!mod && key==='enter') {
      const node=selectedNodes()[0]
      if(node?.type==='group'){fold(node.id);e.preventDefault();return}
      command='edit'
    }
    if(!mod && key==='escape') {
      e.preventDefault()
      if(s.gesture)gestures.cancel()
      else if(ui.opened)ui.toggle('')
      else if(leave&&s.tool==='select'&&!s.selected.size&&!s.selectedInk.size&&!s.edge)leave()
      else if(s.tool!=='select')switchTool('select')
      else {clear();repaint()}
      return
    }
    if(!mod && key===' '){s.space=true;e.preventDefault();repaint();return}
    if(!command)return
    if(command==='paste'&&!clipboard)return
    e.preventDefault();e.stopPropagation()
    if(!e.repeat||['plus','minus'].includes(command))void action(command)
  }
  listen(root,'keydown',keydown,{capture:true})
  function unspace(){if(s.space){s.space=false;repaint()}}
  listen(root,'keyup',e=>{if(e.key===' ')unspace()},{capture:true})
  listen(root,'compositionstart',()=>{composing=true}, {capture:true})
  listen(root,'compositionend',()=>{composing=false}, {capture:true})
  listen(win,'blur',()=>{unspace();gestures.cancel()})
  listen(view.stage,'pointerdown',()=>{shouldFit=false},{capture:true})
  listen(view.stage,'wheel',()=>{shouldFit=false},{capture:true,passive:true})
  const fileInput=append(root,'',null,'input')
  fileInput.type='file'; fileInput.multiple=true;fileInput.hidden=true
  fileInput.accept='image/*,video/*,audio/*,.pdf,.md,.markdown,.base,.canvas,.excalidraw'
  async function receiveFiles(files,x,y) {
    if(s.locked||!files.length)return
    if(files.some(f=>/\.canvas$/i.test(f.name)))return importFiles(files,x,y)
    if(leave&&files.some(f=>documentName.test(f.name))){error('请从主画布打开其他绘图');return}
    const token=docGeneration
    const isBoard=files.some(f=>documentName.test(f.name)) || await host.hasDocument?.(files)
    if(token!==docGeneration||signal.aborted||s.locked)return
    if(!isBoard)return importFiles(files,x,y)
    if(!host.openDroppedFiles&&!host.openDropped){error('请从文档菜单打开画布');return}
    await replace(true,files)
  }
  listen(fileInput,'change',()=>{
    const files=Array.from(fileInput.files);fileInput.value=''
    const at=importAt;importAt=undefined
    if(at&&!files.some(f=>documentName.test(f.name))){
      const generation=docGeneration
      host.importFiles(files).then(items=>{if(generation===docGeneration)insertFiles(items,null,null,at)}).catch(error)
    }else receiveFiles(files).catch(error)
  })
  listen(root,'dragover',e=>{
    if(expanded||e.target.closest?.('.rc-base-content'))return
    if(!e.dataTransfer?.types.includes('Files'))return
    e.preventDefault();drop.hidden=false
  },{capture:true})
  listen(root,'dragleave',e=>{if(!root.contains(e.relatedTarget))drop.hidden=true})
  // 宿主可优先拦截导入文档或库内文件，在捕获阶段就要撤掉拖入提示。
  listen(win,'drop',()=>{drop.hidden=true},{capture:true})
  listen(win,'dragend',()=>{drop.hidden=true})
  listen(root,'drop',e=>{
    if(expanded||e.target.closest?.('.rc-base-content'))return
    drop.hidden=true
    if(!e.dataTransfer?.files.length)return
    e.preventDefault();e.stopPropagation()
    receiveFiles(Array.from(e.dataTransfer.files),e.clientX,e.clientY).catch(error)
  },{capture:true})
  listen(root,'paste',e=>{
    if(expanded)return
    if(e.target.closest('[data-interactive]')||!e.clipboardData?.files.length)return
    e.preventDefault()
    receiveFiles(Array.from(e.clipboardData.files)).catch(error)
  })
  function destroy() {
    if(signal.aborted)return
    contextMenu?.hide?.()
    lifetime.abort();observer.disconnect()
    if(frame!==null)win.cancelAnimationFrame(frame)
    recorder?.destroy()
    view.destroy();ui.destroy()
    root.replaceChildren()
    root.classList.remove('rc-studio')
  }
  load({},s.title,s.format)
  if(doc.activeElement===doc.body&&root.parentNode===doc.body)view.stage.focus({preventScroll:true})
  return {destroy,load,serialize,drafts,fit,save,action,insertFiles,isDirty:()=>dirty||!!expanded?.studio.isDirty(),isRecording:()=>!!recorder||!!expanded?.studio.isRecording(),
    activeChild:()=>!!expanded,isBusy:()=>s.saving||s.locked||!!s.gesture||!!expanded,notify:error,
    refit(active=false){
      resize();fit()
      // 调整视口和重绘在同一次布局内完成，避免浏览器先展示重置尺寸后的空帧。
      view.draw(true)
      if(active){enteredAt=win.performance.now();view.stage.focus({preventScroll:true})}
    },
    isRecovered:()=>restored,isOwnDirty:()=>dirty,flushEdit:()=>view.blur(),
    updatePreferences,preferences:()=>({...s.preferences}),canAutoSave,saveAuto:()=>save(s.format,false,true),
    refreshHistory:()=>ui.opened==='history'?refreshHistory(false):undefined,restoreBoard}
}
