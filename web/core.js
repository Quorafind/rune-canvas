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

/** 文档函数不改动宿主持有的对象。界面应用应使用 Async 版本读写 .excalidraw.md。 */
export async function createCore() {
  const rawBytes = await (rawBytesPromise ??= loadBytes())
  const module = await (compiled ??= WebAssembly.compile(rawBytes))
  wasm.initSync({module})
  return {
    ...markdown(module, rawBytes),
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
  }
}
