import * as wasm from './generated/bindings.js'
import {workerSource, wasmGzipBase64} from './generated/module.js'
import {encode, runJob} from '../crates/web-core/jobs.js'
import {delayCall, stopDelay} from './timers.js'

function decodeBase64(text) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
  const raw = atob(text)
  const data = new Uint8Array(raw.length)
  for (let i = 0; i < data.length; i++) data[i] = raw.charCodeAt(i)
  return data
}

let rawBytesPromise
async function loadBytes() {
  const packed = decodeBase64(wasmGzipBase64)
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

let compiled
const invoke = (method, ...args) => {
  try {
    return method(...args)
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
}
const decode = (method, ...args) => JSON.parse(invoke(method, ...args))
function points(values) {
  const pairs = new Array(values.length / 2)
  for (let i = 0; i < pairs.length; i++) pairs[i] = [values[2*i], values[2*i+1]]
  return pairs
}

function flattenPoints(list) {
  const flat = new Float64Array(list.length * 2)
  for (let i = 0; i < list.length; i++) {
    flat[2 * i] = list[i][0]
    flat[2 * i + 1] = list[i][1]
  }
  return flat
}

const WORKER_TIMEOUT_MS = 30_000

function markdown(module, rawBytes) {
  let worker, url, id = 0, closed = false, fallback = false
  const pending = new Map()
  function releaseURL() {
    if (url) URL.revokeObjectURL(url)
    url = undefined
  }
  function stop(reason) {
    worker?.terminate()
    worker = undefined
    releaseURL()
    for (const job of pending.values()) {
      stopDelay(null, job.timer)
      job.reject(reason)
    }
    pending.clear()
  }

  function start() {
    url = URL.createObjectURL(new Blob([workerSource], {type: 'text/javascript'}))
    try {
      worker = new Worker(url, {name: 'Rune Markdown'})
      worker.onmessage = ({data}) => {
        // Worker 的脚本可能由宿主异步读取，首条回复后再回收地址。
        releaseURL()
        const job = pending.get(data.id)
        if (!job) return
        pending.delete(data.id)
        stopDelay(null, job.timer)
        if (data.error != null) job.reject(new Error(data.error))
        else job.resolve(data.value)
      }
      worker.onerror = e => {
        fallback = true
        stop(new Error(e.message || 'Markdown Worker 加载失败'))
      }
      worker.onmessageerror = () => {
        fallback = true
        stop(new Error('Markdown Worker 消息无效'))
      }
      try {
        worker.postMessage({module})
      } catch {
        // 部分宿主不能跨线程克隆 Module，可将字节转移到 Worker 独立编译。
        const data = rawBytes.slice()
        worker.postMessage({module: data}, [data.buffer])
      }
    } catch (error) {
      fallback = true
      stop(error)
      throw error
    }
  }

  async function request(op, ...args) {
    if (closed) throw new Error('Markdown Worker 已关闭')
    if (fallback || typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') {
      // 无 Worker 或 Worker 受限时直接降级到已初始化的主线程同步 WASM，避免读写卡死。
      return invoke(runJob, op, args)
    }
    const runSyncFallback = () => {
      fallback = true
      if (closed) throw new Error('Markdown Worker 已关闭')
      return invoke(runJob, op, args)
    }
    try {
      if (!worker) start()
    } catch {
      return runSyncFallback()
    }
    const key = ++id
    try {
      return await new Promise((resolve, reject) => {
        const timer = delayCall(null, () => {
          if (!pending.delete(key)) return
          fallback = true
          stop(new Error('Markdown Worker 响应超时'))
        }, WORKER_TIMEOUT_MS)
        timer?.unref?.()
        pending.set(key, {resolve, reject, timer})
        try {
          if (op === 'arrange') {
            // 克隆一份副本，防止传输 buffer 后若需主线程降级出现 detached buffer。
            const rows = args[0].slice(), links = args[1].slice()
            worker.postMessage({id:key,op,args:[rows,links,args[2]]},[rows.buffer,links.buffer])
          } else {
            worker.postMessage({id:key,op,args})
          }
        } catch (error) {
          stopDelay(null, timer)
          pending.delete(key)
          reject(error)
        }
      })
    } catch (error) {
      if (closed) throw error
      // 仅对 Worker 基础设施异常/超时自动回退主线程；业务数据错误（非 Worker 故障）直接抛出。
      if (fallback) return runSyncFallback()
      throw error
    }
  }
  return {
    arrange: (rows, links, options) => request('arrange', rows, links, options),
    parseMarkdown: (source, activeLine = null) => request('parse', source, activeLine),
    toggleTask: (source, index) => request('toggle', source, index),
    fromExcalidrawMarkdownAsync: source => request('readDrawing', source),
    toExcalidrawMarkdownAsync: (canvas, images = {}, compressed = null) =>
      request('writeDrawing', canvas, images, compressed),
    dispose() {
      closed = true
      stop(new Error('Markdown Worker 已关闭'))
    },
  }
}

function slimNode(n) {
  const out = {
    id: n.id,
    type: n.type,
    x: Number.isFinite(n.x) ? Math.round(n.x) : 0,
    y: Number.isFinite(n.y) ? Math.round(n.y) : 0,
    width: Number.isFinite(n.width) ? Math.round(n.width) : 0,
    height: Number.isFinite(n.height) ? Math.round(n.height) : 0,
  }
  if (n.type === 'text') out.text = typeof n.text === 'string' ? n.text : ''
  else if (n.type === 'file' || n.type === 'draw' || typeof n.file === 'string') {
    out.file = typeof n.file === 'string' ? n.file : ''
    if (typeof n.subpath === 'string' && n.subpath) out.subpath = n.subpath
  }
  else if (n.type === 'link') out.url = typeof n.url === 'string' ? n.url : ''
  else if (n.type === 'group' && typeof n.label === 'string') out.label = n.label
  if (n.color != null) out.color = n.color
  if (n.collapsed === true) out.collapsed = true
  if (n.runeFolded === true) out.runeFolded = true
  if (typeof n.runeExpandedHeight === 'number') out.runeExpandedHeight = Math.round(n.runeExpandedHeight)
  if (typeof n.alias === 'string' && n.alias) out.alias = n.alias
  if (n.excalidraw) out.excalidraw = true
  return out
}

function slimEdge(e) {
  const out = { id: e.id, fromNode: e.fromNode, toNode: e.toNode }
  if (e.fromSide) out.fromSide = e.fromSide
  if (e.toSide) out.toSide = e.toSide
  if (e.fromEnd) out.fromEnd = e.fromEnd
  if (e.toEnd) out.toEnd = e.toEnd
  if (e.color != null) out.color = e.color
  if (typeof e.label === 'string' && e.label) out.label = e.label
  if (typeof e.lineType === 'string' && e.lineType) out.lineType = e.lineType
  if (e.styleAttributes && typeof e.styleAttributes === 'object') out.styleAttributes = e.styleAttributes
  if (e.runeStyle && typeof e.runeStyle === 'object') out.runeStyle = e.runeStyle
  return out
}

function slimCanvas(board) {
  const out = {
    nodes: (board?.nodes || []).map(slimNode),
    edges: (board?.edges || []).map(slimEdge),
  }
  if (board?.runeMindmap) out.runeMindmap = board.runeMindmap
  return out
}

function applyDelta(board, delta) {
  if (!delta) return board
  const hasNodeChanges =
    delta.updatedNodes?.length || delta.addedNodes?.length || delta.removedNodeIds?.length || delta.bringToFrontId
  const hasEdgeChanges =
    delta.updatedEdges?.length || delta.addedEdges?.length || delta.removedEdgeIds?.length
  const hasMindmap = delta.mindmap !== undefined
  if (!hasNodeChanges && !hasEdgeChanges && !hasMindmap) return board

  const next = { ...board }
  if (hasNodeChanges) {
    const removed = delta.removedNodeIds?.length ? new Set(delta.removedNodeIds) : null
    const patchMap = delta.updatedNodes?.length ? new Map(delta.updatedNodes.map(p => [p.id, p])) : null
    const src = board.nodes || []
    const out = []
    let frontItem = null
    for (let i = 0; i < src.length; i++) {
      const orig = src[i]
      if (removed?.has(orig.id)) continue
      const p = patchMap?.get(orig.id)
      let item = orig
      if (p) {
        item = { ...orig }
        if (p.x !== undefined) item.x = p.x
        if (p.y !== undefined) item.y = p.y
        if (p.width !== undefined) item.width = p.width
        if (p.height !== undefined) item.height = p.height
        if (p.color !== undefined) {
          if (p.color === null) delete item.color
          else item.color = p.color
        }
        if (p.collapsed !== undefined) {
          if (p.collapsed === null) delete item.collapsed
          else item.collapsed = p.collapsed
        }
        if (p.runeFolded !== undefined) {
          if (p.runeFolded === null) delete item.runeFolded
          else item.runeFolded = p.runeFolded
        }
        if (p.runeExpandedHeight !== undefined) {
          if (p.runeExpandedHeight === null) delete item.runeExpandedHeight
          else item.runeExpandedHeight = p.runeExpandedHeight
        }
      }
      if (delta.bringToFrontId && item.id === delta.bringToFrontId) {
        frontItem = item
      } else {
        out.push(item)
      }
    }
    if (frontItem) out.push(frontItem)
    if (delta.addedNodes?.length) {
      for (const n of delta.addedNodes) {
        if (n.type === 'group') out.unshift(n)
        else out.push(n)
      }
    }
    next.nodes = out
  }
  if (hasEdgeChanges) {
    const removed = delta.removedEdgeIds?.length ? new Set(delta.removedEdgeIds) : null
    const patchMap = delta.updatedEdges?.length ? new Map(delta.updatedEdges.map(p => [p.id, p])) : null
    const src = board.edges || []
    const out = []
    for (let i = 0; i < src.length; i++) {
      const orig = src[i]
      if (removed?.has(orig.id)) continue
      const p = patchMap?.get(orig.id)
      if (p) {
        const item = { ...orig }
        if (p.fromSide !== undefined) {
          if (p.fromSide === null) delete item.fromSide
          else item.fromSide = p.fromSide
        }
        if (p.toSide !== undefined) {
          if (p.toSide === null) delete item.toSide
          else item.toSide = p.toSide
        }
        if (p.color !== undefined) {
          if (p.color === null) delete item.color
          else item.color = p.color
        }
        if (p.lineType !== undefined) {
          if (p.lineType === null) delete item.lineType
          else item.lineType = p.lineType
        }
        if (p.styleAttributes !== undefined) {
          if (p.styleAttributes === null) delete item.styleAttributes
          else item.styleAttributes = p.styleAttributes
        }
        out.push(item)
      } else {
        out.push(orig)
      }
    }
    if (delta.addedEdges?.length) {
      for (const e of delta.addedEdges) out.push(e)
    }
    next.edges = out
  }
  if (hasMindmap) next.runeMindmap = delta.mindmap
  return next
}

function createKitBridge() {
  const session = new wasm.KitSession()
  const tokens = new WeakMap()
  let lastNodes = null
  let lastEdges = null
  let lastMindmap = undefined
  let lastToken = 0
  let lastNotesRef = null
  let lastNotesJson = '{}'
  let lastLinksRef = null
  let lastLinksJson = '{}'
  let disposed = false

  function ensureBoard(board) {
    if (disposed) throw new Error('WASM KitSession 已释放')
    if (board && typeof board === 'object') {
      const known = tokens.get(board)
      if (known && session.activate(known)) {
        lastNodes = board.nodes || null
        lastEdges = board.edges || null
        lastMindmap = board.runeMindmap
        lastToken = known
        return known
      }
      const nodes = board.nodes || null
      const edges = board.edges || null
      const mm = board.runeMindmap
      if (lastToken && nodes === lastNodes && edges === lastEdges && mm === lastMindmap && session.activate(lastToken)) {
        tokens.set(board, lastToken)
        return lastToken
      }
      // 仅少量节点变化且边和脑图配置不变时走增量 patch，避免整板序列化
      if (
        lastToken &&
        Array.isArray(nodes) &&
        Array.isArray(lastNodes) &&
        nodes.length === lastNodes.length &&
        edges === lastEdges &&
        mm === lastMindmap
      ) {
        const changed = []
        for (let i = 0; i < nodes.length; i++) {
          if (nodes[i] !== lastNodes[i]) {
            if (nodes[i]?.id !== lastNodes[i]?.id || changed.length >= 16) {
              changed.length = 17
              break
            }
            changed.push(slimNode(nodes[i]))
          }
        }
        if (changed.length === 0 && session.activate(lastToken)) {
          tokens.set(board, lastToken)
          lastNodes = nodes
          return lastToken
        }
        if (changed.length > 0 && changed.length <= 16) {
          try {
            const nextToken = invoke(() => session.patch_nodes(lastToken, JSON.stringify(changed)))
            tokens.set(board, nextToken)
            lastNodes = nodes
            lastEdges = edges
            lastMindmap = mm
            lastToken = nextToken
            return nextToken
          } catch {
            // 基准槽失效时透明回退精简全量同步
          }
        }
      }
    }
    const token = invoke(() => session.sync_slim(JSON.stringify(slimCanvas(board))))
    if (board && typeof board === 'object') {
      tokens.set(board, token)
      lastNodes = board.nodes || null
      lastEdges = board.edges || null
      lastMindmap = board.runeMindmap
      lastToken = token
    }
    return token
  }

  function ensureNotes(noteTexts) {
    if (!noteTexts || noteTexts === lastNotesRef) return
    const keys = Object.keys(noteTexts)
    if (keys.length === 0) {
      if (lastNotesJson !== '{}') {
        invoke(() => session.set_notes('{}'))
        lastNotesJson = '{}'
      }
      lastNotesRef = noteTexts
      return
    }
    const raw = JSON.stringify(noteTexts)
    if (raw !== lastNotesJson) {
      invoke(() => session.set_notes(raw))
      lastNotesJson = raw
    }
    lastNotesRef = noteTexts
  }

  function ensureLinks(resolvedLinks) {
    if (!resolvedLinks || resolvedLinks === lastLinksRef) return
    const keys = Object.keys(resolvedLinks)
    if (keys.length === 0) {
      if (lastLinksJson !== '{}') {
        invoke(() => session.set_resolved_links('{}'))
        lastLinksJson = '{}'
      }
      lastLinksRef = resolvedLinks
      return
    }
    const raw = JSON.stringify(resolvedLinks)
    if (raw !== lastLinksJson) {
      invoke(() => session.set_resolved_links(raw))
      lastLinksJson = raw
    }
    lastLinksRef = resolvedLinks
  }

  function finishWrite(board, res) {
    if (!res || !res.delta) return res
    const nextBoard = applyDelta(board, res.delta)
    if (res.token && nextBoard && typeof nextBoard === 'object') {
      tokens.set(nextBoard, res.token)
    }
    const out = { ...res, canvas: nextBoard }
    delete out.delta
    delete out.token
    return out
  }

  return {
    mindmapState(board) {
      ensureBoard(board)
      return JSON.parse(invoke(() => session.mindmap_state()))
    },
    mindmapOp(board, request) {
      ensureBoard(board)
      if (request?.noteTexts && Object.keys(request.noteTexts).length) ensureNotes(request.noteTexts)
      const res = JSON.parse(invoke(() => session.mindmap_op(JSON.stringify(request))))
      if (!res) return null
      if (res.delta) return finishWrite(board, res)
      if (res.changed === false) return { canvas: board, changed: false }
      return res
    },
    searchCanvas(board, query, noteTexts = {}, options = {}) {
      ensureBoard(board)
      ensureNotes(noteTexts)
      const includeGroups = options.includeGroups !== false
      const includeEdges = options.includeEdges !== false
      const limit = Number.isInteger(options.limit) ? options.limit : 200
      return JSON.parse(invoke(() => session.search(String(query ?? ''), includeGroups, includeEdges, limit)))
    },
    foldCards(board, ids = [], target = undefined) {
      ensureBoard(board)
      const res = JSON.parse(invoke(() => session.fold_cards(JSON.stringify(ids), target ?? undefined)))
      return res ? finishWrite(board, res) : null
    },
    resizeNodeWithPush(board, nodeId, width, height, options = {}) {
      ensureBoard(board)
      const res = JSON.parse(invoke(() => session.resize_node(String(nodeId), Number(width), Number(height), JSON.stringify(options))))
      return res ? finishWrite(board, res) : null
    },
    fitNodes(board, ids = [], noteTexts = {}, options = {}) {
      ensureBoard(board)
      ensureNotes(noteTexts)
      const res = JSON.parse(invoke(() => session.fit_nodes(JSON.stringify(ids), JSON.stringify(options))))
      return res ? finishWrite(board, res) : null
    },
    autoLinkNodes(board, ids = [], noteTexts = {}, resolvedLinks = {}) {
      ensureBoard(board)
      ensureNotes(noteTexts)
      ensureLinks(resolvedLinks)
      const res = JSON.parse(invoke(() => session.auto_link(JSON.stringify(ids))))
      return res ? finishWrite(board, res) : null
    },
    smartDrop(board, insertedIds = [], noteTexts = {}, resolvedLinks = {}, options = {}) {
      ensureBoard(board)
      ensureNotes(noteTexts)
      ensureLinks(resolvedLinks)
      const res = JSON.parse(invoke(() => session.smart_drop(JSON.stringify(insertedIds), JSON.stringify(options))))
      return res ? finishWrite(board, res) : null
    },
    optimizeLayout(board, ids = [], options = {}) {
      ensureBoard(board)
      const res = JSON.parse(invoke(() => session.optimize_layout(JSON.stringify(ids), JSON.stringify(options))))
      return res ? finishWrite(board, res) : null
    },
    linkPair(board, fromId, toId, label = undefined) {
      ensureBoard(board)
      const res = JSON.parse(invoke(() => session.link_pair(String(fromId), String(toId), label ?? undefined)))
      return res ? finishWrite(board, res) : null
    },
    connectedSubgraph(board, ids = []) {
      ensureBoard(board)
      return JSON.parse(invoke(() => session.connected(JSON.stringify(ids))))
    },
    dispose() {
      if (disposed) return
      disposed = true
      session.free?.()
    },
  }
}

/** 文档函数不改动宿主持有的对象。界面应用应使用 Async 版本读写 .excalidraw.md。 */
export async function createCore() {
  const rawBytes = await (rawBytesPromise ??= loadBytes())
  const module = await (compiled ??= WebAssembly.compile(rawBytes))
  wasm.initSync({module})
  const md = markdown(module, rawBytes)
  const kit = createKitBridge()
  return {
    ...md,
    dispose() {
      kit.dispose()
      md.dispose()
    },
    parseCanvas: value => decode(wasm.canvas_json, encode(value), false),
    stringifyCanvas: value => invoke(wasm.canvas_json, encode(value), true),
    fromExcalidraw: value => decode(wasm.from_excalidraw, encode(value)),
    toExcalidraw: (canvas, images = {}) => decode(wasm.to_excalidraw, encode(canvas), encode(images)),
    isExcalidrawMarkdown: source => invoke(wasm.is_excalidraw_md, source),
    excalidrawMarkdownJson: source => invoke(wasm.excalidraw_md_json, source),
    excalidrawMarkdownReferences: canvas => decode(wasm.excalidraw_md_references, encode(canvas)),
    fromExcalidrawMarkdown: source => invoke(runJob, 'readDrawing', [source]),
    toExcalidrawMarkdown: (canvas, images = {}, compressed = null) =>
      invoke(runJob, 'writeDrawing', [canvas, images, compressed]),
    embeddedImages: canvas => decode(wasm.embedded_images, encode(canvas)),
    stripEmbeddedImages: (canvas, renamed = {}) => decode(wasm.strip_embedded_images, encode(canvas), encode(renamed)),
    makeShape: (id, kind, x, y, w, h, color = '#1e1e1e') => decode(wasm.make_shape, id, kind, x, y, w, h, color),
    makePolyline: (id, kind, list, {closed = false, elbowed = false, curved = false, color = '#1e1e1e'} = {}) =>
      decode(wasm.make_polyline, id, kind, flattenPoints(list), Boolean(closed), Boolean(elbowed), Boolean(curved), color),
    updateShapePoints: (node, list, closed = undefined) =>
      decode(wasm.update_shape_points, encode(node), flattenPoints(list), closed ?? undefined),
    normalizedPoints: node => points(invoke(wasm.normalized_points, encode(node))),
    outline: stroke => points(invoke(wasm.outline, encode(stroke))),
    hit: (stroke, x, y, tolerance = 0) => invoke(wasm.hit, encode(stroke), x, y, tolerance),
    bounds(stroke) {
      const [x, y, width, height] = invoke(wasm.bounds, encode(stroke))
      return {x, y, width, height}
    },
    erase: (strokes, from, to, radius, whole = false) => decode(wasm.erase, encode(strokes),
      from.x ?? from[0], from.y ?? from[1], to.x ?? to[0], to.y ?? to[1], radius, whole),
    makeSvg: (canvas, file = 'rune-ink.svg') => decode(wasm.make_svg, encode(canvas), file),
    removeSvgProxy: canvas => decode(wasm.remove_svg_proxy, encode(canvas)),
    // canvas-kit 常驻 WASM 会话桥接（零整板 JSON 往返，仅差量 Patch 回写）
    mindmapState: kit.mindmapState,
    mindmapOp: kit.mindmapOp,
    searchCanvas: kit.searchCanvas,
    foldCards: kit.foldCards,
    resizeNodeWithPush: kit.resizeNodeWithPush,
    fitNodes: kit.fitNodes,
    autoLinkNodes: kit.autoLinkNodes,
    smartDrop: kit.smartDrop,
    optimizeLayout: kit.optimizeLayout,
    linkPair: kit.linkPair,
    connectedSubgraph: kit.connectedSubgraph,
  }
}
