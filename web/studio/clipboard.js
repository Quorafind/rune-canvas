// 画布复制、跨画布卡片剪贴板载荷、双链引用解析与文件/文本/链接插入控制器。
import { bounds, clamp, uid } from '../ui/geometry.js'
import { transform } from '../ink.js'
import { isShape } from '../shapes.js'
import { specOf, withSpec } from '../embedded.js'
import { mediaKind } from '../media.js'
import { classifyInsertablePath } from '../host/vault-common.js'
import { markdown } from '../ui/view.js'

export function createClipboardController({
  s,
  host,
  core,
  win,
  view,
  signal,
  getExpanded,
  getDocGeneration,
  getGestures,
  members,
  clear,
  change,
  repaint,
  middle,
  newItem,
  add,
  fit,
  openMenu,
  collectNoteTexts,
  consumePendingLink,
  consumePendingRegion,
  fitNodeToRegion,
  anchoredCenter,
  onCopyMeta,
}) {
  function capture() {
    const set = members()
    if (!set.size && !s.selectedInk.size) return null
    return {
      nodes: s.nodes.filter(n => set.has(n.id)),
      edges: s.edges.filter(e => e.fromNode !== e.toNode && set.has(e.fromNode) && set.has(e.toNode)),
      strokes: s.strokes.filter(st => s.selectedInk.has(st.id)),
    }
  }

  function paste(contents, at) {
    if (!contents) return
    const ids = new Map(contents.nodes.map(n => [n.id, uid()]))
    const box = at && bounds([...contents.nodes, ...contents.strokes.map(view.ink.bounds)])
    const x = box ? Math.round(at.x - box.x - box.width / 2) : 30
    const y = box ? Math.round(at.y - box.y - box.height / 2) : 30
    const copies = contents.nodes.map(n => ({ ...n, id: ids.get(n.id), x: n.x + x, y: n.y + y }))
    const edges = contents.edges.map(e => ({ ...e, id: uid(), fromNode: ids.get(e.fromNode), toNode: ids.get(e.toNode) }))
    const inkGroupMap = new Map()
    const strokes = contents.strokes.map(st => {
      const moved = { ...transform(st, { x, y }), id: uid() }
      if (st.groupId) {
        let nextGroup = inkGroupMap.get(st.groupId)
        if (!nextGroup) {
          nextGroup = 'ink-grp-' + uid()
          inkGroupMap.set(st.groupId, nextGroup)
        }
        moved.groupId = nextGroup
      }
      return moved
    })
    clear()
    s.selected = new Set(copies.map(n => n.id))
    s.selectedInk = new Set(strokes.map(st => st.id))
    const patch = {}
    if (copies.length) patch.nodes = [...s.nodes, ...copies]
    if (edges.length) patch.edges = [...s.edges, ...edges]
    if (strokes.length) patch.runeInk = [...s.strokes, ...strokes]
    change(patch)
  }

  function portableCard(n) {
    return Boolean(n) && n.type !== 'group' && !isShape(n) && !specOf(n)
  }

  function cardPayload(contents) {
    if (!contents || !contents.nodes.length || contents.strokes.length) return null
    if (!contents.nodes.every(portableCard)) return null
    const left = Math.min(...contents.nodes.map(n => n.x))
    const top = Math.min(...contents.nodes.map(n => n.y))
    const index = new Map(contents.nodes.map((n, i) => [n.id, i]))
    const nodes = contents.nodes.map(n => {
      const out = {
        type: n.type,
        x: Math.round(n.x - left),
        y: Math.round(n.y - top),
        width: Math.round(n.width),
        height: Math.round(n.height),
      }
      if (n.type === 'text') out.text = String(n.text || '')
      else if (n.type === 'link') out.url = String(n.url || '')
      else if (n.type === 'file') {
        out.file = String(n.file || '')
        if (typeof n.subpath === 'string' && n.subpath) out.subpath = n.subpath
      }
      if (n.color != null) out.color = n.color
      return out
    })
    const edges = contents.edges.map(e => {
      const from = index.get(e.fromNode)
      const to = index.get(e.toNode)
      if (from == null || to == null || from === to) return null
      const item = { from, to }
      if (e.fromSide) item.fromSide = e.fromSide
      if (e.toSide) item.toSide = e.toSide
      if (e.label) item.label = e.label
      if (e.color != null) item.color = e.color
      return item
    }).filter(Boolean)
    return { version: 1, id: uid(), nodes, edges, copiedAt: Date.now() }
  }

  function cardReferenceText(contents) {
    if (!contents || !contents.nodes.length || contents.strokes.length) return ''
    const parts = []
    for (const n of contents.nodes) {
      if (n.type === 'text' && !isShape(n) && !specOf(n)) {
        parts.push(String(n.text || ''))
      } else if (n.type === 'link') {
        parts.push(String(n.url || ''))
      } else if (n.type === 'file' && n.file) {
        if (!host.cardReference) return ''
        try { parts.push(host.cardReference(n)) } catch { return '' }
      } else {
        return ''
      }
    }
    return parts.join('\n\n')
  }

  async function publishCopy(contents) {
    const payload = cardPayload(contents)
    const text = cardReferenceText(contents)
    onCopyMeta?.(payload?.id ?? null, text)
    if (payload) {
      payload.text = text
      if (typeof host.writeCardClipboard === 'function') {
        try { await host.writeCardClipboard(payload, text); return } catch { /* 内部副本仍可粘贴 */ }
      }
    }
    if (!text) return
    try {
      if (typeof host.copyText === 'function') await host.copyText(text)
      else await win.navigator?.clipboard?.writeText?.(text)
    } catch { /* 宿主剪贴板不可用时保留内部副本 */ }
  }

  function referencesFromText(text) {
    if (!text || typeof host.parseCardReference !== 'function') return null
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    if (!lines.length || lines.length > 40) return null
    const items = []
    for (const line of lines) {
      const item = host.parseCardReference(line)
      if (!item) return null
      items.push(item)
    }
    return items
  }

  function pasteCards(payload, at) {
    const source = Array.isArray(payload?.nodes) ? payload.nodes.slice(0, 40) : []
    const nodes = []
    for (const raw of source) {
      if (!raw || !Number.isFinite(Number(raw.width)) || !Number.isFinite(Number(raw.height))) continue
      const width = clamp(Math.round(Number(raw.width)), 80, 1200)
      const height = clamp(Math.round(Number(raw.height)), 40, 900)
      const x = Number.isFinite(Number(raw.x)) ? Math.round(Number(raw.x)) : 0
      const y = Number.isFinite(Number(raw.y)) ? Math.round(Number(raw.y)) : 0
      if (raw.type === 'text' && typeof raw.text === 'string') {
        nodes.push({ type: 'text', text: raw.text, x, y, width, height })
      } else if (raw.type === 'link' && typeof raw.url === 'string' && raw.url.trim()) {
        nodes.push({ type: 'link', url: raw.url.trim(), x, y, width, height })
      } else if (raw.type === 'file' && typeof raw.file === 'string' && raw.file) {
        const item = { type: 'file', file: raw.file, x, y, width, height }
        if (typeof raw.subpath === 'string' && raw.subpath) item.subpath = raw.subpath
        nodes.push(item)
      } else {
        continue
      }
      if (typeof raw.color === 'string' && raw.color) nodes[nodes.length - 1].color = raw.color
    }
    if (!nodes.length) return
    const left = Math.min(...nodes.map(n => n.x))
    const top = Math.min(...nodes.map(n => n.y))
    const right = Math.max(...nodes.map(n => n.x + n.width))
    const bottom = Math.max(...nodes.map(n => n.y + n.height))
    const point = at ?? middle()
    const dx = Math.round(point.x - (left + right) / 2)
    const dy = Math.round(point.y - (top + bottom) / 2)
    const ids = new Map(nodes.map((_, i) => [i, uid()]))
    const copies = nodes.map((n, i) => ({ ...n, id: ids.get(i), x: n.x + dx, y: n.y + dy }))
    const edges = (Array.isArray(payload?.edges) ? payload.edges : []).map(e => {
      const from = ids.get(Number(e?.from))
      const to = ids.get(Number(e?.to))
      if (!from || !to || from === to) return null
      const edge = { id: uid(), fromNode: from, toNode: to }
      if (e.fromSide) edge.fromSide = e.fromSide
      if (e.toSide) edge.toSide = e.toSide
      if (e.label) edge.label = e.label
      if (e.color != null) edge.color = e.color
      return edge
    }).filter(Boolean)
    clear()
    s.selected = new Set(copies.map(n => n.id))
    change({ nodes: [...s.nodes, ...copies], ...(edges.length ? { edges: [...s.edges, ...edges] } : {}) })
    repaint()
  }

  function resolveDropGroupLabel(addedCount, dropOptions = {}) {
    const mode = s.preferences?.dropGroupMode ?? 'folder'
    const isFolder = dropOptions.sourceKind === 'folder'
    const shouldGroup = typeof dropOptions.groupOverride === 'boolean'
      ? dropOptions.groupOverride
      : mode === 'always'
        ? (addedCount >= 2 || isFolder)
        : mode === 'folder'
          ? isFolder
          : false
    if (!shouldGroup) return null
    const raw = typeof dropOptions.groupLabel === 'string' ? dropOptions.groupLabel.trim() : ''
    return raw || (isFolder ? '文件夹' : '导入文件')
  }

  function insertFiles(items, clientX, clientY, world, dropOptions = {}) {
    const expanded = getExpanded()
    if (expanded) return expanded.studio.insertFiles(items, clientX, clientY, world, dropOptions)
    if (!items?.length || signal.aborted) return
    const p = world ?? (clientX == null ? middle() : s.camera.world(getGestures().screen({ clientX, clientY })))
    const added = []
    let x = 0, y = 0, rowH = 0
    for (const item of items) {
      if (!item?.file) continue
      const pdf = /\.pdf$/i.test(item.file)
      const base = /\.(?:base|canvas)$/i.test(item.file)
      const kind = mediaKind(item.file)
      const scale = item.width && item.height ? Math.min(440 / item.width, 340 / item.height, 1) : null
      const w = base ? 560 : pdf ? 460 : scale ? Math.max(40, Math.round(item.width * scale)) : kind === 'audio' ? 320 : 360
      const h = base ? 360 : pdf ? 340 : scale ? Math.max(40, Math.round(item.height * scale)) : kind === 'audio' ? 110 : kind === 'video' ? 203 : 255
      if (x > 0 && x + w > Math.max(w, s.w * 0.88 / s.camera.z)) {
        x = 0
        y += rowH + 22
        rowH = 0
      }
      const n = { ...newItem('file', w, h, p), file: item.file }
      if (typeof item.subpath === 'string' && item.subpath) n.subpath = item.subpath
      if (items.length > 1) {
        n.x = Math.round(p.x + x)
        n.y = Math.round(p.y + y)
      }
      x += w + 22
      rowH = Math.max(rowH, h)
      added.push(pdf ? withSpec(n, { type: 'pdf', file: item.file, page: item.page || 1, rect: item.rect || null }) : n)
    }
    if (!added.length) return
    const link = consumePendingLink()
    const region = consumePendingRegion()
    const generation = getDocGeneration()
    const wasEmpty = s.nodes.length === 0
    const groupLabel = resolveDropGroupLabel(added.length, dropOptions)
    const autoLink = Boolean(s.preferences?.dropAutoLink)
    const arrangeMode = s.preferences?.dropArrangeMode || 'grid'
    const hasMarkdown = added.some(markdown)
    const useSmartDrop = !link && !region && typeof core?.smartDrop === 'function' && (
      added.length >= 2 ||
      dropOptions.sourceKind === 'folder' ||
      groupLabel != null
    )

    if (useSmartDrop) {
      const addedIds = added.map(n => n.id)
      const commitSmartDrop = (noteTexts, resolvedLinks) => {
        if (signal.aborted || generation !== getDocGeneration()) return
        const draftBoard = { ...s.board, nodes: [...s.nodes, ...added] }
        const res = core.smartDrop(draftBoard, addedIds, noteTexts, resolvedLinks, {
          arrangeMode,
          autoLink,
          gap: s.preferences?.gap ?? 24,
          columns: s.preferences?.columns ?? 0,
          padding: s.preferences?.padding ?? 24,
          groupLabel,
          anchorX: Math.round(p.x),
          anchorY: Math.round(p.y),
        })
        const nextNodes = res?.canvas?.nodes ?? draftBoard.nodes
        const nextEdges = res?.canvas?.edges ?? s.edges
        clear()
        s.tool = 'select'
        for (const id of addedIds) s.selected.add(id)
        const patch = { nodes: nextNodes }
        if (nextEdges !== s.edges) patch.edges = nextEdges
        change(patch)
        if (wasEmpty && added.length > 1) {
          fit()
        } else {
          const addedSet = new Set(addedIds)
          const placed = nextNodes.filter(n => addedSet.has(n.id) || (res?.groupId && n.id === res.groupId))
          const box = bounds(placed.map(n => s.display(n)))
          if (box) s.camera.focus(box, s.w, s.h)
          repaint()
        }
      }

      if (autoLink && hasMarkdown) {
        const previewNodes = [...s.nodes, ...added]
        const cachedTexts = {}
        let hasMissingText = false
        for (const n of previewNodes) {
          if (!markdown(n) || n.subpath) continue
          const existing = s.drafts.get(n.file) ?? s.originals.get(n.file)
          if (typeof existing === 'string') cachedTexts[n.file] = existing
          else if (typeof host.readText === 'function') hasMissingText = true
        }
        const maybeResolved = host.getResolvedLinks?.()
        const resolvedIsAsync = Boolean(maybeResolved && typeof maybeResolved.then === 'function')
        const hasSyncResolved = !resolvedIsAsync && maybeResolved && typeof maybeResolved === 'object'
        if (dropOptions.sync || (!resolvedIsAsync && (hasSyncResolved || !hasMissingText))) {
          commitSmartDrop(cachedTexts, (!resolvedIsAsync && maybeResolved) || {})
          return
        }
        return (async () => {
          const [noteTexts, resolvedLinks] = await Promise.all([
            hasMissingText && typeof collectNoteTexts === 'function'
              ? collectNoteTexts(true, previewNodes)
              : Promise.resolve(cachedTexts),
            Promise.resolve(maybeResolved ?? {}),
          ])
          commitSmartDrop(noteTexts || {}, resolvedLinks || {})
        })()
      }
      commitSmartDrop({}, {})
      return
    }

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
    clear()
    s.tool = 'select'
    for (const n of added) s.selected.add(n.id)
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
    if (wasEmpty && added.length > 1) fit()
    else if (added.length > 1) {
      const box = bounds(added.map(n => s.display(n)))
      if (box) s.camera.focus(box, s.w, s.h)
      repaint()
    }
  }

  function insertText(text, clientX, clientY, world) {
    const expanded = getExpanded()
    if (expanded) return expanded.studio.insertText(text, clientX, clientY, world)
    if (signal.aborted || typeof text !== 'string' || !text.trim()) return
    const p = world ?? (clientX == null ? middle() : s.camera.world(getGestures().screen({ clientX, clientY })))
    const lines = text.split(/\r?\n/).length
    const h = Math.max(120, Math.min(360, 80 + lines * 24))
    add({ ...newItem('text', 300, h, p), text })
  }

  function insertLink(url, clientX, clientY, world) {
    const expanded = getExpanded()
    if (expanded) return expanded.studio.insertLink(url, clientX, clientY, world)
    if (signal.aborted || typeof url !== 'string') return
    const clean = url.trim()
    if (!/^https?:\/\/\S+$/i.test(clean)) return insertText(url, clientX, clientY, world)
    const p = world ?? (clientX == null ? middle() : s.camera.world(getGestures().screen({ clientX, clientY })))
    add({ ...newItem('link', 360, 120, p), url: clean })
  }

  async function importFiles(files, x, y) {
    const list = Array.from(files || [])
    if (!list.length) return
    const g = getDocGeneration()
    const runImport = async (chosen) => {
      if (!chosen.length || signal.aborted || g !== getDocGeneration()) return
      const items = await host.importFiles(chosen)
      if (g === getDocGeneration() && !signal.aborted) {
        await insertFiles(items, x, y)
      }
    }
    if (list.length >= 2 && Number.isFinite(x) && Number.isFinite(y) && typeof openMenu === 'function') {
      const notes = []
      const images = []
      const others = []
      for (const f of list) {
        const kind = classifyInsertablePath(f?.name || '')
        if (kind === 'note') notes.push(f)
        else if (kind === 'image') images.push(f)
        else others.push(f)
      }
      const categories = Number(notes.length > 0) + Number(images.length > 0) + Number(others.length > 0)
      if (categories >= 2) {
        const menuItems = []
        if (notes.length) menuItems.push({ title: `插入所有笔记 (${notes.length})`, icon: 'file-text', run: () => runImport(notes) })
        if (images.length) menuItems.push({ title: `插入所有图片 (${images.length})`, icon: 'image', run: () => runImport(images) })
        if (others.length) menuItems.push({ title: `插入其他媒体与文档 (${others.length})`, icon: 'file', run: () => runImport(others) })
        menuItems.push(null, { title: `插入全部文件 (${list.length})`, icon: 'layers', run: () => runImport(list) })
        openMenu({ type: 'drop', button: 0, clientX: x, clientY: y, preventDefault() {} }, menuItems)
        return
      }
    }
    await runImport(list)
  }

  return {
    capture,
    paste,
    cardReferenceText,
    publishCopy,
    referencesFromText,
    pasteCards,
    insertFiles,
    insertText,
    insertLink,
    importFiles,
  }
}
