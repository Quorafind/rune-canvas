import { append, ask, chrome, icon } from './ui/chrome.js'
import { documentMenuItems } from './ui/menu-items.js'
import { createSearchPanel, openQuickLinkPicker } from './ui/search-panel.js'
import { layersPanel, nodeTitle } from './ui/layers-panel.js'
import { backlinksPanel, buildInternalLinks } from './ui/backlinks-panel.js'
import { delayCall, stopDelay } from './timers.js'
import { normalizeHost } from './host/contract.js'
import { detectMac, formatShortcut } from './input/modifiers.js'
import { canTriggerShortcut, resolveCanvasKeydown } from './input/keymap.js'
import { createStudioState } from './studio/state.js'
import { createFoldsController } from './studio/folds.js'
import { createNestedTransferController } from './studio/nested-transfer.js'
import { createClipboardController } from './studio/clipboard.js'
import { anchoredCenter, createCaptureMenusController } from './studio/capture-menus.js'
import { createAiBridgeController } from './studio/ai-bridge.js'
import { bounds, colorOf, contains, curve, isDarkSurface, marqueeHits, uid } from './ui/geometry.js'
import { EDGE_DASHES, EDGE_DASH_LABELS, EDGE_SHAPE_LABELS, edgeStyleOf } from './ui/edge-path.js'
import { applyEdgeStyleAttr, resolveEdgeMenuConfig } from './edge-style-menu.js'
import { applyThemeToRoot, getTheme, normalizeTheme, resolveThemeId, themePalette } from './themes.js'
import { createView, markdown, isBase } from './ui/view.js'
import { installTooltips } from './ui/tooltips.js'
import {isCanvas,nestedCard} from './nested.js'
import {isDrawing} from './ui/drawing-file.js'
import { brushes, linearPrimitives, primitives, installGestures } from './ui/gestures.js'
import { createRecorder } from './media.js'
import { isEditablePolyline, isShape, isTextBoxShape, shapeWorldPoints } from './shapes.js'
import {specOf,withSpec} from './embedded.js'
import {editEmbed} from './embedded-editor.js'
import {arrangeSelection,contents} from './arrangement.js'
import {transform} from './ink.js'
import {normalizePreferences} from './preferences.js'
import {
  MINDMAP_DIRECTIONS, collectSubtreeIds, createChildNode,
  createFloatingNode, createSiblingNode, deleteMindmapNode, exportMindmapToMarkdown,
  findRootId, hasMindmapParent, layoutAllMindmaps, layoutMindmapTree, navigateMindmap,
  normalizeMindmap, reorderSibling, splitMarkdownToMindmap, syncMindmapAfterDrag,
  toggleNodeCollapse,
} from './mindmap.js'

const clone = value => structuredClone(value)
const documentName = /\.(canvas|excalidraw(?:\.md)?)$/i
const tools = ['select','hand', ...brushes,...primitives]
const brushDefaults = {pen:[4,1],pencil:[2,.82],highlighter:[18,.34],eraser:[24,1]}

function recolor(n,c,activePalette) {
  const next={...n}
  if(c)next.color=c
  else delete next.color
  if(isShape(next)) next.excalidraw={...next.excalidraw,strokeColor:colorOf(c,'#213130',activePalette)}
  return next
}

// 宿主负责实际 I/O，浏览器和 Obsidian 的事件、渲染和历史共享同一实例模型。
export function mount(root,rawHost,core,navigation={}) {
  const host=normalizeHost(rawHost)
  const doc=root.ownerDocument
  const win=doc.defaultView
  const isMac=detectMac(win)
  const lifetime=new win.AbortController()
  const {signal}=lifetime
  const listen=(el,key,handler,extra={})=>el.addEventListener(key,handler,{signal,...extra})
  root.classList.add('rc-studio')
  root.tabIndex=-1
  root.replaceChildren()
  const s=createStudioState(root,host)
  s.hostZoom=1
  const past=[],future=[]
  let dirty=false,revision=0,savedRevision=0,sequence=0,docGeneration=0,clipboard=null
  let clipboardCopyId=null,copiedText=''
  let frame=null,frameTimer=null,lastFrame=0,full=true,recorder=null,editGroup=null,loading=false
  let shouldFit=true
  let layoutRequest=0,historyRequest=0,defaults=normalizePreferences(host.preferences),overrides={}
  let restored=false,composing=false
  let saveError=null,activeSavePromise=null,assetVersion=0
  let closeQuickLink=null,quickSettingsModal=null,autoResizeTimer=null,connKey='',pendingLink=null,importWire=null,pendingRegionBox=null,importRegion=null
  const {depth=0,ancestors=[],leave,inline=false,preview=false}=navigation
  let expanded=null,returnScale=0,enteredAt=0,assetDirty=false,previewMode=Boolean(preview),nestedZoomSession=null
  if(inline)root.classList.add('rc-inline-view')
  if(host.openNested)host.onNestedAssetChanged(()=>{assetDirty=dirty=true;assetVersion++;notify()})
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
  function closeQuickSettingsModal() {
    const handle = quickSettingsModal
    if (!handle) return
    quickSettingsModal = null
    ui.setSettingsOpen?.(false)
    handle.close?.()
  }
  function syncQuickSettingsModal() {
    if (!quickSettingsModal) return
    quickSettingsModal.update?.(s.preferences, {
      themeId: s.themeId,
      boardTheme: typeof s.board?.runeTheme === 'string' ? s.board.runeTheme : null,
    })
  }
  function updatePreferences(values){
    const previous=s.preferences
    defaults=normalizePreferences(values)
    s.preferences={...defaults,...overrides}
    currentEdgeMenuConfig()
    const themeChanged=syncTheme()
    view.updateChildren(s.preferences)
    host.onPreferencesChange?.({...s.preferences},previous)
    syncQuickSettingsModal()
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
      onDirtyChange(){
        chromeUpdate()
        if(view.hasDirtyNested?.())host.onChange?.(serialize(),drafts())
      },
      build(el,session,back,chain){
        session.host.preferences={...s.preferences,saveMode:'manual'}
        const instance=mount(el,session.host,core,{depth:depth+1,ancestors:chain,leave:back,inline,preview:true})
        instance.load(session.board,session.title,session.format)
        return instance
      },
      activate(card){
        if(s.locked||expanded||s.gesture||recorder||s.saving||inline)return false
        closeQuickSettingsModal();ui.toggle('');view.blur();s.camera.stop();expanded=card;host.onNestedChange?.(true);return true
      },
      deactivate(card){
        if(expanded!==card)return
        expanded=null
        host.onNestedChange?.(false)
        enteredAt=win.performance.now()
        view.stage.focus({preventScroll:true});chromeUpdate();repaint()
      }
    })
  }
  function nestedWheel(point,factor){
    if(inline||expanded||s.locked||!factor)return false
    const now=win.performance?.now?.()??Date.now()
    if(enteredAt&&now-enteredAt<280)return true
    if(factor<1){
      nestedZoomSession=null
      view.setNestedPortalHint?.(null)
      if(leave&&s.camera.target*factor<returnScale*.72){
        return Boolean(leave())
      }
      return false
    }
    if(factor<=1)return false
    const worldPt=s.camera.world(point)
    const node=view.hit(worldPt,true)
    if(!isCanvas(node)||node.runeFolded){
      nestedZoomSession=null
      view.setNestedPortalHint?.(null)
      return false
    }
    const r=s.display(node)
    const headerWorldH=Math.min(38/Math.max(1e-4,s.camera.z),r.height*.25)
    if(worldPt.y-r.y<headerWorldH){
      nestedZoomSession=null
      view.setNestedPortalHint?.(null)
      return false
    }
    if(!nestedZoomSession||nestedZoomSession.id!==node.id||now-nestedZoomSession.time>900){
      nestedZoomSession={id:node.id,baseZ:s.camera.z,time:now}
    }else{
      nestedZoomSession.time=now
    }
    const nextZ=s.camera.target*factor
    const ratio=Math.max(r.width/Math.max(1,s.w),r.height/Math.max(1,s.h))
    const cover=nextZ*ratio
    const gain=nextZ/Math.max(1e-6,nestedZoomSession.baseZ)
    if(cover>=.88&&gain>=1.16){
      nestedZoomSession=null
      view.setNestedPortalHint?.(null)
      void view.enter(node.id)
      return true
    }
    if(cover>=.56){
      view.setNestedPortalHint?.(node.id)
    }else{
      view.setNestedPortalHint?.(null)
    }
    return false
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
  const backlinksUi = backlinksPanel(root, {
    onClose() { backlinksUi.setOpen(false); chromeUpdate() },
    onRefresh() { backlinksSig = ''; void syncBacklinks(true) },
    onSelectNode(id) {
      if (s.locked || signal.aborted) return
      const node = s.nodes.find(n => n.id === id)
      if (!node) return
      view.blur()
      if (s.hidden.has(id)) {
        ui.notice('该卡片当前被隐藏或位于折叠群组中，可在图层面板恢复')
        focusNode(id)
        repaint()
        return
      }
      clear()
      s.selected.add(id)
      s.tool = 'select'
      focusNode(id)
      repaint()
      chromeUpdate()
    },
    async onOpenPath(path) {
      if (typeof host.openVaultPath !== 'function') {
        ui.notice('当前宿主不支持打开库内文件')
        return
      }
      try {
        await host.openVaultPath(path)
      } catch (e) {
        error(e)
      }
    },
    onInsertPath(path) {
      if (!s.locked && !signal.aborted) insertFiles([{ file: path }])
    },
    async onLinkPath(path) {
      if (s.locked || signal.aborted) return
      const source = backlinksCard()
      if (!source) return
      let target = s.nodes.find(n => n.type === 'file' && n.file === path && !n.subpath)
      if (!target) {
        insertFiles([{ file: path }])
        target = s.nodes.find(n => n.type === 'file' && n.file === path && !n.subpath && s.selected.has(n.id))
      }
      if (!target) {
        ui.notice('无法把该文件插入为画布卡片')
        return
      }
      if (linkCards(source.id, target.id)) ui.notice(`已关联卡片：${nodeTitle(target)}`)
    },
  })
  let backlinksSig = '', backlinksToken = 0, backlinksTimer = null
  function backlinksCard() {
    if (s.selected.size !== 1 || s.selectedInk.size || s.edge != null) return null
    return s.nodes.find(n => s.selected.has(n.id)) ?? null
  }
  async function syncBacklinks(force = false) {
    if (signal.aborted) return
    const card = backlinksCard()
    const internal = card ? buildInternalLinks(s.nodes, s.edges, card.id) : []
    const sig = [docGeneration, revision, card?.id || '', card?.file || '', internal.map(i => i.id + ':' + i.direction).join(',')].join('|')
    if (!force && sig === backlinksSig) return
    backlinksSig = sig
    const token = ++backlinksToken
    const vault = typeof host.getBacklinks === 'function'
    const sections = []
    if (card) {
      sections.push({
        key: 'internal',
        title: '画板内关联',
        hint: internal.length ? '点击卡片可定位' : '',
        items: internal,
      })
    }
    let data = null
    const query = card ? (card.type === 'file' ? { path: card.file, board: false } : null) : { path: null, board: true }
    if (vault && query) {
      try {
        data = await host.getBacklinks(query)
      } catch (e) {
        if (!signal.aborted) error(e)
      }
      if (token !== backlinksToken || !backlinksUi.isOpen()) return
    }
    const items = list => (list || []).map(item => ({
      type: 'file',
      path: item.path,
      title: item.title || item.path.split('/').pop(),
      kind: item.kind || 'file',
    }))
    if (data) {
      sections.push({ key: 'incoming', title: card ? '链接到此卡片' : '引用本画板', items: items(data.incoming) })
      sections.push({ key: 'outgoing', title: card ? '此卡片链接到' : '本画板链接到', items: items(data.outgoing) })
    }
    const total = sections.reduce((sum, section) => sum + section.items.length, 0)
    const subtitle = card
      ? `${nodeTitle(card)} · ${total} 条关联`
      : total ? `整张画板 · ${total} 条库内引用` : '整张画板'
    backlinksUi.update({
      subtitle,
      sections,
      canLink: Boolean(card),
      emptyTitle: total ? '' : card ? '没有找到反向链接' : '还没有其他笔记引用本画板',
      emptyHint: total ? '' : vault
        ? card ? '可在笔记中用 [[笔记]] 或块引用指向它，再用「按双链自动连线」补齐画板连线' : '在笔记中用 ![[文件名.canvas]] 嵌入后会出现在这里'
        : '独立网页版无法读取库内反向链接，这里只显示画板内关联',
    })
  }
  const ui=chrome(root,action,Boolean(host.pin),typeof host.package==='function',{
    external:typeof host.openQuickSettings==='function',
    global:host.openSettings,
    nested:Boolean(leave||host.nested),
    change(patch){
      const values=normalizePreferences({...s.preferences,...patch})
      for(const key of Object.keys(patch))if(Object.hasOwn(defaults,key))overrides[key]=values[key]
      updatePreferences(defaults)
    },
    boardTheme(nextTheme){ void action('board-theme', nextTheme) },
    reset(){overrides={};updatePreferences(defaults)}
  }, historyHooks, Boolean(host.revealFile), [searchUi.element, layersUi.element, backlinksUi.element],
    typeof host.startDrag === 'function' ? ev => host.startDrag(ev, selectedNodes()) : null,
    Boolean(host.ai))
  function toggleHostQuickSettings(){
    if(typeof host.openQuickSettings!=='function')return false
    if(quickSettingsModal){
      closeQuickSettingsModal()
      return true
    }
    hideMenu()
    ui.toggle('')
    view.blur()
    let handle=null
    const session={
      preferences:{...s.preferences},
      themeMeta:{
        themeId:s.themeId,
        boardTheme:typeof s.board?.runeTheme==='string'?s.board.runeTheme:null,
      },
      nested:Boolean(leave||host.nested),
      isDark:()=>Boolean(s.dark),
      change(patch){
        const values=normalizePreferences({...s.preferences,...patch})
        for(const key of Object.keys(patch))if(Object.hasOwn(defaults,key))overrides[key]=values[key]
        updatePreferences(defaults)
      },
      boardTheme(nextTheme){ void action('board-theme', nextTheme) },
      reset(){
        ui.resetArrangementPreferences?.()
        overrides={}
        updatePreferences(defaults)
      },
      openGlobalSettings:typeof host.openSettings==='function'?()=>{ host.openSettings() }:null,
      onClose(){
        if(quickSettingsModal===handle)quickSettingsModal=null
        ui.setSettingsOpen?.(false)
        if(!signal.aborted&&!s.locked)view.stage.focus?.({preventScroll:true})
      },
    }
    handle=host.openQuickSettings(session)
    if(handle){
      quickSettingsModal=handle
      ui.setSettingsOpen?.(true)
    }
    return Boolean(handle)
  }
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
  let importAt
  const {
    countOwnHidden,
    hasAnyHidden,
    fold,
    toggleNodeHidden,
    toggleInkHidden,
    showAllHidden,
    stepLayerOrder,
    refreshFolds,
  } = createFoldsController({ s, core, view, ui, clear, change, repaint })
  const {
    probeNestedDrop,
    probeNestedCard,
    completeInject,
    completeExtract,
    projectClient,
    acceptInjected,
    hitAtClient,
    removeExtracted,
    restoreExtracted,
  } = createNestedTransferController({
    s, host, view, ui, signal, past, inline,
    isExpanded: () => Boolean(expanded),
    isLoading: () => loading,
    isRecording: () => Boolean(recorder),
    clear, snapshot, commit, save, error,
  })
  const { aiSelectionMeta, createAiBridge } = createAiBridgeController({
    s, host, core, win, ui, signal,
    getDocGeneration: () => docGeneration,
    selectedNodes, members, middle, mindmapConfig,
    clear, refreshFolds, repaint, commit,
    disableFit: () => { shouldFit = false },
    error,
  })
  const {
    hideContextMenu,
    openMenu,
    clearPendingWire,
    clearPendingRegion,
    copyCardPng,
    dropRegionBox,
    dropWire,
    context,
  } = createCaptureMenusController({
    root, doc, win, s, host, core, view, ui, layersUi, signal, isMac,
    isLoading: () => loading,
    getDocGeneration: () => docGeneration,
    getClipboard: () => clipboard,
    getFileInput: () => fileInput,
    setImportAt: value => { importAt = value },
    setPendingLink: value => { pendingLink = value },
    getPendingLink: () => pendingLink,
    setImportWire: value => { importWire = value },
    setPendingRegionBox: value => { pendingRegionBox = value },
    getPendingRegionBox: () => pendingRegionBox,
    setImportRegion: value => { importRegion = value },
    clear, repaint, error, action, selectedNodes, mindmapConfig,
    currentEdgeMenuConfig, hasInkGroupSelection, canGroupInk, hasAnyHidden,
    aiSelectionMeta, openQuickLink,
  })
  const {
    capture,
    paste,
    publishCopy,
    referencesFromText,
    pasteCards,
    insertFiles,
    insertText,
    insertLink,
    importFiles,
  } = createClipboardController({
    s, host, core, win, view, signal,
    getExpanded: () => expanded,
    getDocGeneration: () => docGeneration,
    getGestures: () => gestures,
    members, clear, change, repaint, middle, newItem, add, fit,
    openMenu, collectNoteTexts,
    consumePendingLink, consumePendingRegion, fitNodeToRegion, anchoredCenter,
    onCopyMeta: (copyId, text) => { clipboardCopyId = copyId; copiedText = text },
  })
  function canSingleClickEdit(node, ev) {
    if (s.locked || s.colorBrush || s.active != null || s.editingShape != null) return false
    if (!node || node.type === 'group' || node.runeFolded || isDrawing(node) || isCanvas(node) || isBase(node) || specOf(node)) return false
    if (ev?.target?.closest?.('.rc-md-header')) return false
    if (isTextBoxShape(node)) return true
    return !isShape(node) && (node.type === 'text' || (markdown(node) && !node.subpath && !host.readOnly))
  }
  function syncMindmapDrag(memberIds, opts) {
    const cfg = mindmapConfig()
    const next = syncMindmapAfterDrag(core, s.board, memberIds, cfg, opts)
    if (next && next !== s.board) s.board = next
  }
  let docMenuOpen = false
  const gestures=installGestures(s,view,{clear,hideMenu,fold,toggleCardFold,brushTarget,brushSelection,toggleMindmapCollapse,mindmapEnabled:()=>mindmapConfig().enabled,mindmapDirection:()=>mindmapConfig().direction,syncMindmapDrag,subtreeIds,probeNestedCard,probeNestedDrop,completeExtract,completeInject,dropWire,dropRegionBox,touchFeedback,touchUndo,touchRedo,canSingleClickEdit,edit,addNote,repaint,commit,makeShape,makePolyline,getShapePoints,applyShapePoints,members,context,nestedWheel},signal)
  if(leave&&!inline){
    const back=append(root,'rc-sub-back','← 返回上一级  ·  第 '+depth+' 层','button')
    back.dataset.interactive=''
    back.type='button'
    back.onclick=leave
  }
  installTooltips(root,signal)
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
      backlinksOpen:backlinksUi.isOpen(),
      uiHidden:Boolean(s.uiHidden),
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
    if(backlinksUi.isOpen())void syncBacklinks()
    layersUi.update({
      nodes:s.nodes,
      strokes:s.strokes,
      selected:s.selected,
      selectedInk:s.selectedInk,
      palette:s.palette,
      getStrokeBounds:st=>view.ink.bounds(st),
    })
    syncQuickSettingsModal()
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
  async function collectNoteTexts(loadMissing = false, targetNodes = s.nodes) {
    const texts = {}
    const pending = []
    const token = docGeneration
    for (const n of targetNodes || []) {
      if (!markdown(n) || n.subpath) continue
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
    const rawDt=lastFrame?(t-lastFrame)/1000:0
    const dt=!lastFrame||rawDt<=0||rawDt>.034?1/60:Math.max(.001,rawDt)
    lastFrame=t
    const moving=s.camera.tick(dt)
    syncConnected()
    view.draw(full,moving)
    if(full)chromeUpdate()
    else ui.zoom(s.camera.z)
    ui.place(s,view,full)
    full=false
    if(moving)repaint(false)
  }
  function clear() { s.selected.clear();s.selectedInk.clear();s.edge=null }
  function hideMenu() {
    if(ui.opened)ui.toggle('')
    if(docMenuOpen){
      docMenuOpen=false
      ui.setDocMenuOpen?.(false)
      hideContextMenu()
    }
  }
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
  function viewportCenter(){return {x:s.w/2,y:s.h/2}}
  function middle(){return s.camera.world(viewportCenter())}
  function fit() {
    shouldFit=true
    const box=bounds([
      ...s.nodes.filter(n=>!s.hidden.has(n.id)).map(n=>s.display(n)),
      ...s.strokes.filter(st=>!st.hidden&&!s.hiddenInk.has(st.id)).map(view.ink.bounds),
    ])
    s.camera.fit(box,s.w,s.h)
    if((inline||previewMode)&&box){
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
    if(!node||markdown(node)&&node.subpath)return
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
      else if(markdown(node)&&node.subpath){
        if(host.openNote)await host.openNote(node)
        else ui.notice('请打开源笔记编辑引用内容')
      }else if(markdown(node)||node.type==='text'&&!isShape(node)){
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
    if(!box){ui.notice('请先选择需要编组的对象');return}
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
    if(options?.mode==='optimize'){
      if(!s.selected.size){
        if(!s.selectedInk.size)return
        options={...options,mode:'grid'}
      }else if(core.optimizeLayout){
        const singleGroup=group?.type==='group'?group:null
        const trackedGroups=[]
        for(const n of s.nodes){
          if(n.type!=='group')continue
          if(singleGroup){
            if(n.id===singleGroup.id||!contains(singleGroup,n))continue
          }else if(!s.selected.has(n.id)){
            continue
          }
          const strokeIds=[]
          for(const st of s.strokes){
            if(contains(n,view.ink.bounds(st)))strokeIds.push(st.id)
          }
          if(strokeIds.length)trackedGroups.push({id:n.id,x:n.x,y:n.y,strokeIds})
        }
        const res=core.optimizeLayout(s.board,[...s.selected],options)
        if(!res?.canvas||id!==layoutRequest||token!==docGeneration||signal.aborted||s.locked)return
        if(!res.movedNodes&&!res.reroutedEdges&&!group?.runeGroupFolded){
          ui.notice('当前布局与连线已是最佳状态')
          return
        }
        let nextNodes=res.canvas.nodes
        if(group?.runeGroupFolded){
          nextNodes=nextNodes.map(n=>{if(n.id!==group.id)return n;const c={...n};delete c.runeGroupFolded;return c})
        }
        const patch={nodes:nextNodes,edges:res.canvas.edges}
        if(trackedGroups.length){
          const byId=new Map(nextNodes.map(n=>[n.id,n]))
          const movedInk=new Map()
          for(const g of trackedGroups){
            const after=byId.get(g.id)
            if(!after)continue
            const dx=after.x-g.x, dy=after.y-g.y
            if(!dx&&!dy)continue
            for(const sid of g.strokeIds)movedInk.set(sid,{x:dx,y:dy})
          }
          if(movedInk.size){
            patch.runeInk=s.strokes.map(st=>{
              const delta=movedInk.get(st.id)
              return delta?transform(st,delta):st
            })
          }
        }
        change(patch)
        ui.notice(res.reroutedEdges>0?`已优化布局并重排 ${res.reroutedEdges} 条连线`:'已优化选中对象布局')
        return
      }
    }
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
  function eraseSelection(forceGroupContents=false){
    if(!s.selected.size&&!s.selectedInk.size&&s.edge==null)return
    const includeGroupContents=forceGroupContents||s.preferences?.deleteGroupContents!==false
    const removeNodes=new Set(s.selected)
    const removeStrokes=new Set(s.selectedInk)
    let pendingGroups=s.nodes.filter(n=>removeNodes.has(n.id)&&n.type==='group')
    const hadGroup=pendingGroups.length>0
    if(includeGroupContents&&hadGroup){
      const visitedGroups=new Set()
      while(pendingGroups.length){
        for(const g of pendingGroups)visitedGroups.add(g.id)
        const {selected:innerNodes,strokes:innerStrokes}=contents(s,pendingGroups,view.ink)
        for(const id of innerNodes)removeNodes.add(id)
        for(const id of innerStrokes)removeStrokes.add(id)
        pendingGroups=s.nodes.filter(n=>removeNodes.has(n.id)&&n.type==='group'&&!visitedGroups.has(n.id))
      }
    }
    const cascaded=(removeNodes.size-s.selected.size)+(removeStrokes.size-s.selectedInk.size)
    const values={}
    if(removeNodes.size)values.nodes=s.nodes.filter(n=>!removeNodes.has(n.id))
    if(s.edges.length)values.edges=s.edges.filter(e=>e.id!==s.edge&&!removeNodes.has(e.fromNode)&&!removeNodes.has(e.toNode))
    if(removeStrokes.size)values.runeInk=s.strokes.filter(st=>!removeStrokes.has(st.id))
    clear();change(values);refreshFolds()
    if(!forceGroupContents&&hadGroup&&cascaded>0){
      ui.notice(`已删除分组及组内 ${cascaded} 个对象（Ctrl+Z 可撤销）`)
    }
  }
  /** 在两张卡片之间建立可见连线；已有任一方向连线时直接复用。 */
  function linkCards(fromId,toId){
    if(!fromId||!toId||fromId===toId)return false
    const exists=s.edges.some(e=>
      (e.fromNode===fromId&&e.toNode===toId)||(e.fromNode===toId&&e.toNode===fromId))
    if(!exists){
      const res=core.linkPair?.(s.board,fromId,toId)
      if(!res?.canvas)return false
      const prev=s.board
      s.board=res.canvas
      commit(prev)
    }
    clear()
    s.selected.add(fromId)
    s.selected.add(toId)
    focusNode(toId)
    repaint()
    chromeUpdate()
    return true
  }
  const recorderWaiters=[]
  function settleRecorderWaiters(ok){
    while(recorderWaiters.length)recorderWaiters.shift()(ok)
  }
  function record(){
    if(recorder){recorder.stop();return}
    recorder=createRecorder(mic,{
      onError(msg){error(msg);settleRecorderWaiters(false)},
      onClip:file=>importFiles([file]),
      onStop(){recorder=null;repaint();chromeUpdate();settleRecorderWaiters(true)}
    })
    repaint()
  }
  async function finishRecording(mode='save'){
    if(expanded?.studio?.isRecording?.()){
      const subOk=await expanded.studio.finishRecording?.(mode)
      if(subOk===false)return false
    }
    if(!recorder)return true
    if(mode==='discard'){
      const cur=recorder
      recorder=null
      cur.destroy()
      repaint()
      chromeUpdate()
      settleRecorderWaiters(false)
      return true
    }
    const done=new Promise(resolve=>recorderWaiters.push(resolve))
    recorder.stop()
    return await done
  }
  async function saveAll(){
    if(expanded?.studio){
      expanded.studio.flushEdit?.()
      if(expanded.studio.isDirty?.()){
        const childOk=typeof expanded.studio.saveAll==='function'
          ? await expanded.studio.saveAll()
          : await expanded.studio.save?.()
        if(!childOk)return false
      }
    }
    view.blur()
    if(view.hasDirtyNested?.()){
      const nestedOk=await view.saveDirtyNested?.()
      if(!nestedOk)return false
    }
    if(dirty){
      const ok=await save()
      if(!ok)return false
    }
    return !dirty && !expanded?.studio?.isDirty?.() && !view.hasDirtyNested?.()
  }
  function load(board,title=host.title||'未命名',format='canvas',draft={},unsaved=false){
    host.ai?.cancel?.()
    clearPendingWire()
    clearPendingRegion()
    nestedZoomSession=null
    view.setNestedPortalHint?.(null)
    s.altHover=null
    s.hovered=null
    hideContextMenu()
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
    closeQuickSettingsModal()
    searchUi.close();s.searchHits.clear();s.searchCurrent=null;s.colorBrush=false;s.connected=null;connKey=''
    backlinksUi.setOpen(false);backlinksSig=''
    stopDelay(doc,backlinksTimer);backlinksTimer=null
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
    ui.place(s,view,true)
  }
  function canAutoSave(){return !restored&&!expanded&&!composing&&!s.locked&&!loading&&!s.saving&&!s.gesture&&!s.polyline&&!recorder&&!signal.aborted}
  async function save(format=s.format,as=format!==s.format,automatic=false,options={}){
    if(signal.aborted)return false
    const hasNestedDirty=Boolean(!as&&view.hasDirtyNested?.())
    if(automatic){
      if((!dirty&&!hasNestedDirty)||!canAutoSave())return false
    } else {
      gestures.finishPolyline?.()
      if(s.saving){ui.notice('正在保存中，请稍候…');return false}
      if(loading){reportSaveError('画布仍在加载中，请等待加载完成后再保存');return false}
      if(s.locked){reportSaveError('请先关闭当前弹窗或输入框后再保存');return false}
      if(recorder){reportSaveError('当前正在录音，请先停止录音后再保存');return false}
      if(s.gesture)gestures.cancel()
    }
    if(!automatic)view.blur()
    if(hasNestedDirty){
      const nestedOk=await view.saveDirtyNested?.()
      if(!nestedOk||signal.aborted)return false
      if(!dirty){
        chromeUpdate()
        return true
      }
    }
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
      if(name==='toggle-ui'){
        s.uiHidden=!s.uiHidden
        if(s.uiHidden){
          hideMenu()
          ui.toggle('')
          searchUi.close()
          layersUi.setOpen(false)
          backlinksUi.setOpen(false)
          hideContextMenu()
          ui.notice(`已隐藏界面（按 ${formatShortcut('Ctrl+\\',isMac)} 或点击右下角按钮恢复）`)
        }else{
          ui.notice('已恢复显示界面')
        }
        chromeUpdate()
        repaint(false)
        return
      }
      if(s.uiHidden&&(
        ['layers','backlinks','search','menu','help','palette','shapes','connectors','brushes','settings','history'].includes(name)||
        (name==='arrange'&&!value?.mode)
      )){
        s.uiHidden=false
      }
      if(name==='save-status'){
        if(saveError)await showSaveErrorDialog()
        else if(dirty||view.hasDirtyNested?.())await saveAll()
        return
      }
      if(name==='minimap'){
        const next=s.preferences?.minimapVisible===false
        overrides.minimapVisible=next
        updatePreferences({...defaults,minimapVisible:next})
        chromeUpdate()
        return
      }
      if(name==='minimap-pan'){
        if(value&&Number.isFinite(value.x)&&Number.isFinite(value.y)){
          shouldFit=false
          s.camera.stop()
          s.camera.x=s.w/2-value.x*s.camera.z
          s.camera.y=s.h/2-value.y*s.camera.z
          repaint(false)
        }
        return
      }
      if(name==='minimap-zoom'){
        if(Number.isFinite(value)&&value>0){
          shouldFit=false
          s.camera.zoom(viewportCenter(),value)
          repaint(false)
        }
        return
      }
      if(name==='layers'){
        layersUi.setOpen(!layersUi.isOpen())
        chromeUpdate()
        return
      }
      if(name==='backlinks'){
        const next=!backlinksUi.isOpen()
        backlinksUi.setOpen(next)
        chromeUpdate()
        if(next)await syncBacklinks(true)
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
      if(name==='menu'){
        if(docMenuOpen){
          docMenuOpen=false
          ui.setDocMenuOpen?.(false)
          hideContextMenu()
          return
        }
        ui.toggle('')
        view.blur()
        const anchorEl=ui.docTrigger?.()
        const r=anchorEl?.getBoundingClientRect?.()
        const menuEvent={
          type:'click',
          button:0,
          clientX:r?Math.round(r.left):22,
          clientY:r?Math.round(r.bottom+4):78,
          preventDefault(){},
        }
        const generation=docGeneration
        const externalViews=typeof host.getExternalViews==='function'?(host.getExternalViews()||[]):[]
        const items=documentMenuItems({
          isMac,
          nested:Boolean(leave||host.nested),
          vault:Boolean(host.pickVaultFile),
          canCreateNote:Boolean(host.createVaultNote),
          canReveal:Boolean(host.revealFile),
          canPackage:typeof host.package==='function',
          hasHistory:Boolean(host.history),
          hasGlobalSettings:Boolean(host.openSettings),
          layersOpen:layersUi.isOpen(),
          minimapVisible:s.preferences?.minimapVisible!==false,
          mindmapEnabled:Boolean(mindmapConfig().enabled),
          uiHidden:Boolean(s.uiHidden),
          externalViews,
        },(key,val)=>{
          if(generation===docGeneration&&!signal.aborted)return action(key,val)
        })
        docMenuOpen=true
        ui.setDocMenuOpen?.(true)
        openMenu(menuEvent,items,()=>{
          docMenuOpen=false
          ui.setDocMenuOpen?.(false)
        })
        return
      }
      if(name==='global-settings'){
        ui.toggle('')
        host.openSettings?.()
        return
      }
      if(name==='settings'&&typeof host.openQuickSettings==='function'){
        toggleHostQuickSettings()
        return
      }
      if(['help','palette','shapes','connectors','brushes','settings','history'].includes(name)||name==='arrange'&&!value?.mode) {ui.toggle(name);return}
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
          if(view.hasDirtyNested?.()){
            if(!(await view.saveDirtyNested?.())||signal.aborted)break
            chromeUpdate()
          }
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
        case 'markdown-note':{
          if(typeof host.createVaultNote!=='function')break
          const token=docGeneration
          const savedLink=consumePendingLink()
          const savedRegion=consumePendingRegion()
          const targetPoint=at??middle()
          const created=await host.createVaultNote()
          if(!created?.path||token!==docGeneration||signal.aborted)break
          const initialText=typeof created.text==='string'?created.text:''
          s.originals.set(created.path,initialText)
          let item={...newItem('file',360,255,targetPoint),file:created.path}
          if(savedRegion){
            item=fitNodeToRegion(item,savedRegion)
          }else if(savedLink){
            const center=anchoredCenter(savedLink.world,item.width,item.height,savedLink.toSide)
            item={...item,x:Math.round(center.x-item.width/2),y:Math.round(center.y-item.height/2)}
          }
          clear();s.selected.add(item.id);s.tool='select'
          const patch={nodes:[...s.nodes,item]}
          if(savedLink){
            patch.edges=[...s.edges,{
              id:uid(),
              fromNode:savedLink.fromNode,
              fromSide:savedLink.fromSide,
              toNode:item.id,
              toSide:savedLink.toSide,
            }]
          }
          change(patch)
          focusNode(item.id)
          view.draw(true)
          view.edit(item.id)
          repaint()
          break
        }
        case 'text-to-note':{
          const node=selectedNodes()[0]
          if(!node||node.type!=='text'||isShape(node)||specOf(node)||!host.createCardNote)break
          const token=docGeneration
          const text=node.text||''
          const file=await host.createCardNote(text)
          if(token!==docGeneration||signal.aborted||!s.nodes.includes(node))break
          const converted={...node,type:'file',file:file.path}
          delete converted.text
          s.originals.set(file.path,text)
          change({nodes:s.nodes.map(n=>n===node?converted:n)})
          clear()
          s.selected.add(converted.id)
          repaint()
          ui.notice(`已转为 Markdown 笔记：${file.path}`)
          break
        }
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
        case 'arrange-optimize':
          if(s.selected.size+s.selectedInk.size){
            await action('arrange',{...ui.arrangeOptions(),mode:'optimize'})
          }else{
            ui.notice('请先选中需要优化布局的对象或分组')
          }
          break
        case 'copy':{
          clipboard=capture()
          await publishCopy(clipboard)
          break
        }
        case 'card-share-mirror':{
          const node=selectedNodes()[0]
          if(!node||node.type!=='text'||isShape(node)||specOf(node)||!host.createCardNote)break
          const token=docGeneration
          const text=node.text||''
          const file=await host.createCardNote(text)
          if(token!==docGeneration||signal.aborted||!s.nodes.includes(node))break
          const shared={...node,type:'file',file:file.path}
          delete shared.text
          const mirror={...shared,id:uid(),x:node.x+node.width+40,y:node.y}
          s.originals.set(file.path,text)
          change({nodes:s.nodes.flatMap(n=>n===node?[shared,mirror]:[n])})
          clear()
          s.selected.add(shared.id)
          s.selected.add(mirror.id)
          repaint()
          ui.notice('已转为共享笔记并添加引用卡片，任一张编辑都会同步到同一笔记')
          break
        }
        case 'excerpt-to-note':{
          const node=selectedNodes()[0]
          if(!node||node.type!=='file'||!node.subpath||!host.createCardNote)break
          const token=docGeneration
          let text=s.drafts.get(node.file+node.subpath)??s.originals.get(node.file+node.subpath)
          if(typeof text!=='string'&&host.readText)text=await host.readText(node.file,node.subpath)
          if(token!==docGeneration||signal.aborted||typeof text!=='string')break
          const file=await host.createCardNote(text)
          if(token!==docGeneration||signal.aborted||!s.nodes.includes(node))break
          const standalone={...node,type:'file',file:file.path}
          delete standalone.subpath
          s.originals.set(file.path,text)
          change({nodes:s.nodes.map(n=>n===node?standalone:n)})
          clear()
          s.selected.add(standalone.id)
          repaint()
          ui.notice('已将引用片段转为独立卡片，可直接编辑')
          break
        }
        case 'card-copy-png':{
          const node=selectedNodes()[0]
          if(!node||node.type==='group'||s.selected.size!==1||s.selectedInk.size)break
          await copyCardPng(node)
          break
        }
        case 'card-copy-reference':{
          const node=selectedNodes()[0]
          if(!node||!host.cardReference)break
          const token=docGeneration
          let reference=node
          if(node.type==='text'&&host.createCardNote&&!isShape(node)&&!specOf(node)){
            const file=await host.createCardNote(node.text||'')
            if(token!==docGeneration||signal.aborted||!s.nodes.includes(node))break
            reference={...node,type:'file',file:file.path}
            delete reference.text
            change({nodes:s.nodes.map(n=>n===node?reference:n)})
          }
          if(!markdown(reference))break
          const link=host.cardReference(reference)
          if(host.copyText)await host.copyText(link)
          else await win.navigator.clipboard.writeText(link)
          ui.notice('已复制卡片引用，可粘贴到另一张画布')
          break
        }
        case 'cut':{
          clipboard=capture()
          if(clipboard){
            await publishCopy(clipboard)
            eraseSelection(true)
          }
          break
        }
        case 'paste':paste(clipboard,at);break
        case 'duplicate':{
          const contents=capture()
          const mirrored=contents?.nodes.length===1&&!contents.strokes.length&&contents.nodes[0]?.type==='file'
          paste(contents)
          if(mirrored)ui.notice('已添加卡片引用：两张卡片共用同一笔记')
          break
        }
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
          const preserveSides=cfg.direction==='BI'
          const target=selectedNodes()[0]
          const prev=s.board
          let next
          if(target&&target.type!=='group'){
            const rootId=findRootId(core,s.board,target.id)
            next=rootId?layoutMindmapTree(core,s.board,rootId,cfg,{preserveSides}):s.board
          }else{
            next=layoutAllMindmaps(core,s.board,cfg,{preserveSides})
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
          if(!target){
            if(value==='left'&&leave)leave()
            break
          }
          const nextId=navigateMindmap(core,s.board,target.id,value,s.hidden)
          if(!nextId){
            if(value==='left'&&leave)leave()
            break
          }
          clear()
          s.selected.add(nextId)
          focusNode(nextId)
          repaint()
          break
        }
        case 'mindmap-split-headings':{
          const target=selectedNodes()[0]
          if(!target||target.type==='group'||isShape(target)||specOf(target)||target.subpath){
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
          openMenu(menuEvent,items)
          break
        }
        case 'ai-run':{
          if(!host.ai?.run||typeof value!=='string')break
          await host.ai.run(value,createAiBridge(),{at})
          break
        }
        case 'arrange-align':
        case 'arrange-distribute':{
          if(s.selected.size+s.selectedInk.size&&typeof value==='string'){
            await action('arrange',{...ui.arrangeOptions(),mode:value})
          }
          break
        }
        case 'mod-shift-arrow':{
          const chosen=selectedNodes()
          if(mindmapConfig().enabled&&s.selected.size===1&&!s.selectedInk.size&&chosen[0]?.type!=='group'){
            await action('mindmap-child',value)
          }else if(s.selected.size+s.selectedInk.size&&typeof value==='string'){
            await action('arrange',{...ui.arrangeOptions(),mode:value})
          }
          break
        }
        case 'leave-nested':{
          if(leave)leave()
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
  function shortcutContext() {
    const chosen=selectedNodes()
    const singleNode=s.selected.size===1&&!s.selectedInk.size?chosen[0]:null
    const selectedGroups=chosen.filter(n=>n.type==='group').length
    const total=s.selected.size+s.selectedInk.size
    const hasGroupedInk=Boolean(s.selectedInk.size&&s.strokes.some(st=>s.selectedInk.has(st.id)&&st.groupId))
    return {
      locked:s.locked,
      loading,
      mindmapEnabled:Boolean(mindmapConfig().enabled),
      selectedCount:s.selected.size,
      selectedInkCount:s.selectedInk.size,
      singleNode,
      hasMindmapParent:Boolean(singleNode&&singleNode.type!=='group'&&hasMindmapParent(core,s.board,singleNode.id)),
      hasEdge:s.edge!=null,
      inNested:Boolean(leave),
      polyline:Boolean(s.polyline),
      canArrange:!s.active&&s.edge==null&&(total>=2||(total===1&&selectedGroups===1)),
      canUngroup:selectedGroups>0||hasGroupedInk,
    }
  }
  function canHandleShortcut(actionName,value) {
    if(expanded)return Boolean(expanded.studio.canHandleShortcut?.(actionName,value))
    if(inline)return false
    return canTriggerShortcut(actionName,value,shortcutContext())
  }
  function keydown(e) {
    if(expanded||inline)return
    const match=resolveCanvasKeydown(e,shortcutContext(),isMac)
    if(!match)return
    if(match.lockedSave){
      e.preventDefault();e.stopPropagation()
      reportSaveError('请先关闭当前弹窗后再保存')
      return
    }
    if(match.action==='escape'){
      e.preventDefault()
      if(host.ai?.isBusy?.()){host.ai.cancel();return}
      if(s.pendingWire){clearPendingWire();hideContextMenu()}
      else if(s.pendingRegion){clearPendingRegion();hideContextMenu()}
      else if(searchUi.isOpen){searchUi.close();chromeUpdate()}
      else if(backlinksUi.isOpen()){backlinksUi.setOpen(false);chromeUpdate()}
      else if(layersUi.isOpen()){layersUi.setOpen(false);chromeUpdate()}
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
    if(match.action==='space-down'){
      if(!e.repeat){s.space=true;s.spacePanned=false;repaint()}
      e.preventDefault()
      return
    }
    if(match.action==='polyline-undo'){
      e.preventDefault();e.stopPropagation()
      gestures.undoPolylinePoint?.()
      return
    }
    if(match.action==='polyline-finish'){
      e.preventDefault();e.stopPropagation()
      gestures.finishPolyline?.()
      return
    }
    if(match.action==='fold-group-single'){
      e.preventDefault();e.stopPropagation()
      fold(match.value)
      return
    }
    e.preventDefault();e.stopPropagation()
    if(!e.repeat||match.allowRepeat)void action(match.action,match.value)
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
  // 同时在 root 与 window 捕获阶段监听空格释放（unspace 幂等）：
  // 既确保焦点/指针移出画布容器后松开空格不会卡在抓手平移态，也兼容独立派发给 root 的测试环境。
  listen(root,'keyup',e=>{if(e.key===' ')unspace(true)},{capture:true})
  listen(win,'keyup',e=>{if(e.key===' ')unspace(root.contains(e.target))},{capture:true})
  listen(root,'focusout',e=>{if(s.space&&(!e.relatedTarget||!root.contains(e.relatedTarget)))unspace(false)})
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
    if(expanded||inline||s.locked||loading||e.defaultPrevented||e.target.closest?.('[data-interactive],input,textarea,[contenteditable]'))return
    const files=Array.from(e.clipboardData?.files||[])
    if(files.length){
      if(host.handlePaste?.(e))return
      e.preventDefault()
      receiveFiles(files).catch(error)
      return
    }
    const text=e.clipboardData?.getData('text/plain')??''
    const at=e.clientX==null?undefined:s.camera.world(gestures.screen({clientX:e.clientX,clientY:e.clientY}))
    const hostClip=host.readCardClipboard?.()
    // 同一轮复制优先保留画板内副本（含连线与笔迹）；其它画板复制来的卡片再走宿主载荷。
    const internal=Boolean(clipboard)&&(!text||text===copiedText)&&(!hostClip?.id||hostClip.id===clipboardCopyId)
    if(internal){
      e.preventDefault()
      void action('paste',undefined,at)
      return
    }
    if(hostClip?.nodes?.length&&(!text||text===hostClip.text)){
      e.preventDefault()
      pasteCards(hostClip,at)
      return
    }
    const refs=referencesFromText(text)
    if(refs){
      e.preventDefault()
      insertFiles(refs,e.clientX,e.clientY,undefined,{sync:true})
      return
    }
    const referenceLines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
    if(referenceLines.length&&referenceLines.every(line=>/^!?\[\[[^\]]+\]\]$/.test(line))){
      e.preventDefault()
      error('部分引用的笔记不在库内，请确认文件仍在库内')
      return
    }
    if(text.trim()){
      e.preventDefault()
      insertText(text,e.clientX,e.clientY)
      return
    }
    if(clipboard){
      e.preventDefault()
      void action('paste',undefined,at)
    }
  })
  function destroy() {
    if(signal.aborted)return
    host.ai?.cancel?.()
    stopDelay(doc,autoResizeTimer)
    closeQuickLink?.();closeQuickLink=null
    closeQuickSettingsModal()
    hideContextMenu()
    lifetime.abort();observer.disconnect()
    if(frame!==null)win.cancelAnimationFrame(frame)
    stopDelay(doc,frameTimer);frameTimer=null
    stopDelay(doc,backlinksTimer);backlinksTimer=null
    recorder?.destroy()
    recorder=null
    settleRecorderWaiters(false)
    searchUi.destroy()
    layersUi.destroy()
    backlinksUi.destroy()
    view.destroy();ui.destroy()
    root.replaceChildren()
    root.classList.remove('rc-studio')
  }
  load({},s.title,s.format)
  if(doc.activeElement===doc.body&&root.parentNode===doc.body)view.stage.focus({preventScroll:true})
  return {destroy,load,serialize,drafts,fit,save,action,canHandleShortcut,insertFiles,insertText,insertLink,projectClient,acceptInjected,hitAtClient,removeExtracted,restoreExtracted,
    refreshNotes:view.refreshNotes,
    refreshBacklinks(){
      backlinksSig=''
      if(!backlinksUi.isOpen())return
      stopDelay(doc,backlinksTimer)
      backlinksTimer=delayCall(doc,()=>{
        backlinksTimer=null
        if(backlinksUi.isOpen())void syncBacklinks(true)
      },180)
    },
    leaveChild:()=>Boolean(expanded?.leave?.()),
    isDirty:()=>dirty||!!expanded?.studio.isDirty()||Boolean(view.hasDirtyNested?.()),isRecording:()=>!!recorder||!!expanded?.studio.isRecording(),
    activeChild:()=>!!expanded,isBusy:()=>s.saving||s.locked||!!s.gesture||!!s.polyline||!!expanded,notify:error,
    setPreviewMode(on){previewMode=Boolean(on)},
    setHostZoom(z){
      const next=Number.isFinite(z)&&z>0?z:1
      const prev=Number.isFinite(s.hostZoom)&&s.hostZoom>0?s.hostZoom:1
      const ratio=next/prev
      if(ratio>1.15||ratio<.85){
        s.hostZoom=next
        repaint(false)
      }
    },
    refit(active=false){
      resize();fit()
      // 调整视口和重绘在同一次布局内完成，避免浏览器先展示重置尺寸后的空帧。
      view.draw(true)
      if(active){enteredAt=win.performance.now();view.stage.focus({preventScroll:true})}
    },
    isRecovered:()=>restored,isOwnDirty:()=>dirty,flushEdit:()=>view.blur(),
    finishRecording,saveAll,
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
