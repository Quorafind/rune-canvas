let library, assets, assetsRaw

function readAssets() {
  if (typeof __RUNE_PDF_ASSETS__ === 'undefined') return null
  if (!assets || assetsRaw !== __RUNE_PDF_ASSETS__) {
    assetsRaw = __RUNE_PDF_ASSETS__
    assets = JSON.parse(assetsRaw)
  }
  return assets
}

/** 独立 Web 与 Node 单元测试使用离线打包的 PDF.js 与内置字体/CMap/WASM。 */
export async function loadPdfLibrary() {
  const scope = typeof window !== 'undefined' ? window : null
  const names = ['pdfjsLib', '_pdfjsTestingUtils']
  const before = scope ? names.map(name => Object.getOwnPropertyDescriptor(scope, name)) : []
  try {
    return await import('pdfjs-dist/legacy/build/pdf.mjs')
  } finally {
    if (scope) {
      names.forEach((name, i) => {
        if (before[i]) Object.defineProperty(scope, name, before[i])
        else delete scope[name]
      })
    }
  }
}

export function getPdfLibrary() {
  return (library ??= loadPdfLibrary())
}

// 仅接受当前版本 PDF.js 定义的资源种类。文件名仅查打包清单，不拼接为网络或本机地址。
class BinaryDataFactory {
  async fetch({ kind, filename }) {
    const current = readAssets()
    const folder = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' }[kind]
    const key = folder + '/' + filename
    if (!folder || /[/\\:]/.test(filename) || !Object.hasOwn(current?.files ?? {}, key)) {
      throw new Error('未找到内置 PDF 资源 ' + filename)
    }
    const encoded = current.files[key]
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded)
    return Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
  }
}

export async function openPdfDocument(entry, bytes, ownerDocument) {
  const pdf = await getPdfLibrary()
  entry.abort.signal.throwIfAborted()
  const current = readAssets()
  // 浏览器始终显式传入独立端口，避免 file://、app://、预置 workerSrc 或其他插件影响加载。
  if (current) {
    const url = URL.createObjectURL(new Blob([current.worker], { type: 'text/javascript' }))
    try {
      entry.port = new Worker(url, { type: 'module', name: 'Rune Canvas PDF' })
      entry.port.onerror = () => entry.abort.abort(new Error('PDF 工作线程启动或解码失败'))
      entry.worker = new pdf.PDFWorker({ port: entry.port })
    } finally {
      URL.revokeObjectURL(url)
    }
  } else if (typeof window !== 'undefined' && typeof window.document !== 'undefined') {
    throw new Error('缺少内置 PDF 解码器，请重新构建')
  }
  // 传输给 Worker 的数组会被分离，必须保留浏览器/库侧用于再次保存的原始缓冲区。
  entry.task = pdf.getDocument({
    data: new Uint8Array(bytes).slice(),
    worker: entry.worker,
    ownerDocument,
    BinaryDataFactory,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableWorkerRendering: true,
    enableXfa: false,
    canvasMaxAreaInBytes: 64 * 1024 * 1024,
  })
  const doc = await entry.task.promise
  entry.ready = true
  return doc
}
