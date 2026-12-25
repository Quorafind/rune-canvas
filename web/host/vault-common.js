// Obsidian 与 Morz 共享的库路径校验、媒体类型表、PDF 文件头校验与 runeBrowser 载荷解包工具。

export const IMAGE_TYPES = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['svg', 'image/svg+xml'],
  ['avif', 'image/avif'], ['bmp', 'image/bmp'],
])

export const MEDIA_EXTENSIONS = new Set([
  ...IMAGE_TYPES.keys(), 'ico', 'apng', 'tif', 'tiff',
  'mp4', 'mov', 'm4v', 'webm', 'mkv', 'ogv', 'avi', 'mpg', 'mpeg',
  'mp3', 'wav', 'm4a', 'ogg', 'opus', 'weba', 'aac', 'flac', 'oga', 'aif', 'aiff',
])

export const DRAWING_MD = 'excalidraw.md'
export const BOARD_FORMATS = new Set(['canvas', 'excalidraw', DRAWING_MD])
export const SYSTEM_DOT_DIRS = /^\.(?:obsidian|morz|git|svn|hg|trash|ds_store)$/i
const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i

export const isDrawingName = path => typeof path === 'string' && /\.excalidraw\.md$/i.test(path)
export const boardStem = path => String(path || '').replace(/\.(?:canvas|excalidraw(?:\.md)?|md)$/i, '')
export const pathExtension = path => /\.([a-z0-9]+)$/i.exec(String(path || ''))?.[1].toLowerCase() ?? ''
export const isMarkdownNotePath = path => typeof path === 'string' && /\.(?:md|markdown)$/i.test(path) && !isDrawingName(path)
export const isPdfFilePath = path => typeof path === 'string' && /\.pdf$/i.test(path)
export function classifyInsertablePath(path) {
  if (isMarkdownNotePath(path)) return 'note'
  if (IMAGE_TYPES.has(pathExtension(path))) return 'image'
  return 'other'
}
export const assetKey = ref => String(ref || '').replaceAll('\\', '/').replace(/^\.\//, '')
export const stripBom = text => String(text ?? '').replace(/^\uFEFF/, '')
export const withBom = (text, previous) => (previous?.startsWith('\uFEFF') ? '\uFEFF' + text : text)

export function normalizeVaultPath(input) {
  return String(input ?? '')
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

export function validateRelativeVaultPath(input, {
  allowDotDir = false,
  normalize = normalizeVaultPath,
  invalidMessage = '请输入库内相对路径',
  unsafeMessage = '无法使用绝对路径、隐藏目录或上级目录',
} = {}) {
  if (typeof input !== 'string' || !input || /[:*?"<>|]/.test(input) ||
      Array.from(input).some(ch => ch.charCodeAt(0) < 32)) {
    throw new Error(invalidMessage)
  }
  const path = input.replaceAll('\\', '/')
  if (path.split('/').some(part => {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) || RESERVED_NAMES.test(part)) return true
    if (part.startsWith('.')) return !allowDotDir || SYSTEM_DOT_DIRS.test(part)
    return false
  })) {
    throw new Error(unsafeMessage)
  }
  return normalize(path)
}

export function checkPdfHeader(bytes, errorMessage = '未识别到 PDF 文件头') {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024))
  if (!String.fromCharCode(...head).includes('%PDF-')) throw new Error(errorMessage)
  return bytes
}

export function createSaveError(code, message, detail) {
  const error = new Error(message)
  error.code = code
  if (detail !== undefined) error.detail = detail
  return error
}
