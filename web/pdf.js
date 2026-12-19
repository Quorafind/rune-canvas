import { safeName } from './zip.js';
import { delayCall, stopDelay } from './timers.js';

const hosts = new WeakMap();
const MAX_DOCUMENTS = 3;
const CACHE_BYTES = 96 * 1024 * 1024;
let library, assets;

// 兼容版在首次导入时导出两个全局别名。当前插件仅用模块导出，不接管 Obsidian 的查看器。
async function loadLibrary() {
  const scope = typeof window !== 'undefined' ? window : null;
  const names = ['pdfjsLib', '_pdfjsTestingUtils'];
  const before = scope ? names.map(name => Object.getOwnPropertyDescriptor(scope, name)) : [];
  try {
    const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
    if (typeof __RUNE_PDF_ASSETS__ !== 'undefined') {
      assets = JSON.parse(__RUNE_PDF_ASSETS__);
    }
    return pdf;
  } finally {
    if (scope) {
      names.forEach((name, i) => {
        if (before[i]) Object.defineProperty(scope, name, before[i]);
        else delete scope[name];
      });
    }
  }
}

// 仅接受当前版本 PDF.js 定义的资源种类。文件名仅查打包清单，不拼接为网络或本机地址。
class BinaryDataFactory {
  async fetch({ kind, filename }) {
    const folder = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' }[kind];
    const key = folder + '/' + filename;
    if (!folder || /[/\\:]/.test(filename) || !Object.hasOwn(assets?.files ?? {}, key)) {
      throw new Error('未找到内置 PDF 资源 ' + filename);
    }
    const encoded = assets.files[key];
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
    return Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  }
}

async function openDocument(entry, host, file, ownerDocument) {
  const [pdf, bytes] = await Promise.all([library ??= loadLibrary(), host.readBinary(file)]);
  entry.abort.signal.throwIfAborted();
  if (Object.prototype.toString.call(bytes) !== '[object ArrayBuffer]' || !bytes.byteLength) {
    throw new Error('无法读取 PDF 文件');
  }
  entry.bytes = bytes.byteLength;
  // 浏览器始终显式传入独立端口，避免 file://、app://、预置 workerSrc 或其他插件影响加载。
  if (assets) {
    const url = URL.createObjectURL(new Blob([assets.worker], { type: 'text/javascript' }));
    try {
      entry.port = new Worker(url, { type: 'module', name: 'Rune Canvas PDF' });
      entry.port.onerror = () => entry.abort.abort(new Error('PDF 工作线程启动或解码失败'));
      entry.worker = new pdf.PDFWorker({ port: entry.port });
    } finally {
      URL.revokeObjectURL(url);
    }
  } else if (typeof document !== 'undefined') {
    throw new Error('缺少内置 PDF 解码器，请重新构建');
  }
  // 传输给 Worker 的数组会被分离，必须保留浏览器/库侧用于再次保存的原始缓冲区。
  entry.task = pdf.getDocument({
    data: new Uint8Array(bytes).slice(),
    worker: entry.worker, ownerDocument, BinaryDataFactory,
    useWorkerFetch: false, useSystemFonts: false, disableWorkerRendering: true,
    enableXfa: false, canvasMaxAreaInBytes: 64 * 1024 * 1024,
  });
  const doc = await entry.task.promise;
  entry.ready = true;
  return doc;
}

function evict(cache, file, entry) {
  if (cache.docs.get(file) !== entry) return;
  cache.docs.delete(file);
  stopDelay(entry.doc, entry.timer);
  entry.abort.abort();
  // 解码端口由本模块创建，PDF.js 不会替调用者回收。失败的 Worker 也不能等待消息确认。
  const close = () => {
    entry.worker?.destroy();
    entry.port?.terminate();
  };
  if (!entry.ready || entry.abort.signal.reason?.name !== 'AbortError') {
    close();
    entry.task?.destroy().catch(() => {});
  } else {
    entry.task.destroy().then(close, close);
  }
}

function trim(cache) {
  let total = 0;
  for (const doc of cache.docs.values()) total += doc.bytes;
  for (const [file, doc] of cache.docs) {
    if (cache.docs.size <= MAX_DOCUMENTS && total <= CACHE_BYTES) break;
    if (doc.users) continue;
    total -= doc.bytes;
    evict(cache, file, doc);
  }
}

function acquire(cache, host, file, ownerDocument) {
  let doc = cache.docs.get(file);
  if (!doc) {
    doc = { users: 0, bytes: 0, doc: ownerDocument, abort: new AbortController() };
    doc.promise = openDocument(doc, host, file, ownerDocument);
  } else {
    stopDelay(doc.doc ?? ownerDocument, doc.timer);
    cache.docs.delete(file);
  }
  doc.users++;
  cache.docs.set(file, doc);
  trim(cache);
  return doc;
}

function release(cache, file, doc) {
  if (--doc.users || !cache.docs.has(file)) return;
  if (!doc.ready || doc.abort.signal.aborted) return evict(cache, file, doc);
  doc.timer = delayCall(doc.doc, () => evict(cache, file, doc), 60_000);
  doc.timer?.unref?.();
  trim(cache);
}

/** 在切换文档、替换附件或卸载画布时调用，避免同一宿主复用同名旧文件。 */
export function clearPdfCache(host) {
  const cache = hosts.get(host);
  if (!cache) return;
  hosts.delete(host);
  cache.abort.abort();
  for (const [file, entry] of cache.docs) evict(cache, file, entry);
}

// host.readBinary 和 getPage 本身不可取消。单次请求的取消不能终止同一文件的其他请求。
async function abortable(promise, signal) {
  const { promise: stopped, reject } = Promise.withResolvers();
  const cancel = () => reject(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  try { return await Promise.race([stopped, promise]); }
  finally { signal.removeEventListener('abort', cancel); }
}

// 每个空闲名额只唤醒一个排队任务，避免数百个节点同时等待时重复创建 Promise.race。
async function reserve(cache, signal) {
  if (cache.active < MAX_DOCUMENTS) {
    cache.active++;
    return;
  }
  const waiter = Promise.withResolvers();
  const cancel = () => {
    cache.waiting.delete(start);
    waiter.reject(signal.reason);
  };
  const start = () => {
    signal.removeEventListener('abort', cancel);
    cache.waiting.delete(start);
    waiter.resolve();
  };
  cache.waiting.add(start);
  signal.addEventListener('abort', cancel, { once: true });
  return waiter.promise;
}

function region(viewport, rect) {
  const [l, b, r, t] = viewport.viewBox;
  const [x1, y1, x2, y2] = rect ?? viewport.viewBox;
  const minX = Math.max(l, Math.min(x1, x2)), maxX = Math.min(r, Math.max(x1, x2));
  const minY = Math.max(b, Math.min(y1, y2)), maxY = Math.min(t, Math.max(y1, y2));
  if (minX >= maxX || minY >= maxY) throw new RangeError('PDF 裁剪范围与页面没有交集');
  // 两个角经过同一 PageViewport，自动包含 UserUnit、CropBox 原点和四种页面朝向。
  const [x, y] = viewport.convertToViewportPoint(minX, minY);
  const [xEnd, yEnd] = viewport.convertToViewportPoint(maxX, maxY);
  const width = Math.abs(xEnd - x), height = Math.abs(yEnd - y);
  if (!(width > 0 && height > 0 && Number.isFinite(width + height))) {
    throw new RangeError('无效的 PDF 页面尺寸');
  }
  return { x: Math.min(x, xEnd), y: Math.min(y, yEnd), width, height };
}

// PDF.js 的 print 分支用微任务推进绘制。逐层沿用屏幕可见性，避免输出仅供打印的内容。
async function screenLayers(pdf) {
  const [screen, print] = await Promise.all(['display', 'print'].map(intent =>
    pdf.getOptionalContentConfig({ intent })));
  for (const [id, layer] of screen) print.setVisibility(id, layer.visible, false);
  return print;
}

async function draw(parent, page, rect, pdf, side, signal) {
  const { AnnotationMode } = await library;
  signal.throwIfAborted();
  const viewport = page.getViewport({ scale: 1 });
  const { x, y, width, height } = region(viewport, rect);
  const scale = Math.min(4096, side) / Math.max(width, height);
  const canvas = parent.ownerDocument.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const sx = canvas.width / width, sy = canvas.height / height;
  const destroy = () => {
    canvas.remove();
    canvas.width = canvas.height = 0;
  };
  // 直接以裁剪区为输出视口，避免为了一个小选区分配高倍整页位图。
  const options = {
    canvas, viewport, transform: [sx, 0, 0, sy, -sx * x, -sy * y],
    annotationMode: AnnotationMode.DISABLE,
    background: '#fff',
  };
  // RAF 由 PDF.js 所在窗口驱动，在 Obsidian 的独立窗口中它可能不同于画布所属窗口。
  const clock = (typeof activeDocument !== 'undefined' ? activeDocument : null) ?? parent.ownerDocument;
  let task;
  const cancel = () => task?.cancel();
  const background = () => { if (clock.hidden) cancel(); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (!clock.hidden && !parent.ownerDocument.hidden) {
      task = page.render(options);
      clock.addEventListener?.('visibilitychange', background);
      try {
        await task.promise;
      } catch (error) {
        signal.throwIfAborted();
        if (error.name !== 'RenderingCancelledException') throw error;
        task = null;
      } finally {
        clock.removeEventListener?.('visibilitychange', background);
      }
    }
    if (!task) {
      task = page.render({ ...options, intent: 'print', optionalContentConfigPromise: screenLayers(pdf) });
      await task.promise;
    }
    signal.throwIfAborted();
    canvas.className = 'rc-pdf';
    canvas.setAttribute('aria-label', 'PDF 第 ' + page.pageNumber + ' 页');
    parent.append(canvas);
    return { pageCount: pdf.numPages, width, height, viewport, rotation: viewport.rotation,
      viewBox: viewport.viewBox.slice(), destroy };
  } catch (error) {
    destroy();
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/**
 * spec.rect 使用 PDF 左下原点坐标。side 是最长边的输出像素数。
 * 仅成功后挂载 Canvas，返回值的尺寸为裁剪、旋转后的 PDF 点数，viewport 仍对应完整页面。
 */
export async function renderPdf(parent, spec, host, { signal, side = 1600 } = {}) {
  signal?.throwIfAborted();
  if (spec?.type !== 'pdf' || typeof spec.file !== 'string' || !spec.file) {
    throw new Error('请选择本地 PDF 附件');
  }
  // Obsidian 可在库内安全解析相对于当前画布的路径。浏览器只接受显式提供的附件键。
  const file = host.pdfPath ? host.pdfPath(spec.file)
    : safeName(spec.file.replaceAll('\\', '/').replace(/^\.\//, ''));
  if (typeof file !== 'string' || !/\.pdf$/i.test(file)) throw new Error('无法定位 PDF 附件');
  const { page = 1, rect } = spec;
  if (!Number.isSafeInteger(page) || page < 1) throw new RangeError('PDF 页码必须为正整数');
  if (rect != null && (!Array.isArray(rect) || rect.length !== 4 || !Array.from(rect).every(Number.isFinite))) {
    throw new RangeError('无效的 PDF 裁剪范围');
  }
  if (!(Number.isFinite(side) && side > 0)) throw new RangeError('无效的 PDF 输出尺寸');
  let cache = hosts.get(host);
  if (!cache) {
    cache = { docs: new Map(), waiting: new Set(), active: 0, abort: new AbortController() };
    hosts.set(host, cache);
  }
  const request = signal ? AbortSignal.any([signal, cache.abort.signal]) : cache.abort.signal;
  // 将同时读文件、启动工作线程和绘制页面的数量一并限制，排队期间也响应取消。
  await reserve(cache, request);
  let doc, proxy;
  try {
    request.throwIfAborted();
    doc = acquire(cache, host, file, parent.ownerDocument);
    const active = AbortSignal.any([request, doc.abort.signal]);
    const pdf = await abortable(doc.promise, active);
    if (page > pdf.numPages) {
      throw Object.assign(new RangeError('PDF 仅有 ' + pdf.numPages + ' 页'), { pageCount: pdf.numPages });
    }
    proxy = await abortable(pdf.getPage(page), active);
    active.throwIfAborted();
    return await draw(parent, proxy, rect, pdf, side, active);
  } finally {
    proxy?.cleanup();
    if (doc) release(cache, file, doc);
    const next = cache.waiting.values().next().value;
    if (next) next();
    else cache.active--;
  }
}
