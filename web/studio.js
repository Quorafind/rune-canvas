import { append, ask, chrome, icon } from './ui/chrome.js'
import { createSearchPanel, openQuickLinkPicker } from './ui/search-panel.js'
import { layersPanel } from './ui/layers-panel.js'
import { delayCall, stopDelay } from './timers.js'
import { Camera, anchor, bounds, clamp, colorOf, contains, curve, isDarkSurface, marqueeHits, uid } from './ui/geometry.js'
import { EDGE_DASHES, EDGE_DASH_LABELS, EDGE_SHAPE_LABELS, edgeStyleOf } from './ui/edge-path.js'
import { applyEdgeStyleAttr, resolveEdgeMenuConfig } from './edge-style-menu.js'
import { captureRegionPng, copyRegionPngToClipboard, saveRegionPng } from './region-capture.js'
import { applyThemeToRoot, getTheme, normalizeTheme, resolveThemeId, themePalette } from './themes.js'
import { createView, markdown, isBase } from './ui/view.js'
import { showContextMenu } from './ui/context-menu.js'
import { canvasMenuItems, regionBoxMenuItems, wireDropMenuItems } from './ui/menu-items.js'
import { installTooltips } from './ui/tooltips.js'
import {isCanvas,nestedCard} from './nested.js'
import {isDrawing} from './ui/drawing-file.js'
import { brushes, linearPrimitives, primitives, installGestures } from './ui/gestures.js'
import { createRecorder, mediaKind } from './media.js'
import { transform } from './ink.js'
import { isEditablePolyline, isShape, isTextBoxShape, shapeWorldPoints } from './shapes.js'
import {specOf,withSpec} from './embedded.js'
import {editEmbed} from './embedded-editor.js'
import {arrangeSelection,contents} from './arrangement.js'
import {normalizePreferences} from './preferences.js'
import {
  MINDMAP_DIRECTIONS, collectSubtreeIds, computeCollapsedState, createChildNode,
  createFloatingNode, createSiblingNode, deleteMindmapNode, exportMindmapToMarkdown,
  findRootId, hasMindmapParent, layoutAllMindmaps, layoutMindmapTree, navigateMindmap,
  normalizeMindmap, reorderSibling, splitMarkdownToMindmap, toggleNodeCollapse,
} from './mindmap.js'

const clone = value => structuredClone(value)
const documentName = /\.(canvas|excalidraw(?:\.md)?)$/i
const tools = ['select','hand', ...brushes,...primitives]
const brushDefaults = {pen:[4,1],pencil:[2,.82],highlighter:[18,.34],eraser:[24,1]}
const letters = {v:'select',h:'hand',p:'pen',b:'pencil',m:'highlighter',e:'eraser',r:'rectangle',o:'ellipse',d:'diamond',l:'line',a:'arrow',t:'note',g:'group',f:'fit',c:'palette','?':'help','+':'plus','=':'plus','-':'minus','0':'one'}
const modKeys = {n:'new',o:'open',s:'save',a:'select-all',k:'link',i:'import',z:'undo',y:'redo',g:'group-selection',d:'duplicate',c:'copy',v:'paste',x:'cut'}

function recolor(n,c,activePalette) {
  const next={...n}
  if(c)next.color=c
  else delete next.color
  if(isShape(next)) next.excalidraw={...next.excalidraw,strokeColor:colorOf(c,'#213130',activePalette)}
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
    shapeStyle:{backgroundColor:'transparent',fillStyle:'solid',strokeStyle:'solid',roughness:1,roundness:null},
    polyline:null,pendingWire:null,pendingRegion:null,altHover:null,hovered:null,
    editingEdge:null,editingShape:null,edgeMenuConfig:null,
    themeId:'default',palette:themePalette('default'),
    selected:new Set(),selectedInk:new Set(),edge:null,active:null,hidden:new Map(),hiddenInk:new Set(),collapsed:new Map(),collapsedCounts:new Map(),
    mmCounts:new Map(),mmParents:new Map(),spacePanned:false,touchMode:false,
    searchHits:new Set(),searchCurrent:null,colorBrush:false,connected:null,
    drafts:new Map(), originals:new Map(), saving:false,locked:false,pinned:false,
    get nodes(){return this.board.nodes||[]},
    get edges(){return this.board.edges||[]},
    get strokes(){return this.board.runeInk||[]},
    display(n){return this.collapsed.has(n.id)?{...n,height:40}:n}
  }
  const past=[],future=[]
  let dirty=false,revision=0,savedRevision=0,sequence=0,docGeneration=0,clipboard=null
  let frame=null,frameTimer=null,lastFrame=0,full=true,recorder=null,editGroup=null,loading=false
  let shouldFit=true
  let layoutRequest=0,historyRequest=0,defaults=normalizePreferences(host.preferences),overrides={}
  let restored=false,composing=false
  let saveError=null,activeSavePromise=null,assetVersion=0
  let closeQuickLink=null,autoResizeTimer=null,connKey='',pendingLink=null,importWire=null,pendingRegionBox=null,importRegion=null
  const {depth=0,ancestors=[],leave,inline=false}=navigation
  let expanded=null,returnScale=0,enteredAt=0,assetDirty=false
  if(inline)root.classList.add('rc-inline-view')
  if(host.openNested)host.nestedChanged=()=>{assetDirty=dirty=true;assetVersion++;notify()}
  function syncTheme() {
    const nextId = resolveThemeId(s.board?.runeTheme, s.preferences?.colorTheme)
    const nextDark = isDarkSurface(root)
    const changed = nextId !== s.themeId || nextDark !== s.dark
    s.themeId = nextId
    s.dark = nextDark
    s.palette = themePalette(nextId)
    applyThemeToRoot(root, nextId, nextDark)
    return changed
  }
  function currentEdgeMenuConfig() {
    const cfg = resolveEdgeMenuConfig({
      customJson: s.preferences?.edgeStyleMenuJson || '',
      hostConfig: host.getEdgeStyleMenuConfig?.() ?? null,
      syncHost: s.preferences?.syncCanvasStyleMenu !== false,
    })
    s.edgeMenuConfig = cfg
    return cfg
  }
  currentEdgeMenuConfig()
  function updatePreferences(values){
    const previous=s.preferences
    defaults=normalizePreferences(values)
    s.preferences={...defaults,...overrides}
    currentEdgeMenuConfig()
    const themeChanged=syncTheme()
    view.updateChildren(s.preferences)
    host.onPreferencesChange?.({...s.preferences},previous)
    if(themeChanged)view.refreshTheme()
    else repaint()
  }
  const view=createView(root,s,host,core,{repaint,error,editText,leftEdit,child,baseSource,openBase:node=>edit(node),onEditStateChange:()=>chromeUpdate()})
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
        ui.toggle('');view.blur();s.camera.stop();expanded=card;host.onNestedChange?.(true);return true
      },
      deactivate(card){
        if(expanded!==card)return
        expanded=null
        host.onNestedChange?.(false)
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
  const searchUi = createSearchPanel(root, {
    icon,
    onQuery: async (query, opts) => {
      if (!core.searchCanvas) return []
      const noteTexts = await collectNoteTexts(true)
      return core.searchCanvas(s.board, query, noteTexts, opts) || []
    },
    onJump: (hits, idx) => {
      s.searchHits = new Set(hits.filter(h => h.kind === 'node').map(h => h.id))
      s.searchCurrent = idx >= 0 && hits[idx] ? hits[idx] : null
      if (s.searchCurrent) {
        if (s.searchCurrent.kind === 'node') {
          const targetId = s.searchCurrent.id
          if (!s.hidden.has(targetId)) {
            clear()
            s.selected.add(targetId)
            focusNode(targetId)
          }
        } else if (s.searchCurrent.kind === 'edge') {
          const edge = s.edges.find(e => e.id === s.searchCurrent.id)
          if (edge) {
            clear()
            s.edge = edge.id
            const from = s.nodes.find(n => n.id === edge.fromNode)
            const to = s.nodes.find(n => n.id === edge.toNode)
            const box = bounds([from, to].filter(Boolean).map(n => s.display(n)))
            if (box) { shouldFit = false; s.camera.focus(box, s.w, s.h) }
          }
        }
      }
      repaint()
    },
    onEdit: hit => {
      if (!hit) return
      if (hit.kind === 'node') {
        const node = s.nodes.find(n => n.id === hit.id)
        if (node) void edit(node)
      } else if (hit.kind === 'edge') {
        clear(); s.edge = hit.id; void edit(null)
      }
    },
    onClose: () => {
      s.searchHits.clear()
      s.searchCurrent = null
      view.stage.focus?.({ preventScroll: true })
      repaint()
    },
  })
  const layersUi = layersPanel(root, {
    onClose() { layersUi.setOpen(false); chromeUpdate() },
    onSelect(item, { additive = false } = {}) {
      if (s.locked) return
      view.blur()
      if (!additive) clear()
      if (item.kind === 'node') {
        if (s.hidden.has(item.id)) {
          ui.notice(item.ownHidden ? '该图层已隐藏，点击眼睛图标可恢复显示' : '该图层位于已折叠或隐藏的群组中')
        } else if (additive && s.selected.has(item.id)) {
          s.selected.delete(item.id)
        } else {
          s.selected.add(item.id)
        }
      } else {
        const allVisible = item.ids.every(id => !s.hiddenInk.has(id))
        if (!allVisible) {
          ui.notice('该笔迹图层已隐藏，点击眼睛图标可恢复显示')
        } else if (additive && item.ids.every(id => s.selectedInk.has(id))) {
          for (const id of item.ids) s.selectedInk.delete(id)
        } else {
          for (const id of item.ids) s.selectedInk.add(id)
        }
      }
      repaint()
    },
    onFocus(item) {
      if (s.locked) return
      view.blur()
      if (item.kind === 'node') {
        const node = s.nodes.find(n => n.id === item.id)
        if (!node) return
        // 双击定位隐藏在折叠群组里的卡片时，自动展开其外层折叠群组
        const foldedAncestors = []
        for (const g of s.nodes) {
          if (g.type === 'group' && g.runeGroupFolded && g.id !== node.id && contains(g, node)) {
            foldedAncestors.push(g.id)
          }
        }
        if (foldedAncestors.length) {
          const idSet = new Set(foldedAncestors)
          change({
            nodes: s.nodes.map(n => {
              if (!idSet.has(n.id)) return n
              const copy = { ...n }
              delete copy.runeGroupFolded
              return copy
            }),
          })
        }
        if (s.hidden.has(node.id)) {
          shouldFit = false
          s.camera.focus(node, s.w, s.h)
          ui.notice('已定位到已隐藏图层，点击眼睛图标可重新显示')
          repaint()
          return
        }
        clear()
        s.selected.add(node.id)
        focusNode(node.id)
        repaint()
      } else {
        const list = s.strokes.filter(st => item.ids.includes(st.id))
        const box = bounds(list.map(st => view.ink.bounds(st)))
        if (!box) return
        shouldFit = false
        s.camera.focus(box, s.w, s.h)
        if (item.ids.every(id => !s.hiddenInk.has(id))) {
          clear()
          for (const id of item.ids) s.selectedInk.add(id)
        }
        repaint()
      }
    },
    onToggleHide(item) {
      if (s.locked) return
      if (item.kind === 'node') toggleNodeHidden([item.id])
      else toggleInkHidden(item.ids)
    },
    onToggleFold(groupId) {
      if (!s.locked) fold(groupId)
    },
    onShowAll() {
      if (!s.locked) showAllHidden()
    },
    onMoveOrder(item, delta) {
      if (!s.locked) stepLayerOrder(item, delta)
    },
  })
  const ui=chrome(root,action,Boolean(host.pin),typeof host.package==='function',{
    global:host.openSettings,
    nested:Boolean(leave||host.nested),
    change(patch){
      const values=normalizePreferences({...s.preferences,...patch})
      for(const key of Object.keys(patch))if(Object.hasOwn(defaults,key))overrides[key]=values[key]
      updatePreferences(defaults)
    },
    boardTheme(nextTheme){ void action('board-theme', nextTheme) },
    reset(){overrides={};updatePreferences(defaults)}
  }, historyHooks, Boolean(host.revealFile), [searchUi.element, layersUi.element],
    typeof host.startDrag === 'function' ? ev => host.startDrag(ev, selectedNodes()) : null,
    Boolean(host.ai))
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
  function subtreeIds(baseSet) {
    const out = new Set(baseSet)
    for (const id of baseSet) {
      for (const sub of collectSubtreeIds(core, s.board, id)) out.add(sub)
    }
    return out
  }
  const gestures=installGestures(s,view,{clear,hideMenu,fold,toggleCardFold,brushTarget,brushSelection,toggleMindmapCollapse,mindmapEnabled:()=>mindmapConfig().enabled,subtreeIds,probeNestedCard,probeNestedDrop,completeExtract,completeInject,dropWire,dropRegionBox,touchFeedback,touchUndo,touchRedo,edit,addNote,repaint,commit,makeShape,makePolyline,getShapePoints,applyShapePoints,members,context,nestedWheel},signal)
  if(leave&&!inline){
    const back=append(root,'rc-sub-back','← 返回上一级  ·  第 '+depth+' 层','button')
    back.dataset.interactive=''
    back.type='button'
    back.onclick=leave
  }
  installTooltips(root,signal)
  let contextMenu=null, importAt
  function clearPendingWire() {
    pendingLink = null
    importWire = null
    if (s.pendingWire) {
      s.pendingWire = null
      repaint(false)
    }
  }
  function clearPendingRegion() {
    pendingRegionBox = null
    importRegion = null
    if (s.pendingRegion) {
      s.pendingRegion = null
      repaint(false)
    }
  }
  async function exportRegionScreenshot(rect, mode) {
    try {
      ui.notice(mode === 'copy' ? '正在生成选中区域高清截图…' : '正在导出选中区域截图…')
      const { blob, width, height } = await captureRegionPng({ s, root, view, core, rect })
      if (signal.aborted) return
      if (mode === 'copy') {
        view.stage.focus?.({ preventScroll: true })
        const ok = await copyRegionPngToClipboard(blob, win)
        if (ok) {
          ui.notice(`已复制选中区域 PNG 截图到剪贴板（${width}×${height}）`)
          return
        }
        const cleanTitle = (s.title || 'canvas').replace(/\.(canvas|excalidraw(?:\.md)?)$/i, '').replace(/[\\/:*?"<>|]/g, '_')
        const saved = await saveRegionPng(blob, { host, doc, win, suggestedName: `${cleanTitle}-region-${Date.now()}.png` })
        ui.notice(`剪贴板写入受限，已自动保存截图：${saved.path}`)
      } else {
        const cleanTitle = (s.title || 'canvas').replace(/\.(canvas|excalidraw(?:\.md)?)$/i, '').replace(/[\\/:*?"<>|]/g, '_')
        const saved = await saveRegionPng(blob, { host, doc, win, suggestedName: `${cleanTitle}-region-${Date.now()}.png` })
        ui.notice(saved.kind === 'vault'
          ? `已保存区域截图到库内：${saved.path}（${width}×${height}）`
          : `已下载区域截图：${saved.path}（${width}×${height}）`)
      }
    } catch (e) {
      error('区域截图导出失败：' + (e?.message || e))
    }
  }
  function dropRegionBox({ rect, clientX, clientY, event }) {
    if (s.locked || signal.aborted || loading) return
    clearPendingWire()
    contextMenu?.hide?.()
    ui.toggle('')
    s.pendingRegion = rect
    repaint(false)
    const generation = docGeneration
    const center = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
    let picked = false
    const menuEvent = {
      type: 'pointerup',
      button: 0,
      clientX: Number.isFinite(clientX) ? clientX : event?.clientX ?? 0,
      clientY: Number.isFinite(clientY) ? clientY : event?.clientY ?? 0,
      timeStamp: event?.timeStamp ?? 0,
      preventDefault() { event?.preventDefault?.() },
    }
    const items = regionBoxMenuItems({ vault: Boolean(host.pickVaultFile) }, key => {
      picked = true
      if (generation !== docGeneration || signal.aborted) {
        clearPendingRegion()
        return
      }
      if (key === 'region-copy-png' || key === 'region-save-png') {
        clearPendingRegion()
        void exportRegionScreenshot(rect, key === 'region-copy-png' ? 'copy' : 'save')
        return
      }
      const regionSpec = { rect, generation }
      if (key === 'import') {
        importRegion = regionSpec
        importAt = center
        fileInput.click()
        return
      }
      pendingRegionBox = regionSpec
      void Promise.resolve(action(key, undefined, center)).finally(() => {
        if (pendingRegionBox === regionSpec) clearPendingRegion()
      })
    })
    const onClose = () => {
      if (!picked) clearPendingRegion()
    }
    contextMenu = host.contextMenu
      ? host.contextMenu(menuEvent, items, onClose)
      : showContextMenu(root, menuEvent, items, signal, onClose)
  }
  function oppositeSide(fromSide, srcRect, toWorld) {
    const start = anchor(srcRect, fromSide)
    const dx = toWorld.x - start.x
    const dy = toWorld.y - start.y
    if (Math.hypot(dx, dy) < 12) {
      return ({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' })[fromSide] || 'left'
    }
    return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'left' : 'right') : (dy >= 0 ? 'top' : 'bottom')
  }
  function anchoredCenter(world, width, height, toSide) {
    if (toSide === 'left') return { x: Math.round(world.x + width / 2), y: Math.round(world.y) }
    if (toSide === 'right') return { x: Math.round(world.x - width / 2), y: Math.round(world.y) }
    if (toSide === 'top') return { x: Math.round(world.x), y: Math.round(world.y + height / 2) }
    if (toSide === 'bottom') return { x: Math.round(world.x), y: Math.round(world.y - height / 2) }
    return world
  }
  function dropWire({ fromNode, fromSide, world, clientX, clientY, event }) {
    if (s.locked || signal.aborted || loading) return
    const src = s.nodes.find(n => n.id === fromNode)
    if (!src) return
    contextMenu?.hide?.()
    ui.toggle('')
    const toSide = oppositeSide(fromSide, s.display(src), world)
    s.pendingWire = { fromNode, fromSide, to: world, toSide }
    repaint(false)
    const generation = docGeneration
    const hasExisting = s.nodes.some(n =>
      n.id !== fromNode && n.type !== 'group' && !isShape(n) && !s.hidden.has(n.id)
    )
    let picked = false
    const menuEvent = {
      type: 'pointerup',
      button: 0,
      clientX: Number.isFinite(clientX) ? clientX : event?.clientX ?? 0,
      clientY: Number.isFinite(clientY) ? clientY : event?.clientY ?? 0,
      timeStamp: event?.timeStamp ?? 0,
      preventDefault() { event?.preventDefault?.() },
    }
    const items = wireDropMenuItems({ vault: Boolean(host.pickVaultFile), hasExisting }, key => {
      picked = true
      if (generation !== docGeneration || signal.aborted) {
        clearPendingWire()
        return
      }
      if (key === 'existing') {
        s.pendingWire = null
        pendingLink = null
        repaint(false)
        openQuickLink(src, fromSide)
        return
      }
      const linkSpec = { fromNode, fromSide, toSide, world, generation }
      if (key === 'import') {
        importWire = linkSpec
        importAt = world
        fileInput.click()
        return
      }
      pendingLink = linkSpec
      void Promise.resolve(action(key, undefined, world)).finally(() => {
        if (pendingLink === linkSpec) clearPendingWire()
      })
    })
    const onClose = () => {
      if (!picked) clearPendingWire()
    }
    contextMenu = host.contextMenu
      ? host.contextMenu(menuEvent, items, onClose)
      : showContextMenu(root, menuEvent, items, signal, onClose)
  }
  function context(event,at){
    if(s.locked||s.gesture||signal.aborted||loading)return
    clearPendingWire()
    contextMenu?.hide?.()
    ui.toggle('')
    const edge=s.edges.find(e=>e.id===event.target?.closest?.('[data-edge]')?.dataset.edge)
    const stroke=edge?null:view.ink.hit(s.strokes,at,5/s.camera.z,s.hiddenInk)
    const node=stroke==null&&!edge?view.hit(at):null
    if(edge){clear();s.edge=edge.id}
    else if(stroke!=null){
      if(!s.selectedInk.has(stroke)){
        clear()
        const hitStroke=s.strokes.find(st=>st.id===stroke)
        if(hitStroke?.groupId){
          for(const st of s.strokes)if(st.groupId===hitStroke.groupId&&!st.hidden&&!s.hiddenInk.has(st.id))s.selectedInk.add(st.id)
        }else{
          s.selectedInk.add(stroke)
        }
      }
    }
    else if(node){if(!s.selected.has(node.id)){clear();s.selected.add(node.id)}}
    else clear()
    const generation=docGeneration
    const chosen=selectedNodes()
    const mmCfg=mindmapConfig()
    const singleNode=chosen.length===1&&!s.selectedInk.size?chosen[0]:null
    const mindmapMenu={
      enabled:mmCfg.enabled,
      hasParent:Boolean(singleNode&&hasMindmapParent(core,s.board,singleNode.id)),
      hasChildren:Boolean(singleNode&&s.mmParents.has(singleNode.id)),
      collapsed:Boolean(singleNode?.collapsed),
      canSplitHeadings:Boolean(singleNode&&!isShape(singleNode)&&!specOf(singleNode)&&(singleNode.type==='text'||markdown(singleNode))),
    }
    const baseIdsForMenu=singleNode&&!isShape(singleNode)&&!specOf(singleNode)&&(singleNode.type==='text'||markdown(singleNode))&&typeof host.renderDynamicCard==='function'
      ?(view.upstreamBasesOf?.(singleNode.id)||[])
      :[]
    const rawForMenu=baseIdsForMenu.length
      ?(markdown(singleNode)?(s.drafts.get(singleNode.file)??s.originals.get(singleNode.file)??''):(singleNode.text||''))
      :''
    const dynamicCardMenu=baseIdsForMenu.length?{
      connected:true,
      active:Boolean(host.hasDynamicSyntax?.(rawForMenu)),
    }:null
    const items=canvasMenuItems({edge,edgeStyle:edge?edgeStyleOf(edge):null,edgeMenuConfig:currentEdgeMenuConfig(),target:node,count:chosen.length+s.selectedInk.size,
      selectedNodes:chosen.length,selectedInk:s.selectedInk.size,
      selectedInkGroup:hasInkGroupSelection(),canGroupInk:canGroupInk(),
      hasHidden:hasAnyHidden(),layersOpen:layersUi.isOpen(),
      groupFolded:Boolean(singleNode?.type==='group'&&s.collapsed.has(singleNode.id)),
      groups:chosen.filter(n=>n.type==='group').length,canPaste:!!clipboard,vault:!!host.pickVaultFile,
      canReveal:Boolean(host.revealFile),mindmap:mindmapMenu,dynamicCard:dynamicCardMenu,
      aiActions:host.ai?host.ai.actionsFor(aiSelectionMeta()):null,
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
  const touchRing=append(root,'rc-touch-ring')
  touchRing.hidden=true
  function touchFeedback(point, phase) {
    if (!point || phase === 'clear') {
      touchRing.hidden = true
      touchRing.classList.remove('rc-touch-ring-armed')
      return
    }
    touchRing.style.left = Math.round(point.x) + 'px'
    touchRing.style.top = Math.round(point.y) + 'px'
    touchRing.hidden = false
    touchRing.classList.toggle('rc-touch-ring-armed', phase === 'armed')
  }
  function touchUndo() {
    if (!past.length) return
    history(true)
    ui.notice('已撤销（双指轻点）')
  }
  function touchRedo() {
    if (!future.length) return
    history(false)
    ui.notice('已重做（三指轻点）')
  }

  function error(value, isError = true) {
    if(signal.aborted)return
    const message=value?.message||String(value)
    if(host.notice)host.notice(message, isError)
    else ui.notice(message, {error: isError})
  }
  function explainSaveError(value) {
    let raw = (value?.message || String(value || '未知错误')).trim()
    raw = raw.replace(/^(?:自动)?保存失败[：:]\s*/, '')
    if(/EACCES|EPERM|read-?only|permission/i.test(raw)) return `${raw}（文件可能只读或无写入权限）`
    if(/ENOSPC|QuotaExceededError/i.test(raw)) return `${raw}（磁盘或本地存储空间不足）`
    return raw || '未知错误'
  }
  function reportSaveError(value, automatic = false) {
    if(signal.aborted)return
    const reason = explainSaveError(value)
    saveError = { message: reason, automatic, time: Date.now() }
    const prefix = automatic ? '自动保存失败：' : '保存失败：'
    const suffix = automatic ? '（自动保存已暂停，点击顶栏「保存失败」或按 Ctrl+S 可重试）' : ''
    error(prefix + reason + suffix, true)
    chromeUpdate()
  }
  async function showSaveErrorDialog() {
    if(!saveError||s.locked||signal.aborted)return
    s.locked=true
    try{
      const layer=append(root,'rc-dialog-cover')
      layer.dataset.interactive=''
      const box=append(layer,'rc-popup rc-glass',null,'div')
      box.setAttribute('role','alertdialog')
      box.setAttribute('aria-label','保存失败详情')
      append(box,'rc-panel-title',saveError.automatic?'自动保存失败':'保存失败')
      append(box,'rc-save-error-detail',saveError.message,'p')
      append(box,'rc-prompt-tip rc-save-error-tip','请检查目标文件权限、外部修改或存储空间后重试，也可先另存为新副本避免丢失更改。')
      const row=append(box,'rc-dialog-actions')
      const closeBtn=append(row,'rc-btn rc-word','关闭','button')
      closeBtn.type='button'
      let saveAsBtn=null
      if(!leave&&!host.nested){
        saveAsBtn=append(row,'rc-btn rc-word','另存为','button')
        saveAsBtn.type='button'
      }
      const retryBtn=append(row,'rc-btn rc-word rc-save','重试保存','button')
      retryBtn.type='button'
      const choice=await new Promise(resolve=>{
        const finish=v=>{layer.remove();resolve(v)}
        closeBtn.onclick=()=>finish(null)
        if(saveAsBtn)saveAsBtn.onclick=()=>finish('save-as')
        retryBtn.onclick=()=>finish('retry')
        layer.onkeydown=e=>{if(e.key==='Escape')finish(null)}
        retryBtn.focus()
      })
      s.locked=false
      if(choice==='retry')await save()
      else if(choice==='save-as')await save(s.format,true)
    }finally{s.locked=false;if(!signal.aborted)view.stage.focus({preventScroll:true})}
  }
  function resolveSelectionColor(edge) {
    const rawColors = []
    if (edge) {
      rawColors.push(edge.color || null)
    } else {
      for (const n of s.nodes) {
        if (!s.selected.has(n.id)) continue
        if (isShape(n)) rawColors.push(n.color || n.excalidraw?.strokeColor || null)
        else rawColors.push(n.color || null)
      }
      for (const st of s.strokes) {
        if (!s.selectedInk.has(st.id)) continue
        rawColors.push(st.color || null)
      }
    }
    if (!rawColors.length) return { state: 'brush', color: null }
    const resolved = rawColors.map(c => c ? colorOf(c, null, s.palette) : null)
    const first = resolved[0]
    const same = resolved.every(c => (c || '').toLowerCase() === (first || '').toLowerCase())
    if (!same) return { state: 'mixed', color: null }
    if (!first) return { state: 'none', color: null }
    return { state: 'solid', color: first }
  }
  function chromeUpdate(){
    const edge=s.edges.find(b=>b.id===s.edge)
    const target=s.selected.size?s.nodes.find(n=>s.selected.has(n.id)):null
    const selectedGroups=s.selected.size>1?s.nodes.reduce((sum,n)=>sum+Number(n.type==='group'&&s.selected.has(n.id)),0):Number(target?.type==='group')
    const selectedShapes = selectedNodes().filter(isShape)
    const shapeStyleTarget = selectedShapes.length ? selectedShapes[0].excalidraw : null
    const selColor = resolveSelectionColor(edge)
    ui.update({
      preferences:s.preferences,
      title:s.title,format:s.format,saving:s.saving,loading,dirty,saveError,pinned:s.pinned,recording:!!recorder,
      tool:s.space?'hand':s.tool,selection:s.selected.size+s.selectedInk.size+(edge?1:0),
      selectedNodes:s.selected.size,selectedGroups,selectedInk:s.selectedInk.size,edge,edgeStyle:edge?edgeStyleOf(edge):null,edgeMenuConfig:currentEdgeMenuConfig(),
      target,editing:s.active!=null||s.editingEdge!=null||s.editingShape!=null,
      canGroupSelection:canGroupSelection(),canUngroupSelection:canUngroupSelection(),isPureInkGroup:canGroupInk(),
      singleGroupFolded:Boolean(s.selected.size===1&&!s.selectedInk.size&&target?.type==='group'&&s.collapsed.has(target.id)),
      canFoldGroup:Boolean(s.selected.size===1&&!s.selectedInk.size&&target?.type==='group'),
      canHideSelection:Boolean(!edge&&(s.selected.size>0||s.selectedInk.size>0)),
      layersOpen:layersUi.isOpen(),
      hiddenCount:countOwnHidden(),
      canEdit:!!edge||s.selected.size===1&&target&&!isDrawing(target)&&(target.type!=='file'||markdown(target)||isBase(target)||isCanvas(target)),
      canFoldCard:selectedNodes().some(n=>n.type!=='group'&&!isShape(n)&&!isDrawing(n)),
      hasAiActions:Boolean(host.ai&&host.ai.actionsFor(aiSelectionMeta()).length>0),
      searchOpen:searchUi.isOpen,colorBrush:s.colorBrush,
      undo:!!past.length,redo:!!future.length,zoom:s.camera.z,
      nodeCount:s.nodes.length,edgeCount:s.edges.filter(e=>e.fromNode!==e.toNode).length,inkCount:s.strokes.length,
      color:s.color,selectionColor:selColor.color,selectionColorState:selColor.state,width:s.width,opacity:s.opacity,
      palette:s.palette,themeId:s.themeId,boardTheme:typeof s.board?.runeTheme==='string'?s.board.runeTheme:null,
      shapeStyleTarget,shapeStyle:s.shapeStyle,isShapeTool:primitives.includes(s.tool),
      mindmap:mindmapConfig()
    })
    layersUi.update({
      nodes:s.nodes,
      strokes:s.strokes,
      selected:s.selected,
      selectedInk:s.selectedInk,
      palette:s.palette,
      getStrokeBounds:st=>view.ink.bounds(st),
    })
  }
  function repaint(all=true) {
    full ||= all
    if(frame!==null||frameTimer!==null||signal.aborted)return
    if(doc.hidden){
      frameTimer=delayCall(doc,()=>{
        frameTimer=null
        draw(win.performance?.now?.()??Date.now())
      },16)
    }else{
      frame=win.requestAnimationFrame(draw)
    }
  }
  function syncConnected() {
    if (!s.preferences.highlightConnected || !s.selected.size || s.edge != null || !core.connectedSubgraph) {
      s.connected = null
      connKey = ''
      return
    }
    const ids = [...members()].sort()
    const key = revision + '|' + ids.join(',')
    if (key === connKey) return
    connKey = key
    const res = core.connectedSubgraph(s.board, ids)
    const edges = new Set([...(res?.outgoingEdges || []), ...(res?.incomingEdges || [])])
    const neighbors = new Set(res?.neighborNodes || [])
    s.connected = edges.size || neighbors.size ? { edges, neighbors } : null
  }
  async function collectNoteTexts(loadMissing = false) {
    const texts = {}
    const pending = []
    const token = docGeneration
    for (const n of s.nodes) {
      if (!markdown(n)) continue
      const existing = s.drafts.get(n.file) ?? s.originals.get(n.file)
      if (typeof existing === 'string') {
        texts[n.file] = existing
      } else if (loadMissing && typeof host.readText === 'function') {
        pending.push(
          Promise.resolve(host.readText(n.file))
            .then(raw => {
              if (typeof raw === 'string' && token === docGeneration && !signal.aborted) {
                s.originals.set(n.file, raw)
                texts[n.file] = raw
              }
            })
            .catch(() => {})
        )
      }
    }
    if (pending.length) await Promise.all(pending)
    return texts
  }
  function toggleCardFold(id) {
    if (!core.foldCards) return
    const res = core.foldCards(s.board, [id], undefined)
    if (!res?.changed) return
    const prev = s.board
    s.board = res.canvas
    commit(prev)
  }
  function recolorNodesPatch(seedIterable, nextColor, { forceDirectOutEdges = false } = {}) {
    const seedSet = new Set(seedIterable)
    if (!seedSet.size) return {}
    const byId = new Map(s.nodes.map(n => [n.id, n]))
    const norm = raw => {
      const resolved = raw ? colorOf(raw, null, s.palette) : null
      return resolved ? resolved.toLowerCase() : ''
    }
    const targetNorm = norm(nextColor)
    const outByNode = new Map()
    for (const e of s.edges) {
      if (!e || e.fromNode === e.toNode) continue
      let list = outByNode.get(e.fromNode)
      if (!list) { list = []; outByNode.set(e.fromNode, list) }
      list.push(e)
    }
    const nodeIds = new Set()
    const edgeIds = new Set()
    for (const id of seedSet) {
      if (byId.has(id)) nodeIds.add(id)
    }
    const inherit = Boolean(mindmapConfig().inheritColor)
    if (inherit && s.edges.length) {
      const queue = []
      for (const id of nodeIds) {
        const n = byId.get(id)
        if (n && n.type !== 'group') queue.push({ id, oldNorm: norm(n.color) })
      }
      while (queue.length) {
        const { id, oldNorm } = queue.shift()
        const isSeed = seedSet.has(id)
        for (const e of outByNode.get(id) || []) {
          const child = byId.get(e.toNode)
          if (!child || child.type === 'group') {
            if (isSeed && (forceDirectOutEdges || norm(e.color) === oldNorm || norm(e.color) === '')) {
              edgeIds.add(e.id)
            }
            continue
          }
          if (nodeIds.has(child.id)) {
            edgeIds.add(e.id)
            continue
          }
          const childNorm = norm(child.color)
          // 仅递归同步原本与父节点同色或未单独设过颜色的子节点，保留用户单独改过异色的子分支。
          if (childNorm === oldNorm || childNorm === '') {
            nodeIds.add(child.id)
            edgeIds.add(e.id)
            queue.push({ id: child.id, oldNorm: childNorm || oldNorm })
          } else if (isSeed && (forceDirectOutEdges || norm(e.color) === oldNorm || norm(e.color) === '')) {
            edgeIds.add(e.id)
          }
        }
      }
    } else if (forceDirectOutEdges && s.edges.length) {
      for (const id of nodeIds) {
        for (const e of outByNode.get(id) || []) edgeIds.add(e.id)
      }
    }
    const patch = {}
    let nodesChanged = false
    const nextNodes = s.nodes.map(n => {
      if (!nodeIds.has(n.id)) return n
      const sameRaw = (n.color || null) === (nextColor || null)
      if (sameRaw && norm(n.color) === targetNorm && (!isShape(n) || norm(n.excalidraw?.strokeColor) === targetNorm)) {
        return n
      }
      nodesChanged = true
      return recolor(n, nextColor, s.palette)
    })
    if (nodesChanged) patch.nodes = nextNodes
    if (edgeIds.size && s.edges.length) {
      let edgesChanged = false
      const nextEdges = s.edges.map(e => {
        if (!edgeIds.has(e.id)) return e
        if ((e.color || null) === (nextColor || null) && norm(e.color) === targetNorm) return e
        edgesChanged = true
        return recolor(e, nextColor, s.palette)
      })
      if (edgesChanged) patch.edges = nextEdges
    }
    return patch
  }
  function brushTarget(node, edgeId) {
    if (edgeId != null) {
      const nextEdges = s.edges.map(e => e.id === edgeId ? recolor(e, s.color, s.palette) : e)
      clear()
      s.edge = edgeId
      change({ edges: nextEdges })
      return
    }
    if (!node) return
    const patch = recolorNodesPatch([node.id], s.color, { forceDirectOutEdges: true })
    clear()
    s.selected.add(node.id)
    if (Object.keys(patch).length) change(patch)
    else repaint()
  }
  function brushSelection(box = null, intersectMode = false) {
    const patch = s.selected.size
      ? recolorNodesPatch(s.selected, s.color, { forceDirectOutEdges: true })
      : {}
    if (s.selectedInk.size) {
      const strokeColor = colorOf(s.color, '#213130', s.palette)
      let inkChanged = false
      const nextInk = s.strokes.map(st => {
        if (!s.selectedInk.has(st.id) || st.color === strokeColor) return st
        inkChanged = true
        return { ...st, color: strokeColor }
      })
      if (inkChanged) patch.runeInk = nextInk
    }
    // 若框选区域未命中节点与笔迹，可批量刷中点或两端落在框内的可见连线
    if (!s.selected.size && !s.selectedInk.size && box && s.edges.length) {
      const byId = new Map(s.nodes.map(n => [n.id, n]))
      const hitEdgeIds = new Set()
      for (const e of s.edges) {
        if (s.hidden.has(e.fromNode) || s.hidden.has(e.toNode)) continue
        const from = byId.get(e.fromNode), to = byId.get(e.toNode)
        if (!from || !to) continue
        const c = curve(s.display(from), s.display(to), e.fromSide, e.toSide)
        if (!c) continue
        const edgeBox = {
          x: Math.min(c.p.x, c.q.x, c.mid.x),
          y: Math.min(c.p.y, c.q.y, c.mid.y),
          width: Math.max(c.p.x, c.q.x, c.mid.x) - Math.min(c.p.x, c.q.x, c.mid.x),
          height: Math.max(c.p.y, c.q.y, c.mid.y) - Math.min(c.p.y, c.q.y, c.mid.y),
        }
        if (marqueeHits(box, intersectMode ? { x: c.mid.x, y: c.mid.y, width: 0, height: 0 } : edgeBox, 'contain', false) ||
            (intersectMode && marqueeHits(box, edgeBox, 'intersect', false) && contains(box, c.mid))) {
          hitEdgeIds.add(e.id)
        }
      }
      if (hitEdgeIds.size) {
        patch.edges = s.edges.map(e => hitEdgeIds.has(e.id) ? recolor(e, s.color, s.palette) : e)
        if (hitEdgeIds.size === 1) s.edge = [...hitEdgeIds][0]
      }
    }
    if (Object.keys(patch).length) change(patch)
    else repaint()
  }
  function probeNestedDrop(worldPt, clientX, clientY, memberIds, strokeIds, copy = false) {
    const hasNodes = Boolean(memberIds?.size)
    const hasStrokes = Boolean(strokeIds?.size)
    if (inline || expanded || s.locked || loading || s.saving || (!hasNodes && !hasStrokes)) return null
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
    if (inline || expanded || s.locked || loading || s.saving) return null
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
    if (item.runeFoldedHeight != null) {
      item.runeFoldedHeight = Math.max(44, Math.round(item.runeFoldedHeight * scale))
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
    if (signal.aborted || loading || s.locked) return null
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
    if (signal.aborted || loading || s.locked || s.saving || recorder) {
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
    if (signal.aborted || loading || s.locked) return null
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
    if (signal.aborted || loading || s.locked || s.saving || recorder) {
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
    if (signal.aborted || loading || s.locked || s.saving || recorder) {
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
  function openQuickLink(source, fixedFromSide = null) {
    if (!source || source.type === 'group' || !core.linkPair) return
    closeQuickLink?.()
    const linked = new Set(s.edges.filter(e => e.fromNode === source.id).map(e => e.toNode))
    const candidates = s.nodes
      .filter(n => n.id !== source.id && n.type !== 'group' && !isShape(n) && !s.hidden.has(n.id) && !linked.has(n.id))
      .map(n => {
        const raw = n.type === 'text' ? (n.text || '') : n.type === 'file' ? (n.file || '') : (n.url || '')
        const first = raw.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '空白卡片'
        return {
          id: n.id,
          icon: n.type === 'link' ? 'link' : n.type === 'file' ? 'file' : 'note',
          label: first.replace(/^#+\s*/, '').slice(0, 60),
        }
      })
    closeQuickLink = openQuickLinkPicker(root, {
      icon,
      sourceId: source.id,
      candidates,
      onFilter: async q => {
        if (!core.searchCanvas) return candidates.map(c => c.id)
        const noteTexts = await collectNoteTexts(false)
        const hits = core.searchCanvas(s.board, q, noteTexts, { includeGroups: false, includeEdges: false }) || []
        return hits.filter(h => h.kind === 'node').map(h => h.id)
      },
      onPick: targetId => {
        closeQuickLink = null
        const res = core.linkPair(s.board, source.id, targetId)
        if (!res?.canvas) return
        const prev = s.board
        let nextCanvas = res.canvas
        if (fixedFromSide && res.edgeId && Array.isArray(nextCanvas.edges)) {
          nextCanvas = {
            ...nextCanvas,
            edges: nextCanvas.edges.map(e => e.id === res.edgeId ? { ...e, fromSide: fixedFromSide } : e),
          }
        }
        s.board = nextCanvas
        clear()
        if (res.edgeId) s.edge = res.edgeId
        commit(prev)
        ui.notice('已建立连线')
      },
    })
  }
  function draw(t) {
    frame=null
    if(signal.aborted)return
    const dt=lastFrame?Math.max(.001,Math.min(.05,(t-lastFrame)/1000)):1/60
    lastFrame=t
    const moving=s.camera.tick(dt)
    syncConnected()
    view.draw(full,moving)
    if(full)chromeUpdate()
    else ui.zoom(s.camera.z)
    ui.place(s,view)
    full=false
    if(moving)repaint(false)
  }
  function clear() { s.selected.clear();s.selectedInk.clear();s.edge=null }
  function hideMenu() { if(ui.opened)ui.toggle('') }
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
  function mindmapConfig() {
    return normalizeMindmap(s.board.runeMindmap, s.preferences)
  }
  function focusNode(id) {
    const node=s.nodes.find(n=>n.id===id)
    if(!node)return
    shouldFit=false
    s.camera.focus(s.display(node),s.w,s.h)
  }
  function focusAndEdit(id) {
    clear()
    s.selected.add(id)
    s.tool='select'
    focusNode(id)
    view.draw(true)
    view.edit(id)
    repaint()
  }
  function toggleMindmapCollapse(id) {
    const res=toggleNodeCollapse(core,s.board,id,mindmapConfig())
    if(!res)return
    const prev=s.board
    const selectedBefore=[...s.selected]
    s.board=res.board
    commit(prev)
    if(selectedBefore.some(sel=>s.hidden.has(sel))){
      clear()
      if(!s.hidden.has(id))s.selected.add(id)
      repaint()
    }
  }
  function countOwnHidden(){
    let n=0
    for(const node of s.nodes)if(node.runeHidden)n++
    for(const st of s.strokes)if(st.hidden)n++
    return n
  }
  function hasAnyHidden(){return countOwnHidden()>0}
  function fold(id) {
    const n=s.nodes.find(item=>item.id===id)
    if(n?.type!=='group')return
    const nextFolded=!n.runeGroupFolded
    const nextNodes=s.nodes.map(item=>{
      if(item.id!==id)return item
      const copy={...item}
      if(nextFolded)copy.runeGroupFolded=true
      else delete copy.runeGroupFolded
      return copy
    })
    if(nextFolded){
      clear()
      if(!s.hidden.has(id))s.selected.add(id)
    }else if(s.selected.size===1&&s.selected.has(id)&&!s.selectedInk.size){
      // 展开群组后释放群组单选态，避免刚展开的组内连线立即进入弱化态，同时与桌面端行为保持一致。
      clear()
    }
    change({nodes:nextNodes})
  }
  function toggleNodeHidden(ids, forceValue=null) {
    const set=new Set(ids)
    if(!set.size)return
    const targets=s.nodes.filter(n=>set.has(n.id))
    if(!targets.length)return
    const hide=forceValue!=null?Boolean(forceValue):targets.some(n=>!n.runeHidden)
    const nextNodes=s.nodes.map(n=>{
      if(!set.has(n.id))return n
      const copy={...n}
      if(hide)copy.runeHidden=true
      else delete copy.runeHidden
      return copy
    })
    change({nodes:nextNodes})
    repaint()
  }
  function toggleInkHidden(strokeIds, forceValue=null) {
    const set=new Set(strokeIds)
    if(!set.size)return
    const targets=s.strokes.filter(st=>set.has(st.id))
    if(!targets.length)return
    const hide=forceValue!=null?Boolean(forceValue):targets.some(st=>!st.hidden)
    const nextInk=s.strokes.map(st=>{
      if(!set.has(st.id))return st
      const copy={...st}
      if(hide)copy.hidden=true
      else delete copy.hidden
      return copy
    })
    change({runeInk:nextInk})
    repaint()
  }
  function showAllHidden() {
    let nodeChanged=false, inkChanged=false
    const nextNodes=s.nodes.map(n=>{
      if(!n.runeHidden)return n
      nodeChanged=true
      const copy={...n}
      delete copy.runeHidden
      return copy
    })
    const nextInk=s.strokes.map(st=>{
      if(!st.hidden)return st
      inkChanged=true
      const copy={...st}
      delete copy.hidden
      return copy
    })
    if(!nodeChanged&&!inkChanged){ui.notice('当前没有已隐藏的图层');return}
    const patch={}
    if(nodeChanged)patch.nodes=nextNodes
    if(inkChanged)patch.runeInk=nextInk
    change(patch)
    ui.notice('已恢复显示全部隐藏图层')
  }
  function stepLayerOrder(item, delta) {
    if(!item||!delta)return
    if(item.kind==='node'){
      const list=s.nodes.slice()
      const idx=list.findIndex(n=>n.id===item.id)
      const target=idx+delta
      if(idx<0||target<0||target>=list.length)return
      ;[list[idx],list[target]]=[list[target],list[idx]]
      change({nodes:list})
    }else if(item.kind==='ink'){
      const ids=new Set(item.ids)
      const list=s.strokes.slice()
      const indices=[]
      for(let i=0;i<list.length;i++)if(ids.has(list[i].id))indices.push(i)
      if(!indices.length)return
      if(delta>0){
        const hi=indices[indices.length-1]
        if(hi+1>=list.length)return
        const nextStroke=list[hi+1]
        const moved=indices.map(i=>list[i])
        const remaining=list.filter((_,i)=>!indices.includes(i))
        const insertAt=remaining.indexOf(nextStroke)+1
        remaining.splice(insertAt,0,...moved)
        change({runeInk:remaining})
      }else{
        const lo=indices[0]
        if(lo-1<0)return
        const prevStroke=list[lo-1]
        const moved=indices.map(i=>list[i])
        const remaining=list.filter((_,i)=>!indices.includes(i))
        const insertAt=remaining.indexOf(prevStroke)
        remaining.splice(insertAt,0,...moved)
        change({runeInk:remaining})
      }
    }
  }
  function refreshFolds() {
    s.foldVersion=(s.foldVersion||0)+1
    s.collapsed.clear()
    s.collapsedCounts.clear()
    s.hidden.clear()
    s.hiddenInk.clear()
    const groups=s.nodes.filter(n=>n.type==='group')
    const area=r=>Math.max(0,r.width)*Math.max(0,r.height)
    // 1) 显式隐藏的节点（node.runeHidden）及其作为群组所包含的全部子卡片与笔迹
    const hiddenGroups=[]
    for(const n of s.nodes){
      if(n.runeHidden){
        s.hidden.set(n.id,null)
        if(n.type==='group')hiddenGroups.push(n)
      }
    }
    if(hiddenGroups.length){
      for(const n of s.nodes){
        if(s.hidden.has(n.id))continue
        if(hiddenGroups.some(g=>g.id!==n.id&&contains(g,n)))s.hidden.set(n.id,null)
      }
    }
    // 2) 持久化群组折叠（group.runeGroupFolded）：按外层群组优先，确保嵌套群组折叠时连线代理到最外层可见群组
    const foldedGroups=groups.filter(g=>Boolean(g.runeGroupFolded)).sort((a,b)=>area(b)-area(a))
    for(const g of foldedGroups){
      const children=new Set()
      for(const item of s.nodes){
        if(item!==g&&contains(g,item))children.add(item.id)
      }
      s.collapsed.set(g.id,children)
      let strokeCount=0
      for(const st of s.strokes){
        if(contains(g,view.ink.bounds(st))){
          strokeCount++
          s.hiddenInk.add(st.id)
        }
      }
      s.collapsedCounts.set(g.id,children.size+strokeCount)
      const proxy=s.hidden.has(g.id)?s.hidden.get(g.id):g.id
      for(const childId of children){
        if(!s.hidden.has(childId))s.hidden.set(childId,proxy)
      }
    }
    // 3) 显式隐藏笔迹与被隐藏群组包含的笔迹
    for(const st of s.strokes){
      if(st.hidden||hiddenGroups.some(g=>contains(g,view.ink.bounds(st)))){
        s.hiddenInk.add(st.id)
      }
    }
    // 4) 再叠加脑图节点级子树折叠（通过 WASM canvas-kit 生成森林，兼容 node.collapsed 字段）
    const mm=computeCollapsedState(core,s.board)
    s.mmCounts=mm.counts
    s.mmParents=mm.parents
    for(const [child,ancestor] of mm.hidden){
      if(!s.hidden.has(child)){
        const proxy=s.hidden.has(ancestor)?s.hidden.get(ancestor):ancestor
        s.hidden.set(child,proxy)
      }
    }
    // 5) 清理已不可见的选区与活动连线
    for(const id of [...s.selected])if(s.hidden.has(id))s.selected.delete(id)
    for(const id of [...s.selectedInk])if(s.hiddenInk.has(id))s.selectedInk.delete(id)
    if(s.edge!=null){
      const edge=s.edges.find(e=>e.id===s.edge)
      if(!edge||!view.getCurve(edge))s.edge=null
    }
  }
  const viewportCenter=()=>({x:s.w/2,y:s.h/2})
  const middle=()=>s.camera.world(viewportCenter())
  function fit() {
    shouldFit=true
    const box=bounds([
      ...s.nodes.filter(n=>!s.hidden.has(n.id)).map(n=>s.display(n)),
      ...s.strokes.filter(st=>!st.hidden&&!s.hiddenInk.has(st.id)).map(view.ink.bounds),
    ])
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
  function commit(before,oldDrafts=s.drafts,group=null,nestedMove=null){
    if(before===s.board && oldDrafts===s.drafts && !nestedMove)return
    if(group==null||group!==editGroup) {
      past.push({board:before,drafts:oldDrafts,revision,nestedMove})
      if(past.length>100)past.shift()
    }
    editGroup=group
    revision=++sequence
    future.length=0
    refreshFolds()
    syncTheme()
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
    const nestedMove=item.nestedMove??null
    put.push({...snapshot(),nestedMove})
    s.board=item.board
    s.drafts=item.drafts
    revision=item.revision
    clear();refreshFolds();syncTheme();notify()
    if(nestedMove){
      const token=docGeneration
      const isInject=nestedMove.direction==='in'
      const shouldRemoveFromChild=isInject ? undo : !undo
      const op=shouldRemoveFromChild
        ? view.removeFromNested?.(nestedMove.sourceCanvasId, nestedMove.sourceIds, nestedMove.sourceStrokeIds)
        : view.restoreToNested?.(nestedMove.sourceCanvasId, nestedMove)
      void Promise.resolve(op).then(res=>{
        if(signal.aborted||token!==docGeneration)return
        if(res?.ok){
          const n=(nestedMove.nodes?.length||0)+(nestedMove.strokes?.length||0)
          if(isInject){
            ui.notice(undo?`已撤销移入并从子画布移除 ${n} 项内容`:`已重做移入 ${n} 项内容到子画布`)
          }else{
            ui.notice(undo?`已撤销移出并恢复 ${n} 项内容到子画布`:`已重做移出 ${n} 项内容到当前画布`)
          }
        }else{
          error(`同步子画布状态失败：${res?.reason||'未知原因'}`)
        }
      }).catch(e=>{
        if(!signal.aborted&&token===docGeneration)error(`同步子画布失败：${e?.message||e}`)
      })
    }
  }
  function leftEdit(){
    composing=false;editGroup=null
    const activeEl=doc.activeElement
    if(!activeEl||activeEl===doc.body||root.contains?.(activeEl)){
      view.stage.focus?.({preventScroll:true})
    }
    repaint()
  }
  function editText(id,text) {
    const node=s.nodes.find(n=>n.id===id)
    if(!node)return
    const prev=snapshot()
    if(markdown(node)||isBase(node)){
      const current=s.drafts.get(node.file)??s.originals.get(node.file)
      if(current===text)return
      s.drafts=new Map(s.drafts)
      if(s.originals.get(node.file)===text)s.drafts.delete(node.file)
      else s.drafts.set(node.file,text)
    }else if(node.text!==text)s.board={...s.board,nodes:s.nodes.map(n=>n.id===id?{...n,text}:n)}
    commit(prev.board,prev.drafts,s.active===id?id:null)
    if(s.preferences.autoResizeNodes&&node.type==='text'&&!isShape(node)&&!node.runeFolded&&core.fitNodes){
      const token=docGeneration
      stopDelay(doc,autoResizeTimer)
      autoResizeTimer=delayCall(doc,()=>{
        if(signal.aborted||token!==docGeneration)return
        const latest=s.nodes.find(n=>n.id===id)
        if(!latest||latest.runeFolded)return
        const res=core.fitNodes(s.board,[id],{},{adjustWidth:false,pushNeighbors:true})
        if(res?.changed&&res.canvas){
          const before=s.board
          s.board=res.canvas
          commit(before,s.drafts,s.active===id?id:null)
        }
      },220)
    }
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
  function selectedStrokes(){return s.strokes.filter(st=>s.selectedInk.has(st.id))}
  function hasInkGroupSelection(){return selectedStrokes().some(st=>Boolean(st.groupId))}
  function canGroupInk(){
    if(s.selected.size||s.selectedInk.size<2)return false
    const list=selectedStrokes()
    if(list.length<2)return false
    const firstGroup=list[0].groupId
    return !(firstGroup&&list.every(st=>st.groupId===firstGroup))
  }
  function canGroupSelection(){
    if(s.edge!=null)return false
    if(canGroupInk())return true
    return s.selected.size>=2 || (s.selected.size>=1&&s.selectedInk.size>=1)
  }
  function canUngroupSelection(){
    if(s.edge!=null)return false
    return selectedNodes().some(n=>n.type==='group'&&!(n.locked||n.excalidraw?.locked)) || hasInkGroupSelection()
  }
  function edgeChange(patch){
    if(s.edge==null)return
    change({edges:s.edges.map(e=>{
      if(e.id!==s.edge)return e
      const next={...e,...patch}
      if(Object.hasOwn(patch,'runeStyle')&&patch.runeStyle===undefined)delete next.runeStyle
      if(Object.hasOwn(patch,'label')&&!patch.label)delete next.label
      return next
    })})
  }
  function applyEdgeStyle(patch){
    const edge=s.edges.find(e=>e.id===s.edge)
    if(!edge)return
    const cur=edgeStyleOf(edge)
    let nextEdge=edge
    if(patch.shape!=null){
      const map={curve:'',straight:'cs-line-straight',elbow:'cs-line-elbow',wavy:'cs-line-wavy'}
      nextEdge=applyEdgeStyleAttr(nextEdge,'lineType',map[patch.shape]??'',{toggle:false})
    }
    if(patch.dash!=null||patch.cycleDash){
      const nextDash=patch.cycleDash
        ? EDGE_DASHES[(EDGE_DASHES.indexOf(cur.dash)+1)%EDGE_DASHES.length]
        : patch.dash
      const map={solid:'',dashed:'cs-line-dashed','dashed-round':'cs-line-dashed-round',dotted:'cs-line-dotted','dotted-line':'cs-line-dotted-line'}
      nextEdge=applyEdgeStyleAttr(nextEdge,'lineStyle',map[nextDash]??'',{toggle:false})
    }
    if(patch.thickness!=null){
      const map={normal:'',thick:'cs-line-thick',thicker:'cs-line-thicker'}
      nextEdge=applyEdgeStyleAttr(nextEdge,'lineThickness',map[patch.thickness]??'',{toggle:false})
    }
    if(nextEdge===edge)return
    change({edges:s.edges.map(e=>e.id===edge.id?nextEdge:e)})
    const after=edgeStyleOf(nextEdge)
    if(patch.shape!=null)ui.notice('连线形状已切换为「'+(EDGE_SHAPE_LABELS[after.shape]||after.shape)+'」')
    else if(patch.dash!=null||patch.cycleDash)ui.notice('连线线型已切换为「'+(EDGE_DASH_LABELS[after.dash]||after.dash)+'」')
  }
  function applyEdgeCsmStyle(spec){
    const edge=s.edges.find(e=>e.id===s.edge)
    if(!edge||!spec?.type)return
    const nextEdge=applyEdgeStyleAttr(edge,spec.type,spec.className??'',{toggle:spec.toggle!==false})
    if(nextEdge===edge)return
    change({edges:s.edges.map(e=>e.id===edge.id?nextEdge:e)})
    const applied=nextEdge[spec.type]
    if(!applied)ui.notice('连线样式已恢复默认')
    else if(spec.label)ui.notice('已应用连线样式「'+spec.label+'」')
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
    if(!node&&s.edge!=null){
      const edge=s.edges.find(e=>e.id===s.edge)
      if(!edge)return
      const targetEdgeId=edge.id
      if(view.editEdgeLabel?.(targetEdgeId,edge.label||'',nextLabel=>{
        if(s.edge!==targetEdgeId){clear();s.edge=targetEdgeId}
        edgeChange({label:nextLabel})
      }))return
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
      }else if(isTextBoxShape(node)){
        const targetId=node.id
        if(view.editShapeText?.(targetId,node.text||'',nextText=>{
          const latest=s.nodes.find(n=>n.id===targetId)
          if(!latest||latest.text===nextText)return
          const updated={...latest,text:nextText}
          if(!nextText){
            if(updated.excalidrawBoundText)delete updated.excalidrawBoundText
          }else if(updated.excalidrawBoundText&&typeof updated.excalidrawBoundText==='object'){
            updated.excalidrawBoundText={...updated.excalidrawBoundText,text:nextText,originalText:nextText}
          }
          change({nodes:s.nodes.map(n=>n.id===targetId?updated:n)})
        }))return
        const value=await prompt('图形文字',node.text||'',undefined,true)
        if(value!=null&&value!==node.text) change({nodes:s.nodes.map(n=>n===node?{...n,text:value}:n)})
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
  function consumePendingLink() {
    const link = pendingLink
    pendingLink = null
    if (s.pendingWire) s.pendingWire = null
    if (!link || link.generation !== docGeneration) return null
    if (!s.nodes.some(n => n.id === link.fromNode)) return null
    return link
  }
  function consumePendingRegion() {
    const spec = pendingRegionBox
    pendingRegionBox = null
    if (s.pendingRegion) s.pendingRegion = null
    if (!spec || spec.generation !== docGeneration || !spec.rect) return null
    return spec.rect
  }
  function fitNodeToRegion(node, rect) {
    const minW = node.type === 'group' ? 120 : 80
    const minH = node.type === 'group' ? 80 : 48
    return {
      ...node,
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(minW, Math.round(rect.width)),
      height: Math.max(minH, Math.round(rect.height)),
    }
  }
  function add(node,behind=false){
    const link = consumePendingLink()
    const region = consumePendingRegion()
    let target = node
    if (region) {
      target = fitNodeToRegion(target, region)
    } else if (link) {
      const center = anchoredCenter(link.world, target.width, target.height, link.toSide)
      target = { ...target, x: Math.round(center.x - target.width / 2), y: Math.round(center.y - target.height / 2) }
    }
    clear();s.selected.add(target.id);s.tool='select'
    const patch = { nodes: behind ? [target, ...s.nodes] : [...s.nodes, target] }
    if (link) {
      patch.edges = [...s.edges, {
        id: uid(),
        fromNode: link.fromNode,
        fromSide: link.fromSide,
        toNode: target.id,
        toSide: link.toSide,
      }]
    }
    change(patch)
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
  function applyDefaultShapeStyle(n, tool) {
    if(!n?.excalidraw)return n
    n.excalidraw.strokeWidth=s.width
    n.excalidraw.opacity=s.opacity*100
    n.excalidraw.strokeStyle=s.shapeStyle.strokeStyle||'solid'
    n.excalidraw.roughness=s.shapeStyle.roughness??1
    if(tool!=='stickynote'&&n.excalidraw.type!=='text'){
      n.excalidraw.backgroundColor=s.shapeStyle.backgroundColor||'transparent'
      n.excalidraw.fillStyle=s.shapeStyle.fillStyle||'solid'
    }
    if(s.shapeStyle.roundness && !['ellipse','text','elbow-arrow','cloud','rounded-rectangle','curve-arrow'].includes(tool)){
      n.excalidraw.roundness={type:linearPrimitives.includes(tool)?2:3}
    }
    return n
  }
  function makeShape(id,x,y,w,h){
    const n=core.makeShape(id,s.tool,x,y,w,h,colorOf(s.color,'#22675e',s.palette))
    return applyDefaultShapeStyle(n, s.tool)
  }
  function makePolyline(id,kind,points,opts={}){
    const n=core.makePolyline(id,kind,points,{...opts,color:colorOf(s.color,'#22675e',s.palette)})
    return applyDefaultShapeStyle(n, kind)
  }
  function getShapePoints(nodeId){
    const node=s.nodes.find(n=>n.id===nodeId)
    return node&&isEditablePolyline(node)?shapeWorldPoints(node,core):null
  }
  function applyShapePoints(nodeId,points,closed){
    const idx=s.nodes.findIndex(n=>n.id===nodeId)
    if(idx<0)return null
    const updated=core.updateShapePoints(s.nodes[idx],points,closed)
    const nodes=s.nodes.slice()
    nodes[idx]=updated
    s.board={...s.board,nodes}
    return updated
  }
  const ARROWHEADS=[null,'arrow','triangle','dot','diamond','bar']
  function nextArrowhead(current){
    const norm=!current||current==='none'?null:current
    const idx=ARROWHEADS.indexOf(norm)
    return ARROWHEADS[(idx+1)%ARROWHEADS.length]
  }
  function applyShapeProp(patch){
    if(!patch||typeof patch!=='object')return
    const directKeys=['backgroundColor','fillStyle','strokeStyle','roughness']
    for(const k of directKeys)if(Object.hasOwn(patch,k))s.shapeStyle[k]=patch[k]
    if(Object.hasOwn(patch,'roundness')){
      s.shapeStyle.roundness=patch.roundness==='round'?{type:3}:patch.roundness==='sharp'?null:patch.roundness
    }
    const selectedShapes=selectedNodes().filter(isShape)
    if(!selectedShapes.length){repaint();return}
    const nextNodes=s.nodes.map(n=>{
      if(!s.selected.has(n.id)||!isShape(n))return n
      const raw={...n.excalidraw}
      for(const k of directKeys)if(Object.hasOwn(patch,k))raw[k]=patch[k]
      if(Object.hasOwn(patch,'roundness')){
        const isLin=raw.type==='line'||raw.type==='arrow'
        raw.roundness=patch.roundness==='round'?{type:isLin?2:3}:patch.roundness==='sharp'?null:patch.roundness
      }
      if(Object.hasOwn(patch,'polygon')&&raw.type==='line')raw.polygon=Boolean(patch.polygon)
      if(patch.togglePolygon&&raw.type==='line')raw.polygon=!raw.polygon
      if(Object.hasOwn(patch,'elbowed')&&raw.type==='arrow')raw.elbowed=Boolean(patch.elbowed)
      if(patch.toggleElbowed&&raw.type==='arrow')raw.elbowed=!raw.elbowed
      if(patch.cycleEndHead&&(raw.type==='line'||raw.type==='arrow')){
        const cur=raw.endArrowhead===undefined&&raw.type==='arrow'?'arrow':raw.endArrowhead
        raw.endArrowhead=nextArrowhead(cur)
      }
      if(patch.cycleStartHead&&(raw.type==='line'||raw.type==='arrow')){
        raw.startArrowhead=nextArrowhead(raw.startArrowhead)
      }
      return {...n,excalidraw:raw}
    })
    change({nodes:nextNodes})
  }
  function groupSelection(forceCanvasGroup=false){
    const strokes=selectedStrokes()
    if(!forceCanvasGroup&&!s.selected.size&&strokes.length>=2){
      const groupId='ink-grp-'+uid()
      const ids=new Set(strokes.map(st=>st.id))
      const nextInk=s.strokes.map(st=>ids.has(st.id)?{...st,groupId}:st)
      change({runeInk:nextInk})
      ui.notice('已将 '+strokes.length+' 条笔迹组合为一幅图（Ctrl+Shift+G 可拆散）')
      return
    }
    const boxes=[...selectedNodes().map(n=>s.display(n)),...strokes.map(st=>view.ink.bounds(st))]
    const box=bounds(boxes)
    if(!box)return
    add({...newItem('group',Math.round(box.width)+48,Math.round(box.height)+78),x:Math.round(box.x)-24,y:Math.round(box.y)-54,label:'新分组'},true)
  }
  function groupContents(ungroup) {
    const groups=selectedNodes().filter(n=>n.type==='group' && !(ungroup&&(n.locked||n.excalidraw?.locked)))
    if(!groups.length){
      if(ungroup&&hasInkGroupSelection()){
        const targetGroups=new Set(selectedStrokes().map(st=>st.groupId).filter(Boolean))
        const keepSelected=new Set(s.selectedInk)
        const nextInk=s.strokes.map(st=>{
          if(!st.groupId||!targetGroups.has(st.groupId))return st
          keepSelected.add(st.id)
          const copy={...st}
          delete copy.groupId
          return copy
        })
        s.selectedInk=keepSelected
        change({runeInk:nextInk})
        ui.notice('已拆散笔迹组合，修改后可重新按 Ctrl+G 组合')
      }
      return
    }
    const ids=new Set(groups.map(n=>n.id))
    const {selected,strokes}=contents(s,groups,view.ink)
    if(!ungroup&&!selected.size&&!strokes.size){ui.notice('组内没有可选内容');return}
    const hadFolded=groups.some(g=>g.runeGroupFolded)
    if(!ungroup){
      if(hadFolded){
        change({nodes:s.nodes.map(n=>{if(!ids.has(n.id)||!n.runeGroupFolded)return n;const c={...n};delete c.runeGroupFolded;return c})})
      }
      clear()
      for(const id of selected)if(!s.hidden.has(id))s.selected.add(id)
      for(const id of strokes)if(!s.hiddenInk.has(id))s.selectedInk.add(id)
      repaint()
      return
    }
    for(const id of ids)s.selected.delete(id)
    const patch={nodes:s.nodes.filter(n=>!ids.has(n.id))}
    if(s.board.edges)patch.edges=s.edges.filter(e=>!ids.has(e.fromNode)&&!ids.has(e.toNode))
    change(patch)
    for(const id of selected)if(!s.hidden.has(id))s.selected.add(id)
    for(const id of strokes)if(!s.hiddenInk.has(id))s.selectedInk.add(id)
    repaint()
  }
  async function arrange(options) {
    const id=++layoutRequest,token=docGeneration
    const group=s.selected.size===1&&!s.selectedInk.size && selectedNodes()[0]
    const patch=await arrangeSelection(s,view.ink,core,options,
      ()=>id===layoutRequest&&token===docGeneration&&!signal.aborted&&!s.locked)
    if(!patch)return
    if(group?.runeGroupFolded){
      const baseNodes=patch.nodes??s.nodes
      patch.nodes=baseNodes.map(n=>{if(n.id!==group.id)return n;const c={...n};delete c.runeGroupFolded;return c})
    }
    change(patch)
  }
  function applyStyle(key,value){
    if(key==='opacity')value/=100
    if(key!=='color'||value!=null)s[key]=value
    const update={}
    if(key==='color'&&s.selected.size){
      Object.assign(update,recolorNodesPatch(s.selected,value))
    }else if(s.selected.size){
      update.nodes=s.nodes.map(n=>{
        if(!s.selected.has(n.id)||!isShape(n))return n
        const style=key==='width'?{strokeWidth:value}:{opacity:value*100}
        return {...n,excalidraw:{...n.excalidraw,...style}}
      })
    }
    if(s.selectedInk.size)update.runeInk=s.strokes.map(st=>s.selectedInk.has(st.id)?{...st,[key]:key==='color'?colorOf(value,'#213130',s.palette):value}:st)
    if(s.edge!=null&&key==='color') update.edges=s.edges.map(e=>e.id===s.edge?recolor(e,value,s.palette):e)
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
    const inkGroupMap=new Map()
    const strokes=contents.strokes.map(st=>{
      const moved={...transform(st,{x,y}),id:uid()}
      if(st.groupId){
        let nextGroup=inkGroupMap.get(st.groupId)
        if(!nextGroup){nextGroup='ink-grp-'+uid();inkGroupMap.set(st.groupId,nextGroup)}
        moved.groupId=nextGroup
      }
      return moved
    })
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
    const link = consumePendingLink()
    const region = consumePendingRegion()
    if (region && added.length === 1) {
      added[0] = fitNodeToRegion(added[0], region)
    } else if (region && added.length > 1) {
      const dx = Math.round(region.x) - added[0].x
      const dy = Math.round(region.y) - added[0].y
      for (const n of added) { n.x += dx; n.y += dy }
    } else if (link) {
      const first = added[0]
      const center = anchoredCenter(link.world, first.width, first.height, link.toSide)
      const dx = Math.round(center.x - first.width / 2) - first.x
      const dy = Math.round(center.y - first.height / 2) - first.y
      for (const n of added) { n.x += dx; n.y += dy }
    }
    clear();s.tool='select'
    for(const n of added)s.selected.add(n.id)
    const patch = { nodes: [...s.nodes, ...added] }
    if (link) {
      patch.edges = [...s.edges, ...added.map(n => ({
        id: uid(),
        fromNode: link.fromNode,
        fromSide: link.fromSide,
        toNode: n.id,
        toSide: link.toSide,
      }))]
    }
    change(patch)
    if(added.length>1)fit()
  }
  function insertText(text,clientX,clientY,world){
    if(expanded)return expanded.studio.insertText(text,clientX,clientY,world)
    if(signal.aborted||typeof text!=='string'||!text.trim())return
    const p=world??(clientX==null?middle():s.camera.world(gestures.screen({clientX,clientY})))
    const lines=text.split(/\r?\n/).length
    const h=Math.max(120,Math.min(360,80+lines*24))
    const item={...newItem('text',300,h,p),text}
    add(item)
  }
  function insertLink(url,clientX,clientY,world){
    if(expanded)return expanded.studio.insertLink(url,clientX,clientY,world)
    if(signal.aborted||typeof url!=='string')return
    const clean=url.trim()
    if(!/^https?:\/\/\S+$/i.test(clean))return insertText(url,clientX,clientY,world)
    const p=world??(clientX==null?middle():s.camera.world(gestures.screen({clientX,clientY})))
    add({...newItem('link',360,120,p),url:clean})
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
            const token = docGeneration
            try {
              const raw = await host.readText(node.file)
              if (typeof raw === 'string' && token === docGeneration && !signal.aborted) {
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
        const beforeToken = docGeneration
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
          if (closed || docGeneration !== beforeToken || signal.aborted) return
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
            if (closed || docGeneration !== beforeToken || signal.aborted) return
            applyText(finalText, size, true)
            closed = true
            clear()
            s.selected.add(cardId)
            commit(beforeBoard)
          },
          cancel() {
            if (closed) return
            closed = true
            if (docGeneration !== beforeToken || signal.aborted) return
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
            shouldFit = false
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
  function load(board,title=host.title||'未命名',format='canvas',draft={},unsaved=false){
    host.ai?.cancel?.()
    clearPendingWire()
    clearPendingRegion()
    s.altHover=null
    s.hovered=null
    contextMenu?.hide?.()
    if(signal.aborted)return
    if(recorder)throw new Error('请先停止录音')
    const next=core.removeSvgProxy?core.removeSvgProxy(board):clone(board)
    drop.hidden=true
    gestures.cancelPolyline?.()
    gestures.cancel()
    view.reset();clear()
    if(s.title!==title||s.format!==format){overrides={};s.preferences={...defaults}}
    restored=unsaved;composing=false;assetDirty=false;saveError=null
    stopDelay(doc,autoResizeTimer);closeQuickLink?.();closeQuickLink=null
    searchUi.close();s.searchHits.clear();s.searchCurrent=null;s.colorBrush=false;s.connected=null;connKey=''
    docGeneration++;s.board=next;s.active=null;s.title=title;s.format=format
    s.drafts=new Map(Object.entries(draft||{}));s.originals.clear()
    s.collapsed.clear();s.hidden.clear()
    refreshFolds()
    syncTheme()
    past.length=future.length=0
    clipboard=null;editGroup=null;dirty=unsaved;revision=++sequence;s.tool='select'
    savedRevision=unsaved?null:revision
    ui.toggle('')
    fit()
    view.draw()
    chromeUpdate()
  }
  function canAutoSave(){return !restored&&!expanded&&!composing&&!s.locked&&!loading&&!s.saving&&!s.gesture&&!s.polyline&&!recorder&&!signal.aborted}
  async function save(format=s.format,as=format!==s.format,automatic=false,options={}){
    if(signal.aborted)return false
    if(automatic){
      if(!dirty||!canAutoSave())return false
    } else {
      gestures.finishPolyline?.()
      if(s.saving){ui.notice('正在保存中，请稍候…');return false}
      if(loading){reportSaveError('画布仍在加载中，请等待加载完成后再保存');return false}
      if(s.locked){reportSaveError('请先关闭当前弹窗或输入框后再保存');return false}
      if(recorder){reportSaveError('当前正在录音，请先停止录音后再保存');return false}
      if(s.gesture)gestures.cancel()
    }
    if(!automatic)view.blur()
    editGroup=null
    const mark=revision,markAsset=assetVersion,token=docGeneration
    const files=drafts(), board=serialize()
    s.saving=true;chromeUpdate()
    let conflictError=null
    const runTask=(async()=>{
      try{
        const result=await host.save(board,format,as,files,automatic,options)
        if(result===false||token!==docGeneration||signal.aborted)return false
        if(!host.saveWithNotes)for(const [file,text] of Object.entries(files)) await host.writeText(file,text)
        if(token!==docGeneration||signal.aborted)return false
        s.title=result?.title||s.title
        s.format=result?.format||format
        // 只标记实际写入的版本。撤销回该版本即为干净，撤销后再编辑会产生新编号。
        savedRevision=mark
        if(assetVersion===markAsset)assetDirty=false
        saveError=null
        if(result?.nested)ui.notice('子画布已更新，请下载主画布或附件包以保留更改')
        if(result?.warnings?.length)error('已保存画布（注意：'+result.warnings.join('；')+'）',false)
        dirty=assetDirty||revision!==savedRevision
        if(!automatic)restored=false
        // 草稿映射中缺少某个键意味着使用当时的磁盘原文。保存结束后，当前编辑与
        // 两个历史栈都要切换到新的基准，否则等待保存时的撤销会被下次保存吞掉。
        const written=Object.entries(files)
        if(written.length&&!options?.skipConflictingNotes){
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
        if(!automatic)host.onManualSave?.()
        if(host.history?.record){
          const savedToken=docGeneration
          void Promise.resolve(host.history.record(board,automatic?'auto':'manual')).then(result=>{
            if(savedToken===docGeneration&&!signal.aborted&&ui.opened==='history'&&result?.entries){
              ui.history?.setEntries(result.entries)
            }
          }).catch(()=>{})
        }
        return true
      }catch(e){
        if(!automatic&&!options._resolved&&host.resolveSaveConflict&&
          ['FILE_CONFLICT','FILE_DELETED','NOTE_CONFLICT','LINK_CHANGED'].includes(e?.code)){
          conflictError=e
          return false
        }
        reportSaveError(e,automatic)
        return false
      }finally{
        s.saving=false
        if(!signal.aborted)chromeUpdate()
      }
    })()
    activeSavePromise=runTask
    const ok=await runTask
    if(activeSavePromise===runTask)activeSavePromise=null
    if(conflictError&&!signal.aborted&&token===docGeneration){
      const choice=await host.resolveSaveConflict(conflictError,{nested:Boolean(leave||host.nested),format})
      if(choice?.action==='retry'){
        return save(format,as,false,{...options,...choice.options,_resolved:true})
      }
      if(choice?.action==='save-as'){
        return save(format,true,false)
      }
      if(choice?.action==='reload'&&host.reloadFromDisk){
        try{
          await host.reloadFromDisk()
          saveError=null
          chromeUpdate()
          ui.notice('已重新读取磁盘上的最新画布')
        }catch(err){reportSaveError(err,false)}
        return false
      }
      reportSaveError(conflictError,false)
    }
    return ok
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
    clearPendingWire()
    clearPendingRegion()
    if(s.altHover)s.altHover=null
    if(s.hovered)s.hovered=null
    gestures.finishPolyline?.()
    gestures.cancel()
    view.ink.cursor(null)
    if(name!=='select'&&s.colorBrush)s.colorBrush=false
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
    if(signal.aborted)return
    if(loading||s.locked){
      if(['save','save-as','save-canvas','save-excalidraw','save-excalidraw.md'].includes(name)){
        reportSaveError(loading?'画布仍在加载中，请等待加载完成后再保存':'请先关闭当前弹窗后再保存')
      }
      return
    }
    try{
      if(name==='save-status'){
        if(saveError)await showSaveErrorDialog()
        else if(dirty)await save()
        return
      }
      if(name==='layers'){
        layersUi.setOpen(!layersUi.isOpen())
        chromeUpdate()
        return
      }
      if(name==='show-all-hidden'){
        showAllHidden()
        return
      }
      if(name==='fold-group'){
        const target=value?s.nodes.find(n=>n.id===value):selectedNodes().find(n=>n.type==='group')
        if(target)fold(target.id)
        return
      }
      if(name==='hide-selection'){
        if(s.selected.size&&s.selectedInk.size){
          const nodeSet=new Set(s.selected), inkSet=new Set(s.selectedInk)
          change({
            nodes:s.nodes.map(n=>nodeSet.has(n.id)?{...n,runeHidden:true}:n),
            runeInk:s.strokes.map(st=>inkSet.has(st.id)?{...st,hidden:true}:st),
          })
          ui.notice('已隐藏所选内容（可在左侧图层面板恢复）')
        }else if(s.selected.size){
          toggleNodeHidden([...s.selected],true)
          ui.notice('已隐藏所选卡片（可在左侧图层面板恢复）')
        }else if(s.selectedInk.size){
          toggleInkHidden([...s.selectedInk],true)
          ui.notice('已隐藏所选笔迹（可在左侧图层面板恢复）')
        }
        return
      }
      if(name==='search'){
        ui.toggle('')
        view.blur()
        searchUi.show()
        chromeUpdate()
        return
      }
      if(name==='color-brush'){
        s.colorBrush=!s.colorBrush
        if(s.colorBrush){
          gestures.finishPolyline?.()
          gestures.cancel()
          s.tool='select'
          ui.notice('连续刷色模式已开启：单击或框选即可着色，按 Esc 退出')
        }else{
          ui.notice('已退出连续刷色模式')
        }
        repaint()
        return
      }
      if(['menu','help','palette','shapes','connectors','brushes','settings','history'].includes(name)||name==='arrange'&&!value?.mode) {ui.toggle(name);return}
      if(name==='board-theme'){
        if(!value||value==='follow'){
          if(s.board?.runeTheme!=null){
            const prev=s.board
            const next={...prev}
            delete next.runeTheme
            s.board=next
            commit(prev)
            view.refreshTheme()
            ui.notice('当前画布已恢复跟随全局配色主题')
          }
        }else{
          const nextId=normalizeTheme(value)
          if(s.board?.runeTheme!==nextId){
            change({runeTheme:nextId})
            view.refreshTheme()
            ui.notice('已将当前画布切换为「'+getTheme(nextId).name+'」主题')
          }
        }
        return
      }
      if(name==='shape-style'){applyShapeProp(value);return}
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
          if(s.saving){ui.notice('正在保存中，请稍候…');break}
          if(recorder){reportSaveError('当前正在录音，请先停止录音后再导出 ZIP');break}
          if(host.package){
            ui.notice('正在打包 ZIP…')
            await host.package(serialize(),s.format,drafts())
          }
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
        case 'edge-shape':applyEdgeStyle({shape:value});break
        case 'edge-dash':applyEdgeStyle(value?{dash:value}:{cycleDash:true});break
        case 'edge-csm-style':applyEdgeCsmStyle(value);break
        case 'width':case 'opacity':case 'color':applyStyle(name,value);break
        case 'group-selection':groupSelection(false);break
        case 'group-frame':groupSelection(true);break
        case 'ungroup':groupContents(true);break
        case 'select-contents':groupContents(false);break
        case 'arrange':await arrange(value);break
        case 'copy':clipboard=capture();break
        case 'cut':clipboard=capture();if(clipboard)eraseSelection();break
        case 'paste':paste(clipboard,at);break
        case 'duplicate':paste(capture());break
        case 'delete':{
          const mmCfg=mindmapConfig()
          if(s.selected.size===1&&!s.selectedInk.size&&s.edge==null){
            const onlyId=[...s.selected][0]
            if(hasMindmapParent(core,s.board,onlyId)&&(mmCfg.enabled||mmCfg.autoLayout)){
              const res=deleteMindmapNode(core,s.board,onlyId,mmCfg)
              if(res){
                const prev=s.board
                s.board=res.board
                clear()
                if(res.nextFocus&&s.nodes.some(n=>n.id===res.nextFocus)){
                  s.selected.add(res.nextFocus)
                  focusNode(res.nextFocus)
                }
                commit(prev)
                break
              }
            }
          }
          eraseSelection()
          break
        }
        case 'mindmap-toggle':{
          const cfg=mindmapConfig()
          const nextEnabled=typeof value==='boolean'?value:!cfg.enabled
          if(nextEnabled===cfg.enabled)break
          change({runeMindmap:{...cfg,enabled:nextEnabled}})
          ui.notice(nextEnabled?'已切换到脑图模式（Tab 子节点 · Enter 兄弟节点 · Space 编辑）':'已切换到自由画布模式（脑图快捷键仍保持直通）')
          break
        }
        case 'mindmap-direction':{
          const dir=String(value||'').toUpperCase()
          if(!MINDMAP_DIRECTIONS.includes(dir))break
          const cfg={...mindmapConfig(),direction:dir,enabled:true}
          const prev=s.board
          const next={...layoutAllMindmaps(core,s.board,cfg,{preserveSides:false}),runeMindmap:cfg}
          s.board=next
          commit(prev)
          break
        }
        case 'mindmap-child':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group')break
          const overrideSide=typeof value==='string'?value:null
          const res=createChildNode(core,s.board,target.id,mindmapConfig(),overrideSide)
          if(!res)break
          const prev=s.board
          s.board=res.board
          commit(prev)
          focusAndEdit(res.createdId)
          break
        }
        case 'mindmap-sibling':case 'mindmap-sibling-before':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group')break
          const res=createSiblingNode(core,s.board,target.id,mindmapConfig(),name==='mindmap-sibling-before')
          if(!res)break
          const prev=s.board
          s.board=res.board
          commit(prev)
          focusAndEdit(res.createdId)
          break
        }
        case 'mindmap-float':{
          const target=selectedNodes()[0]
          if(!target){
            addNote(at)
            break
          }
          const res=createFloatingNode(core,s.board,target.id,value||'right',mindmapConfig())
          if(!res)break
          const prev=s.board
          s.board=res.board
          commit(prev)
          focusAndEdit(res.createdId)
          break
        }
        case 'mindmap-collapse':{
          const target=selectedNodes()[0]
          if(target)toggleMindmapCollapse(target.id)
          break
        }
        case 'mindmap-layout':{
          const cfg=mindmapConfig()
          const target=selectedNodes()[0]
          const prev=s.board
          let next
          if(target&&target.type!=='group'){
            const rootId=findRootId(core,s.board,target.id)
            next=rootId?layoutMindmapTree(core,s.board,rootId,cfg,{preserveSides:false}):s.board
          }else{
            next=layoutAllMindmaps(core,s.board,cfg,{preserveSides:false})
          }
          if(next!==prev){s.board=next;commit(prev);ui.notice('已按当前方向重新整理脑图布局')}
          else ui.notice('脑图布局已是最新状态')
          break
        }
        case 'mindmap-select-subtree':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group')break
          const ids=collectSubtreeIds(core,s.board,target.id)
          clear()
          for(const id of ids)if(!s.hidden.has(id))s.selected.add(id)
          repaint()
          break
        }
        case 'mindmap-move-sibling':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group')break
          const delta=Number(value)||0
          const next=reorderSibling(core,s.board,target.id,delta,mindmapConfig())
          if(next){const prev=s.board;s.board=next;commit(prev);focusNode(target.id)}
          break
        }
        case 'mindmap-navigate':{
          const target=selectedNodes()[0]
          if(!target)break
          const nextId=navigateMindmap(core,s.board,target.id,value,s.hidden)
          if(!nextId)break
          clear()
          s.selected.add(nextId)
          focusNode(nextId)
          repaint()
          break
        }
        case 'mindmap-split-headings':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group'||isShape(target)||specOf(target)){
            ui.notice('请先选中一张文本卡片或 Markdown 笔记卡片');break
          }
          let sourceText=''
          if(target.type==='text'){
            sourceText=target.text||''
          }else if(markdown(target)){
            sourceText=s.drafts.get(target.file)??s.originals.get(target.file)??await host.readText?.(target.file)??''
          }
          const res=splitMarkdownToMindmap(core,s.board,target.id,sourceText,mindmapConfig())
          if(!res){ui.notice('当前卡片中未找到 Markdown 标题（# ~ ######）');break}
          const prev=s.board
          s.board=res.board
          commit(prev)
          ui.notice(`已按 Markdown 标题拆分生成 ${res.addedIds.length} 个脑图节点`)
          break
        }
        case 'mindmap-export-md':{
          const target=selectedNodes()[0]
          const hasSubtree=target&&target.type!=='group'&&(s.mmParents.has(target.id)||hasMindmapParent(core,s.board,target.id))
          const rootId=hasSubtree?(value==='subtree'?target.id:findRootId(core,s.board,target.id)):null
          const noteTexts={}
          for(const n of s.nodes){
            if(markdown(n)){
              const txt=s.drafts.get(n.file)??s.originals.get(n.file)
              if(typeof txt==='string')noteTexts[n.file]=txt
            }
          }
          const md=exportMindmapToMarkdown(core,s.board,rootId,noteTexts)
          if(!md){ui.notice('画布中暂无可导出的脑图节点');break}
          let copied=false
          try{
            if(typeof host.copyText==='function'){await host.copyText(md);copied=true}
            else if(win.navigator?.clipboard?.writeText){await win.navigator.clipboard.writeText(md);copied=true}
          }catch{/* 剪贴板受限时回退为画布大纲卡片 */}
          if(copied){
            ui.notice('已将脑图 Markdown 大纲复制到剪贴板')
          }else{
            const item={...newItem('text',380,280,middle()),text:md}
            add(item)
            ui.notice('已生成脑图 Markdown 大纲卡片')
          }
          break
        }
        case 'card-fold':{
          const ids=selectedNodes().map(n=>n.id)
          if(!ids.length||!core.foldCards)break
          const res=core.foldCards(s.board,ids,undefined)
          if(res?.changed){const prev=s.board;s.board=res.canvas;commit(prev)}
          break
        }
        case 'card-fold-all':case 'card-expand-all':{
          if(!core.foldCards)break
          const target=name==='card-fold-all'
          const res=core.foldCards(s.board,[],target)
          if(res?.changed){
            const prev=s.board;s.board=res.canvas;commit(prev)
            ui.notice(target?`已折叠 ${res.changed} 张卡片`:`已展开 ${res.changed} 张卡片`)
          }else{
            ui.notice(target?'当前没有可折叠的卡片':'所有卡片均已展开')
          }
          break
        }
        case 'fit-content':{
          if(!core.fitNodes)break
          const ids=selectedNodes().map(n=>n.id)
          if(!ids.length)break
          const noteTexts=await collectNoteTexts(true)
          const res=core.fitNodes(s.board,ids,noteTexts,{adjustWidth:true,pushNeighbors:true})
          if(res?.changed){
            const prev=s.board;s.board=res.canvas;commit(prev)
            ui.notice(`已贴合 ${res.changed} 张卡片内容尺寸并自动避让相邻节点`)
          }else{
            ui.notice('所选卡片尺寸已贴合内容')
          }
          break
        }
        case 'auto-link':{
          if(!core.autoLinkNodes)break
          const ids=selectedNodes().map(n=>n.id)
          const noteTexts=await collectNoteTexts(true)
          const resolvedLinks=(await host.getResolvedLinks?.())||{}
          const res=core.autoLinkNodes(s.board,ids,noteTexts,resolvedLinks)
          if(res?.added>0){
            const prev=s.board;s.board=res.canvas;commit(prev)
            ui.notice(`已根据双链自动补齐 ${res.added} 条连线`)
          }else{
            ui.notice('画布内暂未发现新的双链关联')
          }
          break
        }
        case 'quick-link':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group'){ui.notice('请先选中一张卡片再快速连线');break}
          openQuickLink(target)
          break
        }
        case 'dynamic-fill-sample':{
          const target=selectedNodes()[0]
          if(!target||isShape(target)||specOf(target)||(target.type!=='text'&&!markdown(target)))break
          const baseIds=view.upstreamBasesOf?.(target.id)||[]
          if(!baseIds.length){ui.notice('请先将 Bases 数据库节点连线到此卡片');break}
          const sample=host.sampleDynamicTemplate?.(baseIds)
          if(typeof sample!=='string'||!sample.trim())break
          let cur=''
          if(markdown(target))cur=s.drafts.get(target.file)??s.originals.get(target.file)??(await host.readText?.(target.file))??''
          else cur=target.text||''
          const next=cur.trim()?cur.replace(/\s+$/,'')+'\n\n'+sample:sample
          editText(target.id,next)
          ui.notice('已填入 Base 动态模板（双击卡片可编辑 <% %> 语法）')
          break
        }
        case 'dynamic-freeze':{
          const target=selectedNodes()[0]
          if(!target||isShape(target)||specOf(target)||(target.type!=='text'&&!markdown(target)))break
          const baseIds=view.upstreamBasesOf?.(target.id)||[]
          let cur=''
          if(markdown(target))cur=s.drafts.get(target.file)??s.originals.get(target.file)??(await host.readText?.(target.file))??''
          else cur=target.text||''
          if(!host.hasDynamicSyntax?.(cur)){ui.notice('当前卡片已是静态文本');break}
          let rendered=view.getDynamicText?.(target.id)
          if(typeof rendered!=='string'&&typeof host.renderDynamicCard==='function'){
            rendered=await host.renderDynamicCard(target,cur,baseIds)
          }
          if(typeof rendered==='string'){
            editText(target.id,rendered)
            ui.notice('已将动态渲染结果固化为静态文本（可按 Ctrl+Z 撤销）')
          }
          break
        }
        case 'dynamic-refresh':{
          const target=selectedNodes()[0]
          if(target){
            view.refreshDynamicCard?.(target.id)
            ui.notice('已刷新 Base 动态卡片数据')
          }
          break
        }
        case 'ai-cancel':
          host.ai?.cancel?.()
          break
        case 'ai-menu':{
          if(!host.ai)break
          const actions=host.ai.actionsFor(aiSelectionMeta())
          if(!actions.length)break
          const anchorEl=value?.getBoundingClientRect?value:ui.aiButton?.()
          const r=anchorEl?.getBoundingClientRect?.()
          const menuEvent={
            type:'click',
            button:0,
            clientX:r?Math.round(r.left):Math.round(s.w/2),
            clientY:r?Math.round(r.bottom+6):Math.round(s.h/2),
            preventDefault(){},
          }
          const generation=docGeneration
          const items=actions.map(a=>({
            title:a.title,
            icon:a.icon||'sparkles',
            run:()=>{ if(generation===docGeneration&&!signal.aborted)void action('ai-run',a.key,at) },
          }))
          contextMenu?.hide?.()
          contextMenu=host.contextMenu?host.contextMenu(menuEvent,items):showContextMenu(root,menuEvent,items,signal)
          break
        }
        case 'ai-run':{
          if(!host.ai?.run||typeof value!=='string')break
          await host.ai.run(value,createAiBridge(),{at})
          break
        }
        case 'select-all':{
          clear()
          for(const n of s.nodes)if(!s.hidden.has(n.id))s.selected.add(n.id)
          for(const st of s.strokes)if(!st.hidden&&!s.hiddenInk.has(st.id))s.selectedInk.add(st.id)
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
    const mod=e.ctrlKey||e.metaKey
    const key=e.key.toLowerCase()
    const inPanel=e.target.closest?.('.rc-arrange,.rc-quick-settings,.rc-history,.rc-context-menu,.rc-base-content,.rc-search-panel,.rc-quick-link')
    if(inPanel&&!(mod&&key==='s'))return
    const input=e.target.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only],.rc-native-editing')
    if(e.isComposing)return
    if(s.locked){
      if(mod&&key==='s'){
        e.preventDefault();e.stopPropagation()
        reportSaveError('请先关闭当前弹窗后再保存')
      }
      return
    }
    if(input&&!(mod&&(key==='s'||key==='m'&&e.shiftKey)))return
    const arrowSide=({arrowleft:'left',arrowright:'right',arrowup:'top',arrowdown:'bottom'})[key]
    if(e.altKey&&!mod){
      if(arrowSide&&s.selected.size===1&&!s.selectedInk.size){
        e.preventDefault();e.stopPropagation()
        if(e.shiftKey){
          const delta=(arrowSide==='top'||arrowSide==='left')?-1:1
          if(!e.repeat)void action('mindmap-move-sibling',delta)
        }else{
          void action('mindmap-navigate',arrowSide)
        }
        return
      }
      if(!e.shiftKey&&key==='m'){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('mindmap-toggle')
        return
      }
      if(!e.shiftKey&&key==='l'){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('layers')
        return
      }
      const distOrder=({h:'distribute-x',v:'distribute-y'})[key]
      if(distOrder&&s.selected.size+s.selectedInk.size){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('arrange',{...ui.arrangeOptions(),mode:distOrder})
        return
      }
      return
    }
    if(mod&&!e.altKey&&arrowSide){
      if(e.shiftKey){
        const chosen=selectedNodes()
        if(s.selected.size===1&&!s.selectedInk.size&&chosen[0]?.type!=='group'){
          e.preventDefault();e.stopPropagation()
          if(!e.repeat)void action('mindmap-child',arrowSide)
          return
        }
        if(s.selected.size+s.selectedInk.size){
          e.preventDefault();e.stopPropagation()
          if(!e.repeat)void action('arrange',{...ui.arrangeOptions(),mode:arrowSide})
          return
        }
      }else if(s.selected.size===1&&!s.selectedInk.size){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('mindmap-float',arrowSide)
        return
      }
    }
    if(mod&&!e.altKey&&!e.shiftKey&&key==='/'){
      if(s.selected.size===1&&!s.selectedInk.size){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('mindmap-collapse')
        return
      }
    }
    let command=mod?modKeys[key]:letters[key]
    if(mod&&!e.altKey&&!e.shiftKey&&key==='f')command='search'
    if(mod&&!e.altKey&&e.shiftKey&&key==='k')command='quick-link'
    if(mod&&key==='z'&&e.shiftKey)command='redo'
    if(mod&&key==='g'&&e.shiftKey)command='ungroup'
    if(mod&&key==='l'&&e.shiftKey)command='arrange'
    if(mod&&key==='s'&&e.shiftKey)command='save-as'
    if(mod&&key==='m'&&e.shiftKey)command='save-excalidraw.md'
    if(!mod && key==='tab'){
      const node=selectedNodes()[0]
      if(s.selected.size===1&&!s.selectedInk.size&&node&&node.type!=='group'){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('mindmap-child')
        return
      }
    }
    if(!mod && key==='f2'){
      if(s.selected.size===1||s.edge!=null){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action('edit')
        return
      }
    }
    if(!mod && ['delete','backspace'].includes(key)){
      if(s.polyline){e.preventDefault();e.stopPropagation();gestures.undoPolylinePoint?.();return}
      command='delete'
    }
    if(!mod && key==='enter') {
      if(s.polyline){e.preventDefault();e.stopPropagation();gestures.finishPolyline?.();return}
      const node=selectedNodes()[0]
      if(node?.type==='group'){fold(node.id);e.preventDefault();return}
      if(s.selected.size===1&&!s.selectedInk.size&&node&&hasMindmapParent(core,s.board,node.id)){
        e.preventDefault();e.stopPropagation()
        if(!e.repeat)void action(e.shiftKey?'mindmap-sibling-before':'mindmap-sibling')
        return
      }
      command='edit'
    }
    if(!mod && key==='escape') {
      e.preventDefault()
      if(host.ai?.isBusy?.()){host.ai.cancel();return}
      if(s.pendingWire){clearPendingWire();contextMenu?.hide?.()}
      else if(s.pendingRegion){clearPendingRegion();contextMenu?.hide?.()}
      else if(searchUi.isOpen){searchUi.close();chromeUpdate()}
      else if(s.colorBrush){s.colorBrush=false;ui.notice('已退出连续刷色模式');repaint()}
      else if(s.polyline){
        if(s.polyline.points.length>=2)gestures.finishPolyline?.()
        else gestures.cancelPolyline?.()
      }
      else if(s.gesture)gestures.cancel()
      else if(ui.opened)ui.toggle('')
      else if(leave&&s.tool==='select'&&!s.selected.size&&!s.selectedInk.size&&!s.edge)leave()
      else if(s.tool!=='select')switchTool('select')
      else {clear();repaint()}
      return
    }
    if(!mod && key===' '){
      if(!e.repeat){s.space=true;s.spacePanned=false;repaint()}
      e.preventDefault()
      return
    }
    if(!command)return
    if(command==='paste'&&!clipboard)return
    e.preventDefault();e.stopPropagation()
    if(!e.repeat||['plus','minus'].includes(command))void action(command)
  }
  listen(root,'keydown',keydown,{capture:true})
  function unspace(triggerEdit=false){
    if(!s.space)return
    const panned=s.spacePanned
    s.space=false
    s.spacePanned=false
    repaint()
    if(triggerEdit&&!panned&&!s.gesture&&!s.locked&&s.active==null&&s.editingShape==null&&s.tool==='select'&&
      s.selected.size===1&&!s.selectedInk.size&&s.edge==null){
      const node=selectedNodes()[0]
      if(node&&!isDrawing(node)&&((!isShape(node)&&(node.type==='text'||markdown(node)))||isTextBoxShape(node))){
        void edit(node)
      }
    }
  }
  listen(root,'keyup',e=>{if(e.key===' ')unspace(true)},{capture:true})
  listen(win,'keydown',e=>{if(e.key==='Alt'||e.key==='Shift'||e.key==='Control'||e.key==='Meta')gestures.syncModifiers?.(e)},{capture:true})
  listen(win,'keyup',e=>{if(e.key==='Alt'||e.key==='Shift'||e.key==='Control'||e.key==='Meta')gestures.syncModifiers?.(e)},{capture:true})
  listen(root,'compositionstart',()=>{composing=true}, {capture:true})
  listen(root,'compositionend',()=>{composing=false}, {capture:true})
  listen(win,'blur',()=>{composing=false;unspace();gestures.cancel();gestures.syncModifiers?.({})})
  if(doc.addEventListener)listen(doc,'visibilitychange',()=>{if(doc.hidden){composing=false;gestures.syncModifiers?.({})}})
  listen(view.stage,'pointerdown',()=>{
    shouldFit=false
    if(!pendingLink&&!importWire)clearPendingWire()
    if(!pendingRegionBox&&!importRegion)clearPendingRegion()
  },{capture:true})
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
  listen(fileInput,'cancel',()=>{
    importAt=undefined
    if(importWire)clearPendingWire()
    if(importRegion)clearPendingRegion()
  })
  listen(fileInput,'change',()=>{
    const files=Array.from(fileInput.files);fileInput.value=''
    const at=importAt;importAt=undefined
    const wire=importWire;importWire=null
    const region=importRegion;importRegion=null
    if(at&&!files.some(f=>documentName.test(f.name))){
      const generation=docGeneration
      if(wire)pendingLink=wire
      if(region)pendingRegionBox=region
      host.importFiles(files).then(items=>{
        if(generation===docGeneration)insertFiles(items,null,null,at)
      }).catch(error).finally(()=>{
        if(wire&&pendingLink===wire)clearPendingWire()
        if(region&&pendingRegionBox===region)clearPendingRegion()
      })
    }else{
      if(wire)clearPendingWire()
      if(region)clearPendingRegion()
      receiveFiles(files).catch(error)
    }
  })
  if(!host.handlesDrop){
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
  }
  listen(root,'paste',e=>{
    if(expanded)return
    if(e.target.closest('[data-interactive]')||!e.clipboardData?.files.length)return
    if(typeof host.handlePaste==='function'&&host.handlePaste(e))return
    e.preventDefault()
    receiveFiles(Array.from(e.clipboardData.files)).catch(error)
  })
  function destroy() {
    if(signal.aborted)return
    host.ai?.cancel?.()
    stopDelay(doc,autoResizeTimer)
    closeQuickLink?.();closeQuickLink=null
    contextMenu?.hide?.()
    lifetime.abort();observer.disconnect()
    if(frame!==null)win.cancelAnimationFrame(frame)
    stopDelay(doc,frameTimer);frameTimer=null
    recorder?.destroy()
    searchUi.destroy()
    layersUi.destroy()
    view.destroy();ui.destroy()
    root.replaceChildren()
    root.classList.remove('rc-studio')
  }
  load({},s.title,s.format)
  if(doc.activeElement===doc.body&&root.parentNode===doc.body)view.stage.focus({preventScroll:true})
  return {destroy,load,serialize,drafts,fit,save,action,insertFiles,insertText,insertLink,projectClient,acceptInjected,hitAtClient,removeExtracted,restoreExtracted,
    leaveChild:()=>Boolean(expanded?.leave?.()),
    isDirty:()=>dirty||!!expanded?.studio.isDirty(),isRecording:()=>!!recorder||!!expanded?.studio.isRecording(),
    activeChild:()=>!!expanded,isBusy:()=>s.saving||s.locked||!!s.gesture||!!s.polyline||!!expanded,notify:error,
    refit(active=false){
      resize();fit()
      // 调整视口和重绘在同一次布局内完成，避免浏览器先展示重置尺寸后的空帧。
      view.draw(true)
      if(active){enteredAt=win.performance.now();view.stage.focus({preventScroll:true})}
    },
    isRecovered:()=>restored,isOwnDirty:()=>dirty,flushEdit:()=>view.blur(),
    rename(nextTitle,nextFormat=s.format){s.title=nextTitle;s.format=nextFormat;chromeUpdate()},
    notifyBaseData(baseId,snap){view.notifyBaseData?.(baseId,snap)},
    refreshTheme(){syncTheme();view.refreshTheme?.();expanded?.studio?.refreshTheme?.();repaint()},
    refreshEdgeStyleMenu(){currentEdgeMenuConfig();chromeUpdate();repaint(true)},
    captureContext:()=>({s,root,view,core}),
    waitSaving:()=>activeSavePromise,
    cancelGesture:()=>{gestures.cancelPolyline?.();gestures.cancel()},
    reportSaveError,
    lastSaveError:()=>saveError,
    updatePreferences,preferences:()=>({...s.preferences}),canAutoSave,saveAuto:()=>save(s.format,false,true),
    refreshHistory:()=>ui.opened==='history'?refreshHistory(false):undefined,restoreBoard}
}
