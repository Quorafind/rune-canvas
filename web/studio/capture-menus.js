// 区域高清截图、单张卡片 PNG 导出、拉框菜单、悬空连线落点菜单与画布右键菜单控制器。
import { anchor } from '../ui/geometry.js'
import { edgeStyleOf } from '../ui/edge-path.js'
import { captureRegionPng, copyRegionPngToClipboard, saveRegionPng } from '../region-capture.js'
import { showContextMenu } from '../ui/context-menu.js'
import { canvasMenuItems, regionBoxMenuItems, wireDropMenuItems } from '../ui/menu-items.js'
import { isCanvas } from '../nested.js'
import { isDrawing } from '../ui/drawing-file.js'
import { isShape } from '../shapes.js'
import { specOf } from '../embedded.js'
import { isBase, markdown } from '../ui/view.js'
import { hasMindmapParent } from '../mindmap.js'

export function oppositeSide(fromSide, srcRect, toWorld) {
  const start = anchor(srcRect, fromSide)
  const dx = toWorld.x - start.x
  const dy = toWorld.y - start.y
  if (Math.hypot(dx, dy) < 12) {
    return ({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' })[fromSide] || 'left'
  }
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'left' : 'right') : (dy >= 0 ? 'top' : 'bottom')
}

export function anchoredCenter(world, width, height, toSide) {
  if (toSide === 'left') return { x: Math.round(world.x + width / 2), y: Math.round(world.y) }
  if (toSide === 'right') return { x: Math.round(world.x - width / 2), y: Math.round(world.y) }
  if (toSide === 'top') return { x: Math.round(world.x), y: Math.round(world.y + height / 2) }
  if (toSide === 'bottom') return { x: Math.round(world.x), y: Math.round(world.y - height / 2) }
  return world
}

export function createCaptureMenusController({
  root,
  doc,
  win,
  s,
  host,
  core,
  view,
  ui,
  layersUi,
  signal,
  isMac,
  isLoading,
  getDocGeneration,
  getClipboard,
  getFileInput,
  setImportAt,
  setPendingLink,
  getPendingLink,
  setImportWire,
  setPendingRegionBox,
  getPendingRegionBox,
  setImportRegion,
  clear,
  repaint,
  error,
  action,
  selectedNodes,
  mindmapConfig,
  currentEdgeMenuConfig,
  hasInkGroupSelection,
  canGroupInk,
  hasAnyHidden,
  aiSelectionMeta,
  openQuickLink,
}) {
  let contextMenu = null

  function hideContextMenu() {
    contextMenu?.hide?.()
  }

  function openMenu(menuEvent, items, onClose) {
    contextMenu?.hide?.()
    contextMenu = host.contextMenu
      ? host.contextMenu(menuEvent, items, onClose)
      : showContextMenu(root, menuEvent, items, signal, onClose)
    return contextMenu
  }

  function clearPendingWire() {
    setPendingLink(null)
    setImportWire(null)
    if (s.pendingWire) {
      s.pendingWire = null
      repaint(false)
    }
  }

  function clearPendingRegion() {
    setPendingRegionBox(null)
    setImportRegion(null)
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

  async function copyCardPng(node) {
    const generation = getDocGeneration()
    const fullNote = !isShape(node) && !specOf(node) && (node.type === 'text' || markdown(node))
    const title = s.title
    view.draw(true)
    let text
    if (fullNote) {
      text = view.getDynamicText(node.id) ?? (markdown(node)
        ? (node.subpath ? s.originals.get(node.file + node.subpath) : s.drafts.get(node.file) ?? s.originals.get(node.file))
          ?? await host.readText?.(node.file, node.subpath)
        : node.text)
    }
    if (signal.aborted || generation !== getDocGeneration()) return
    const { blob, width, height } = await captureRegionPng({ s, root, view, core, card: { node, fullNote, text } })
    const ok = await copyRegionPngToClipboard(blob, win)
    if (signal.aborted || generation !== getDocGeneration()) return
    if (ok) {
      ui.notice(`已复制卡片图片（${width}×${height}）`)
    } else {
      const name = (title || 'canvas').replace(/\.(canvas|excalidraw(?:\.md)?)$/i, '').replace(/[\\/:*?"<>|]/g, '_')
      const saved = await saveRegionPng(blob, { host, doc, win, suggestedName: `${name}-card-${Date.now()}.png` })
      ui.notice(`剪贴板写入受限，已保存卡片图片：${saved.path}`)
    }
  }

  function dropRegionBox({ rect, clientX, clientY, event }) {
    if (s.locked || signal.aborted || isLoading()) return
    clearPendingWire()
    contextMenu?.hide?.()
    ui.toggle('')
    s.pendingRegion = rect
    repaint(false)
    const generation = getDocGeneration()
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
    const items = regionBoxMenuItems({
      vault: Boolean(host.pickVaultFile),
      canCreateNote: Boolean(host.createVaultNote),
    }, key => {
      picked = true
      if (generation !== getDocGeneration() || signal.aborted) {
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
        setImportRegion(regionSpec)
        setImportAt(center)
        getFileInput().click()
        return
      }
      setPendingRegionBox(regionSpec)
      void Promise.resolve(action(key, undefined, center)).finally(() => {
        if (getPendingRegionBox() === regionSpec) clearPendingRegion()
      })
    })
    const onClose = () => {
      if (!picked) clearPendingRegion()
    }
    contextMenu = host.contextMenu
      ? host.contextMenu(menuEvent, items, onClose)
      : showContextMenu(root, menuEvent, items, signal, onClose)
  }

  function dropWire({ fromNode, fromSide, world, clientX, clientY, event }) {
    if (s.locked || signal.aborted || isLoading()) return
    const src = s.nodes.find(n => n.id === fromNode)
    if (!src) return
    contextMenu?.hide?.()
    ui.toggle('')
    const toSide = oppositeSide(fromSide, s.display(src), world)
    s.pendingWire = { fromNode, fromSide, to: world, toSide }
    repaint(false)
    const generation = getDocGeneration()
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
    const items = wireDropMenuItems({
      vault: Boolean(host.pickVaultFile),
      canCreateNote: Boolean(host.createVaultNote),
      hasExisting,
    }, key => {
      picked = true
      if (generation !== getDocGeneration() || signal.aborted) {
        clearPendingWire()
        return
      }
      if (key === 'existing') {
        s.pendingWire = null
        setPendingLink(null)
        repaint(false)
        openQuickLink(src, fromSide)
        return
      }
      const linkSpec = { fromNode, fromSide, toSide, world, generation }
      if (key === 'import') {
        setImportWire(linkSpec)
        setImportAt(world)
        getFileInput().click()
        return
      }
      setPendingLink(linkSpec)
      void Promise.resolve(action(key, undefined, world)).finally(() => {
        if (getPendingLink() === linkSpec) clearPendingWire()
      })
    })
    const onClose = () => {
      if (!picked) clearPendingWire()
    }
    contextMenu = host.contextMenu
      ? host.contextMenu(menuEvent, items, onClose)
      : showContextMenu(root, menuEvent, items, signal, onClose)
  }

  function context(event, at) {
    if (s.locked || s.gesture || signal.aborted || isLoading()) return
    clearPendingWire()
    contextMenu?.hide?.()
    ui.toggle('')
    const edge = s.edges.find(e => e.id === event.target?.closest?.('[data-edge]')?.dataset.edge)
    const stroke = edge ? null : view.ink.hit(s.strokes, at, 5 / s.camera.z, s.hiddenInk)
    const node = stroke == null && !edge ? view.hit(at) : null
    if (edge) {
      clear()
      s.edge = edge.id
    } else if (stroke != null) {
      if (!s.selectedInk.has(stroke)) {
        clear()
        const hitStroke = s.strokes.find(st => st.id === stroke)
        if (hitStroke?.groupId) {
          for (const st of s.strokes) {
            if (st.groupId === hitStroke.groupId && !st.hidden && !s.hiddenInk.has(st.id)) s.selectedInk.add(st.id)
          }
        } else {
          s.selectedInk.add(stroke)
        }
      }
    } else if (node) {
      if (!s.selected.has(node.id)) {
        clear()
        s.selected.add(node.id)
      }
    } else {
      clear()
    }
    const generation = getDocGeneration()
    const chosen = selectedNodes()
    const mmCfg = mindmapConfig()
    const singleNode = chosen.length === 1 && !s.selectedInk.size ? chosen[0] : null
    const mindmapMenu = {
      enabled: mmCfg.enabled,
      hasParent: Boolean(singleNode && hasMindmapParent(core, s.board, singleNode.id)),
      hasChildren: Boolean(singleNode && s.mmParents.has(singleNode.id)),
      collapsed: Boolean(singleNode?.collapsed),
      canSplitHeadings: Boolean(singleNode && !isShape(singleNode) && !specOf(singleNode) && !singleNode.subpath && (singleNode.type === 'text' || markdown(singleNode))),
    }
    const baseIdsForMenu = singleNode && !isShape(singleNode) && !specOf(singleNode) && (singleNode.type === 'text' || markdown(singleNode)) && typeof host.renderDynamicCard === 'function'
      ? (view.upstreamBasesOf?.(singleNode.id) || [])
      : []
    const rawForMenu = baseIdsForMenu.length
      ? (markdown(singleNode) ? (s.drafts.get(singleNode.file) ?? s.originals.get(singleNode.file) ?? '') : (singleNode.text || ''))
      : ''
    const dynamicCardMenu = baseIdsForMenu.length ? {
      connected: true,
      active: Boolean(host.hasDynamicSyntax?.(rawForMenu)),
    } : null
    const items = canvasMenuItems({
      edge,
      edgeStyle: edge ? edgeStyleOf(edge) : null,
      edgeMenuConfig: currentEdgeMenuConfig(),
      target: node,
      count: chosen.length + s.selectedInk.size,
      isMac,
      selectedNodes: chosen.length,
      selectedInk: s.selectedInk.size,
      selectedInkGroup: hasInkGroupSelection(),
      canGroupInk: canGroupInk(),
      hasHidden: hasAnyHidden(),
      layersOpen: layersUi.isOpen(),
      uiHidden: Boolean(s.uiHidden),
      groupFolded: Boolean(singleNode?.type === 'group' && s.collapsed.has(singleNode.id)),
      groups: chosen.filter(n => n.type === 'group').length,
      deleteGroupContents: s.preferences?.deleteGroupContents !== false,
      canPaste: Boolean(getClipboard()),
      vault: Boolean(host.pickVaultFile),
      canCreateNote: Boolean(host.createVaultNote),
      canConvertToNote: Boolean(host.createCardNote && singleNode?.type === 'text' && !isShape(singleNode) && !specOf(singleNode)),
      canReveal: Boolean(host.revealFile),
      canReference: Boolean(host.cardReference && singleNode &&
        (markdown(singleNode) || singleNode.type === 'text' && !isShape(singleNode) && !specOf(singleNode) && host.createCardNote)),
      readOnly: Boolean(singleNode?.subpath),
      mindmap: mindmapMenu,
      dynamicCard: dynamicCardMenu,
      aiActions: host.ai ? host.ai.actionsFor(aiSelectionMeta()) : null,
      canEdit: node && !isDrawing(node) && (node.type !== 'file' || markdown(node) || isBase(node) || isCanvas(node) || specOf(node)),
    }, (name, val) => {
      if (generation === getDocGeneration() && !signal.aborted) return action(name, val, at)
    })
    repaint()
    contextMenu = host.contextMenu ? host.contextMenu(event, items) : showContextMenu(root, event, items, signal)
  }

  return {
    hideContextMenu,
    openMenu,
    clearPendingWire,
    clearPendingRegion,
    exportRegionScreenshot,
    copyCardPng,
    dropRegionBox,
    dropWire,
    context,
  }
}
