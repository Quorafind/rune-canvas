import { tr } from "./context.js";

const IMAGE_TYPES = new Map([
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
  ["gif", "image/gif"], ["webp", "image/webp"], ["svg", "image/svg+xml"],
  ["avif", "image/avif"], ["bmp", "image/bmp"],
]);
const MIME_BY_EXT = new Map([
  ...IMAGE_TYPES,
  ["pdf", "application/pdf"],
  ["md", "text/markdown"], ["markdown", "text/markdown"],
  ["canvas", "application/json"], ["excalidraw", "application/json"],
  ["mp4", "video/mp4"], ["webm", "video/webm"], ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["m4a", "audio/mp4"],
  ["ogg", "audio/ogg"], ["opus", "audio/opus"], ["flac", "audio/flac"],
]);
const MEDIA = new Set([
  ...IMAGE_TYPES.keys(), "ico", "apng", "tif", "tiff",
  "mp4", "mov", "m4v", "webm", "mkv", "ogv", "avi", "mpg", "mpeg",
  "mp3", "wav", "m4a", "ogg", "opus", "weba", "aac", "flac", "oga", "aif", "aiff",
]);
export const DRAWING_MD = "excalidraw.md";
const FORMATS = new Set(["canvas", "excalidraw", DRAWING_MD]);
const SYSTEM_DOT_DIRS = /^\.(?:obsidian|morz|git|svn|hg|trash|ds_store)$/i;

export const drawingName = (path) => typeof path === "string" && /\.excalidraw\.md$/i.test(path);
export const boardStem = (path) => String(path || "").replace(/\.(?:canvas|excalidraw(?:\.md)?|md)$/i, "");
export const extension = (path) => /\.([a-z0-9]+)$/i.exec(String(path || ""))?.[1].toLowerCase() ?? "";
export const isNotePath = (path) => typeof path === "string" && /\.(?:md|markdown)$/i.test(path) && !drawingName(path);
export const isPdfPath = (path) => typeof path === "string" && /\.pdf$/i.test(path);
export const assetKey = (ref) => String(ref || "").replaceAll("\\", "/").replace(/^\.\//, "");
export const directory = (path = "") => {
  const normalized = String(path || "").replaceAll("\\", "/");
  return normalized.slice(0, normalized.lastIndexOf("/") + 1);
};
export const baseName = (path = "") => {
  const normalized = String(path || "").replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
};
const stripBom = (text) => String(text ?? "").replace(/^\uFEFF/, "");
const withBom = (text, previous) => previous?.startsWith("\uFEFF") ? "\uFEFF" + text : text;

export function normalizePath(input) {
  return String(input ?? "")
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

export function boardFormat(path) {
  if (typeof path !== "string" || !path) return null;
  if (drawingName(path)) return DRAWING_MD;
  const ext = extension(path);
  return FORMATS.has(ext) ? ext : null;
}

export const isBoardPath = (path) => Boolean(boardFormat(path));
export const isAttachmentPath = (path) =>
  typeof path === "string" && (MEDIA.has(extension(path)) || isNotePath(path) || isPdfPath(path) || /\.(?:canvas|draw\.json)$/i.test(path));
export const canInsertPath = (path) =>
  typeof path === "string" && (!isBoardPath(path) || /\.canvas$/i.test(path)) && isAttachmentPath(path);

export function dragItemKind(path) {
  if (isNotePath(path)) return "note";
  if (IMAGE_TYPES.has(extension(path))) return "image";
  return "file";
}

export function arrayBufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const chunks = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(""));
}

export function base64ToArrayBuffer(base64) {
  const binary = atob(String(base64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function checkPdf(bytes, ctx) {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024));
  if (!String.fromCharCode(...head).includes("%PDF-")) {
    throw new Error(tr(ctx, "vault.invalidPdf", "Invalid PDF header", "未识别到 PDF 文件头"));
  }
  return bytes;
}

export function safePath(input, { allowDotDir = false, ctx = null } = {}) {
  if (typeof input !== "string" || !input || /[:*?"<>|]/.test(input) ||
      Array.from(input).some((ch) => ch.charCodeAt(0) < 32)) {
    throw new Error(tr(ctx, "vault.invalidPath", "Please enter a valid relative vault path", "请输入库内相对路径"));
  }
  const path = input.replaceAll("\\", "/");
  const reserved = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
  if (path.split("/").some((part) => {
    if (!part || part === "." || part === ".." || /[. ]$/.test(part) || reserved.test(part)) return true;
    if (part.startsWith(".")) return !allowDotDir || SYSTEM_DOT_DIRS.test(part);
    return false;
  })) {
    throw new Error(tr(ctx, "vault.unsafePath", "Absolute paths, system hidden folders, and '..' are not allowed", "无法使用绝对路径、隐藏目录或上级目录"));
  }
  return normalizePath(path);
}

export async function listVaultFiles(ctx) {
  const byPath = new Map();
  const add = (items) => {
    for (const item of items ?? []) {
      if (!item || typeof item.path !== "string" || !item.path) continue;
      if (!byPath.has(item.path)) byPath.set(item.path, item);
    }
  };
  try {
    add(await ctx.vault.list?.());
  } catch { /* list 不可用时继续读附件 */ }
  try {
    add(await ctx.vault.attachments?.());
  } catch { /* attachments 不可用时忽略 */ }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export async function resolveVaultLink(ctx, ref, source = "") {
  if (typeof ref !== "string" || !ref.trim()) return null;
  let cleaned = ref.trim();
  const wiki = /^!?\[\[(.+?)\]\]$/.exec(cleaned);
  const md = /^!?\[.*\]\((.+)\)$/.exec(cleaned);
  if (wiki) cleaned = wiki[1].split("|")[0];
  else if (md) {
    try { cleaned = decodeURIComponent(md[1]); } catch { cleaned = md[1]; }
  }
  cleaned = cleaned.split("#")[0].trim();
  if (!cleaned) return null;

  if (typeof ctx?.vault?.resolveLink === "function") {
    try {
      const resolved = await ctx.vault.resolveLink(cleaned, { source });
      if (typeof resolved === "string" && resolved) {
        return safePath(resolved, { allowDotDir: true, ctx });
      }
    } catch { /* 解析失败时退回路径探测 */ }
  }

  try {
    const normalized = cleaned.replaceAll("\\", "/");
    let candidate = null;
    if (/^\.\.?\//.test(normalized)) {
      const parts = directory(source).split("/").filter(Boolean);
      for (const part of normalized.split("/")) {
        if (part === ".") continue;
        if (part === "..") {
          if (!parts.length) return null;
          parts.pop();
        } else {
          parts.push(safePath(part, { allowDotDir: true, ctx }));
        }
      }
      candidate = safePath(parts.join("/"), { allowDotDir: true, ctx });
    } else {
      candidate = safePath(normalized, { allowDotDir: true, ctx });
    }
    if (!candidate) return null;
    if (await ctx.vault.exists?.(candidate)) return candidate;
    if (!extension(candidate) && await ctx.vault.exists?.(candidate + ".md")) return candidate + ".md";
    const local = directory(source) + candidate;
    if (local !== candidate && await ctx.vault.exists?.(local)) return local;
  } catch {
    return null;
  }
  return null;
}

export async function validateNewPath(ctx, input, format) {
  if (!FORMATS.has(format)) {
    throw new Error(tr(ctx, "vault.unknownFormat", "Unknown canvas format", "未知画布格式"));
  }
  const stem = boardStem(String(input || "").trim());
  const path = safePath(`${stem}.${format}`, { allowDotDir: true, ctx });
  if (await ctx.vault.exists?.(path)) {
    throw new Error(tr(ctx, "vault.fileExists", `${path} already exists`, `${path} 已存在，请换一个文件名`));
  }
  return path;
}

function unpackBrowser(input, assets, ctx) {
  if (typeof input === "string" && !input.includes('"runeBrowser"')) return input;
  const payload = typeof input === "string" ? JSON.parse(input) : input;
  if (payload?.runeBrowser?.version !== 1) return payload;
  const files = payload.runeBrowser.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) {
    throw new Error(tr(ctx, "vault.invalidWebAssets", "Invalid embedded Web assets", "无效的 Web 附件"));
  }
  let remaining = 96 * 1024 * 1024;
  for (const [name, uri] of Object.entries(files)) {
    const path = safePath(assetKey(name), { ctx });
    const match = typeof uri === "string" && /^data:([a-z0-9/+.~-]+);base64,/i.exec(uri);
    if (!match || !isAttachmentPath(path) || assets.has(path)) {
      throw new Error(tr(ctx, "vault.invalidWebAsset", `Invalid embedded asset: ${name}`, `无效的 Web 附件 ${name}`));
    }
    const mime = match[1].toLowerCase();
    const data = uri.slice(match[0].length);
    const size = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if ((remaining -= size) < 0) {
      throw new Error(tr(ctx, "vault.assetLimit", "Embedded Web assets exceed 96 MiB", "Web 内嵌附件合计超过 96 MiB"));
    }
    if (isNotePath(path) || /\.(?:canvas|draw\.json)$/i.test(path)) {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      assets.set(path, { raw: decoder.decode(base64ToArrayBuffer(data)) });
    } else if (isPdfPath(path)) {
      if (!["application/pdf", "application/octet-stream"].includes(mime)) {
        throw new Error(tr(ctx, "vault.invalidPdfMime", `Embedded PDF MIME mismatch: ${name}`, `内嵌 PDF 类型与扩展名不符 ${name}`));
      }
      assets.set(path, { uri: `data:application/pdf;base64,${data}` });
    } else {
      if (!/^(image|audio|video)\//.test(mime) && mime !== "application/octet-stream") {
        throw new Error(tr(ctx, "vault.unsupportedMime", `Unsupported media type: ${mime}`, `不支持的 Web 媒体类型 ${mime}`));
      }
      const expected = IMAGE_TYPES.get(extension(path));
      if (expected && mime !== expected && mime !== "application/octet-stream") {
        throw new Error(tr(ctx, "vault.invalidImgMime", `Embedded image MIME mismatch: ${name}`, `内嵌图片与扩展名不符 ${name}`));
      }
      assets.set(path, { uri: expected ? `data:${expected};base64,${data}` : uri });
    }
  }
  delete payload.runeBrowser;
  return payload;
}

function saveError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function conflict(ctx, path, code = "FILE_CONFLICT") {
  return saveError(
    code,
    tr(
      ctx,
      "vault.conflict",
      `${path} was modified, moved, or deleted outside this view. Save aborted to protect your data.`,
      `${path} 已被修改、移动或删除。为保护原件，未覆盖此文件。`
    ),
    { path }
  );
}

/**
 * Morz 端画布文档句柄，基于 ctx.vault.* 实现三格式读写、冲突保护、附件提取与关联笔记同步。
 */
export class MorzVaultDocument {
  constructor(ctx, core, format = "canvas") {
    this.ctx = ctx;
    this.vault = ctx.vault;
    this.core = core;
    this.format = FORMATS.has(format) ? format : "canvas";
    this.source = null;
    this.notes = new Map();
    this.embedded = new Map();
    this.links = new Map();
    this.relocated = new Map();
    this.preview = null;
  }

  get info() {
    const fallbackTitle = tr(this.ctx, "doc.untitled", "Untitled", "未命名") + "." + this.format;
    return {
      title: this.source ? baseName(this.source.path) : fallbackTitle,
      format: this.format,
    };
  }

  async read(inputPath) {
    const path = safePath(inputPath, { allowDotDir: true, ctx: this.ctx });
    const format = boardFormat(path);
    if (!format) {
      throw new Error(tr(this.ctx, "vault.unsupportedBoard", "Unsupported board format", "请选择 JSON Canvas 或 Excalidraw 画布"));
    }
    if (typeof this.vault.exists === "function" && !(await this.vault.exists(path))) {
      throw conflict(this.ctx, path, "FILE_DELETED");
    }
    const raw = await this.vault.read(path);
    const assets = new Map();
    let parsed;
    if (format === DRAWING_MD) {
      const source = stripBom(raw);
      if (!source.trim()) {
        parsed = { nodes: [], edges: [] };
      } else {
        if (!drawingName(path) && !this.core.isExcalidrawMarkdown(source)) {
          throw new Error(tr(this.ctx, "vault.noExcalidrawSection", "No Excalidraw drawing data found", "未找到可识别的 Excalidraw 绘图区域"));
        }
        parsed = unpackBrowser(await this.core.fromExcalidrawMarkdownAsync(source), assets, this.ctx);
      }
    } else {
      const input = !raw.trim()
        ? { nodes: [], edges: [] }
        : unpackBrowser(stripBom(raw), assets, this.ctx);
      parsed = format === "canvas" || !raw.trim()
        ? this.core.parseCanvas(input)
        : this.core.fromExcalidraw(input);
    }

    const editable = this.core.removeSvgProxy(parsed);
    const images = Object.entries(this.core.embeddedImages(editable));
    for (const [ref, uri] of images) {
      assets.set(safePath(assetKey(ref), { allowDotDir: true, ctx: this.ctx }), { uri });
    }
    const board = images.length ? this.core.stripEmbeddedImages(editable) : editable;
    this.source = { path, raw };
    this.format = format;
    this.embedded = assets;
    this.notes.clear();
    this.relocated.clear();
    this.links.clear();

    const refs = new Set(format === DRAWING_MD || board.runeExcalidrawMd
      ? Object.values(this.core.excalidrawMarkdownReferences(board))
      : []);
    for (const node of board.nodes ?? []) {
      if (["file", "draw"].includes(node.type) && typeof node.file === "string") refs.add(node.file);
      if (node.type === "group" && typeof node.background === "string") refs.add(node.background);
    }
    for (const ref of refs) {
      if (!ref || assets.has(assetKey(ref))) continue;
      const target = await resolveVaultLink(this.ctx, ref, path);
      if (target && (!isPdfPath(ref) || isPdfPath(target))) {
        this.links.set(ref, target);
      }
    }
    this.preview = parsed.nodes?.find((node) =>
      node.runeInkProxy && node.id.startsWith("rune-ink-preview")
    )?.file ?? null;
    return { board, ...this.info };
  }

  onRename(oldPath, newPath) {
    let nextPath;
    try {
      nextPath = safePath(newPath, { allowDotDir: true, ctx: this.ctx });
    } catch {
      return false;
    }
    let affected = false;
    if (this.source?.path === oldPath) {
      this.source.path = nextPath;
      affected = true;
    }
    if (oldPath && this.notes.has(oldPath)) {
      const entry = this.notes.get(oldPath);
      this.notes.delete(oldPath);
      this.notes.set(nextPath, Promise.resolve(entry).then((snap) =>
        snap ? { ...snap, path: nextPath } : snap
      ));
      affected = true;
    }
    for (const [ref, target] of this.links) {
      if (target === oldPath) {
        this.links.set(ref, nextPath);
        affected = true;
      }
    }
    for (const [ref, target] of this.relocated) {
      if (target === oldPath) {
        this.relocated.set(ref, nextPath);
        affected = true;
      }
    }
    if (this.preview === oldPath) this.preview = nextPath;
    return affected;
  }

  async pathFor(ref) {
    if (typeof ref !== "string" || !ref) {
      throw new Error(tr(this.ctx, "vault.missingRef", "Missing file reference", "缺少文件引用"));
    }
    if (/\.canvas$/i.test(ref) && this.embedded.has(assetKey(ref)) && !this.relocated.has(ref)) {
      throw new Error(tr(this.ctx, "vault.saveNestedFirst", "Please save the canvas to the vault before opening embedded canvases", "请先将画布和附件另存到库内，再打开此嵌入"));
    }
    if (this.relocated.has(ref)) {
      const target = this.relocated.get(ref);
      if (await this.vault.exists?.(target)) return target;
      throw conflict(this.ctx, target, "FILE_DELETED");
    }
    const known = this.links.get(ref);
    if (known) {
      if (await this.vault.exists?.(known)) return known;
      throw conflict(this.ctx, known, "FILE_DELETED");
    }
    const resolved = await resolveVaultLink(this.ctx, ref, this.source?.path ?? "");
    if (resolved) return resolved;
    throw new Error(tr(this.ctx, "vault.notFound", `File not found in vault: ${ref}`, `库内未找到 ${ref}`));
  }

  async resolve(ref) {
    if (isPdfPath(ref)) {
      throw new Error(tr(this.ctx, "vault.usePdfRenderer", "Use PDF renderer for PDF files", "请通过 PDF 页面渲染器读取文档"));
    }
    const embedded = this.embedded.get(assetKey(ref));
    if (embedded) {
      if (!embedded.uri) {
        throw new Error(tr(this.ctx, "vault.noteNotMedia", "Notes cannot be loaded as media", "笔记不能作为媒体加载"));
      }
      return embedded.uri;
    }
    const path = await this.pathFor(ref);
    if (!MEDIA.has(extension(path))) {
      throw new Error(tr(this.ctx, "vault.unsupportedMedia", "Unsupported media type", "不支持的媒体类型"));
    }
    if (typeof this.vault.resourceUrl === "function") {
      const url = await this.vault.resourceUrl(path);
      if (url) return url;
    }
    const blob = await this.vault.readBlob(path);
    const bytes = await blob.arrayBuffer();
    const mime = blob.type || MIME_BY_EXT.get(extension(path)) || "application/octet-stream";
    return `data:${mime};base64,${arrayBufferToBase64(bytes)}`;
  }

  pdfCacheKey(reference) {
    if (typeof reference !== "string" || /[\r\n]/.test(reference)) {
      throw new Error(tr(this.ctx, "vault.invalidPdfRef", "Invalid PDF reference", "无效的 PDF 引用"));
    }
    const wiki = /^!?\[\[([^\]]+)\]\]$/.exec(reference.trim());
    const ref = (wiki ? wiki[1].split("|")[0] : reference).split("#")[0].trim();
    if (!isPdfPath(ref)) {
      throw new Error(tr(this.ctx, "vault.onlyPdf", "Only PDF files are allowed here", "此接口只允许读取 PDF"));
    }
    if (this.relocated.has(ref)) return this.relocated.get(ref);
    if (this.links.has(ref)) return this.links.get(ref);
    return safePath(assetKey(ref), { allowDotDir: true, ctx: this.ctx });
  }

  async readBinary(reference) {
    const clean = this.pdfCacheKey(reference);
    const embedded = this.embedded.get(assetKey(clean));
    if (embedded) {
      if (!embedded.uri?.startsWith("data:application/pdf;base64,")) {
        throw new Error(tr(this.ctx, "vault.invalidEmbeddedPdf", "Invalid embedded PDF", "内嵌 PDF 无效"));
      }
      return checkPdf(base64ToArrayBuffer(embedded.uri.slice(embedded.uri.indexOf(",") + 1)), this.ctx);
    }
    const path = (await this.vault.exists?.(clean)) ? clean : await this.pathFor(clean);
    if (!isPdfPath(path)) {
      throw new Error(tr(this.ctx, "vault.onlyPdf", "Only PDF files are allowed here", "只能打开库内 PDF 文件"));
    }
    const blob = await this.vault.readBlob(path);
    if (!blob) throw conflict(this.ctx, path, "FILE_DELETED");
    const bytes = await blob.arrayBuffer();
    return checkPdf(bytes, this.ctx);
  }

  async readText(ref) {
    if (/\.draw\.json$/i.test(ref)) {
      const embedded = this.embedded.get(assetKey(ref));
      if (embedded) return embedded.raw;
      const path = await this.pathFor(ref);
      const stat = await this.vault.stat?.(path);
      if (stat && stat.size > 16 * 1024 * 1024) {
        throw new Error(tr(this.ctx, "vault.drawingTooLarge", "Drawing file is too large", "无效或过大的笔迹文件"));
      }
      return this.vault.read(path);
    }
    if (!isNotePath(ref)) {
      throw new Error(tr(this.ctx, "vault.onlyMarkdown", "Only Markdown notes can be read", "只允许读取 Markdown 笔记"));
    }
    const embedded = this.embedded.get(assetKey(ref));
    if (embedded) return stripBom(embedded.raw);
    const path = await this.pathFor(ref);
    if (isBoardPath(path)) {
      throw new Error(tr(this.ctx, "vault.openDrawingSeparately", "Open Excalidraw drawings separately", "请将 Excalidraw 绘图单独打开"));
    }
    if (!this.notes.has(path)) {
      const pending = this.vault.read(path).then((raw) => ({ path, raw }));
      this.notes.set(path, pending);
      pending.catch(() => this.notes.delete(path));
    }
    const snapshot = await this.notes.get(path);
    return stripBom(snapshot.raw);
  }

  async check(snapshot, conflictCode = "FILE_CONFLICT") {
    if (typeof this.vault.exists === "function" && !(await this.vault.exists(snapshot.path))) {
      throw conflict(this.ctx, snapshot.path, conflictCode === "NOTE_CONFLICT" ? "NOTE_CONFLICT" : "FILE_DELETED");
    }
    if (await this.vault.read(snapshot.path) !== snapshot.raw) {
      throw conflict(this.ctx, snapshot.path, conflictCode);
    }
  }

  async replace(snapshot, next, { force = false, conflictCode = "FILE_CONFLICT" } = {}) {
    const { path, raw } = snapshot;
    const exists = typeof this.vault.exists === "function" ? await this.vault.exists(path) : true;
    if (!exists) {
      if (!force) throw conflict(this.ctx, path, conflictCode === "NOTE_CONFLICT" ? "NOTE_CONFLICT" : "FILE_DELETED");
      const dir = directory(path).replace(/\/$/, "");
      if (dir && typeof this.vault.mkdir === "function") {
        await this.vault.mkdir(dir).catch(() => {});
      }
      await this.vault.create(path, next);
      snapshot.raw = next;
      return;
    }
    if (typeof this.vault.process === "function") {
      snapshot.raw = await this.vault.process(path, (current) => {
        if (!force && current !== raw) {
          throw conflict(this.ctx, path, conflictCode);
        }
        return next;
      });
      return;
    }
    if (!force && await this.vault.read(path) !== raw) {
      throw conflict(this.ctx, path, conflictCode);
    }
    await this.vault.write(path, next);
    snapshot.raw = next;
  }

  async prepareNotes(drafts, options = {}) {
    const { forceOverwriteNotes = false, skipConflictingNotes = false } = options;
    const changes = new Map();
    const skipped = [];
    for (const [ref, text] of Object.entries(drafts)) {
      if (!isNotePath(ref) || typeof text !== "string") {
        if (skipConflictingNotes) { skipped.push(ref); continue; }
        throw conflict(this.ctx, ref, "NOTE_CONFLICT");
      }
      let before = this.embedded.get(assetKey(ref));
      if (!before) {
        let path;
        try {
          path = await this.pathFor(ref);
        } catch (error) {
          if (skipConflictingNotes) { skipped.push(ref); continue; }
          throw saveError("NOTE_CONFLICT", error?.message || `无法定位关联笔记 ${ref}`, { path: ref });
        }
        if (isBoardPath(path)) {
          throw new Error(tr(this.ctx, "vault.cannotWriteBoardAsNote", "Cannot write canvas as a plain note", "不能将画布作为普通笔记写回"));
        }
        before = await this.notes.get(path);
        if (!before) {
          if (forceOverwriteNotes) {
            const raw = await this.vault.read(path);
            before = { path, raw };
            this.notes.set(path, Promise.resolve(before));
          } else if (skipConflictingNotes) {
            skipped.push(ref);
            continue;
          } else {
            throw conflict(this.ctx, ref, "NOTE_CONFLICT");
          }
        }
      }
      const next = withBom(text, before.raw);
      if (changes.has(before) && changes.get(before) !== next) {
        if (skipConflictingNotes) { skipped.push(ref); continue; }
        throw conflict(this.ctx, ref, "NOTE_CONFLICT");
      }
      changes.set(before, next);
    }
    for (const [before, next] of [...changes]) {
      if (before.raw === next) {
        changes.delete(before);
      } else if (before.path && !forceOverwriteNotes) {
        try {
          await this.check(before, "NOTE_CONFLICT");
        } catch (error) {
          if (skipConflictingNotes) {
            changes.delete(before);
            skipped.push(before.path);
          } else {
            throw error;
          }
        }
      }
    }
    return { changes, skipped };
  }

  async writeText(ref, text) {
    if (this.embedded.has(assetKey(ref))) {
      throw new Error(tr(this.ctx, "vault.saveEmbeddedNote", "Save the canvas to persist embedded notes", "请随画布一起保存内嵌笔记"));
    }
    const { changes } = await this.prepareNotes({ [ref]: text });
    for (const [before, next] of changes) {
      await this.replace(before, next, { conflictCode: "NOTE_CONFLICT" });
    }
  }

  async attach(name, source, bytes) {
    const cleanName = baseName(name);
    if (!cleanName || /[/\\]/.test(cleanName) || !isAttachmentPath(cleanName)) {
      throw new Error(tr(this.ctx, "vault.cannotImport", `Cannot import ${name}`, `无法导入 ${name}`));
    }
    const safeName = safePath(cleanName, { ctx: this.ctx });
    if (isPdfPath(safeName)) checkPdf(bytes, this.ctx);
    const folder = directory(source).replace(/\/$/, "");
    let targetPath;
    if (typeof this.vault.uniquePath === "function") {
      targetPath = safePath(await this.vault.uniquePath(folder, safeName), { allowDotDir: true, ctx: this.ctx });
    } else {
      const prefix = folder ? folder + "/" : "";
      const ext = extension(safeName);
      const stem = ext ? safeName.slice(0, -(ext.length + 1)) : safeName;
      targetPath = prefix + safeName;
      for (let i = 2; await this.vault.exists?.(targetPath); i++) {
        targetPath = `${prefix}${stem} ${i}${ext ? "." + ext : ""}`;
      }
    }
    const mime = MIME_BY_EXT.get(extension(targetPath)) || "application/octet-stream";
    if (isNotePath(targetPath) || /\.(?:svg|draw\.json|canvas)$/i.test(targetPath)) {
      const text = new TextDecoder("utf-8").decode(bytes);
      await this.vault.create(targetPath, text);
      return targetPath;
    }
    const info = await this.vault.writeBlob(targetPath, new Blob([bytes], { type: mime }));
    return info?.path || targetPath;
  }

  async importFiles(files, report) {
    const results = [];
    for (const entry of files) {
      try {
        if (entry?.isDirectory) {
          throw new Error(tr(this.ctx, "vault.folderNotSupported", `Folders cannot be dropped directly: ${entry?.name || ""}`, `暂不支持直接拖入文件夹：${entry?.name || ""}`));
        }
        const name = entry?.name || (typeof entry?.path === "string" ? baseName(entry.path) : "");
        if (!isAttachmentPath(name)) {
          throw new Error(tr(this.ctx, "vault.unsupportedAttachment", `Unsupported attachment: ${name}`, `不支持的附件 ${name}`));
        }
        let buffer;
        if (typeof entry.file === "function") {
          buffer = await (await entry.file()).arrayBuffer();
        } else if (typeof entry.read === "function") {
          buffer = await (await entry.read()).arrayBuffer();
        } else if (typeof entry.arrayBuffer === "function") {
          buffer = await entry.arrayBuffer();
        } else {
          throw new Error(tr(this.ctx, "vault.unreadableFile", `Unable to read file: ${name}`, `无法读取文件 ${name}`));
        }
        const path = await this.attach(name, this.source?.path, buffer);
        results.push({ file: path });
      } catch (error) {
        if (!report || files.length === 1) throw error;
        report(error);
      }
    }
    return results;
  }

  async excalidrawJson(board) {
    const images = Object.create(null);
    const missingImages = [];
    const refs = new Set((board.nodes ?? []).map((node) =>
      node.type === "file" ? node.file : node.type === "group" ? node.background : null
    ));
    const maxBytes = 32 * 1024 * 1024;
    let remaining = 4 * maxBytes;
    for (const ref of refs) {
      if (!ref) continue;
      const type = IMAGE_TYPES.get(extension(ref));
      if (!type) continue;
      if (this.embedded.has(assetKey(ref))) {
        images[ref] = await this.resolve(ref);
      } else {
        let path;
        try {
          path = await this.pathFor(ref);
        } catch {
          missingImages.push(ref);
          continue;
        }
        const blob = await this.vault.readBlob(path);
        if (!blob) {
          missingImages.push(ref);
          continue;
        }
        remaining -= blob.size;
        if (blob.size > maxBytes || remaining < 0) {
          throw saveError("SIZE_LIMIT", tr(this.ctx, "vault.imgSizeLimit", "Embedded images exceed 32 MiB per file or 128 MiB total", "内嵌图片超过单张 32 MiB 或合计 128 MiB 限制"));
        }
        const bytes = await blob.arrayBuffer();
        images[ref] = `data:${type};base64,${arrayBufferToBase64(bytes)}`;
      }
    }
    return {
      json: JSON.stringify(this.core.toExcalidraw(board, images), null, 2),
      missingImages,
    };
  }

  async extractAttachments(board, target, format, changes, relocated) {
    const moved = directory(target) !== directory(this.source?.path);
    if (!this.embedded.size && !relocated.size && !moved && !this.links.size) return board;
    const copy = structuredClone(board);
    const paths = new Map();
    function relocate(node, key, path) {
      paths.set(node[key], path);
      node[key] = path;
      if (key === "file" && node.runeEmbed?.type === "pdf") node.runeEmbed.file = path;
    }
    for (const node of copy.nodes ?? []) {
      const key = ["file", "draw"].includes(node.type) ? "file" : node.type === "group" ? "background" : null;
      if (!key || !node[key]) continue;
      const ref = node[key];
      const item = this.embedded.get(assetKey(ref));
      if (!item) {
        if ((moved || (format !== DRAWING_MD && this.links.has(ref))) && !relocated.has(ref)) {
          try {
            const resolved = await this.pathFor(ref);
            if (resolved !== ref) relocated.set(ref, resolved);
          } catch { /* 保留原未解析引用 */ }
        }
        if (relocated.has(ref)) relocate(node, key, relocated.get(ref));
        continue;
      }
      if (format === "excalidraw" && IMAGE_TYPES.has(extension(ref))) continue;
      const raw = changes.get(item) ?? item.raw;
      const old = item.attachment;
      const stat = old ? await this.vault.stat?.(old.path) : null;
      if (!old || old.raw !== raw || !stat || (old.mtime && stat.mtime !== old.mtime)) {
        const bytes = item.uri
          ? base64ToArrayBuffer(item.uri.slice(item.uri.indexOf(",") + 1))
          : new TextEncoder().encode(raw).buffer;
        const path = await this.attach(baseName(assetKey(ref)), target, bytes);
        const nextStat = await this.vault.stat?.(path);
        item.attachment = { path, raw, mtime: nextStat?.mtime ?? 0 };
      }
      relocate(node, key, item.attachment.path);
    }
    return paths.size ? this.core.stripEmbeddedImages(copy, Object.fromEntries(paths)) : copy;
  }

  async canvasJson(editable, target) {
    const { svg } = this.core.makeSvg(editable, "preview.svg");
    if (!svg) return this.core.stringifyCanvas(editable);
    let preview = null;
    if (typeof this.preview === "string" && /\.svg$/i.test(this.preview)) {
      try {
        const oldPath = await this.pathFor(this.preview);
        if (await this.vault.read(oldPath) === svg) preview = oldPath;
      } catch { /* 旧预览不存在则新建 */ }
    }
    if (!preview) {
      const stem = baseName(target).replace(/\.canvas$/i, "");
      preview = await this.attach(`${stem}.ink.svg`, target, new TextEncoder().encode(svg).buffer);
    }
    this.preview = preview;
    return this.core.stringifyCanvas(this.core.makeSvg(editable, preview).canvas);
  }

  async save(board, format, target, drafts = {}, options = {}) {
    const {
      forceOverwrite = false,
      skipConflictingNotes = false,
      forceOverwriteNotes = false,
      allowChangedLinks = false,
    } = options;
    if (!target && (!this.source || format !== this.format)) {
      throw new Error(tr(this.ctx, "vault.needSaveAs", "Please choose a target path", "请先选择另存为路径"));
    }
    const path = target ? await validateNewPath(this.ctx, target, format) : this.source.path;
    if (!target && !forceOverwrite) await this.check(this.source, "FILE_CONFLICT");

    const refs = new Set((board.nodes ?? []).map((node) =>
      node.type === "file" ? node.file : node.type === "group" ? node.background : null
    ));
    const sourcePath = this.source?.path ?? path;
    for (const [ref, knownPath] of [...this.links]) {
      if (!refs.has(ref) && !Object.hasOwn(drafts, ref)) continue;
      const resolved = await resolveVaultLink(this.ctx, ref, sourcePath);
      const exists = typeof this.vault.exists === "function" ? await this.vault.exists(knownPath) : true;
      if (!exists || (!this.relocated.has(ref) && resolved && resolved !== knownPath)) {
        if (allowChangedLinks || forceOverwrite) {
          if (resolved) this.links.set(ref, resolved);
          else this.links.delete(ref);
        } else {
          throw saveError("LINK_CHANGED", tr(this.ctx, "vault.linkChanged", `Embedded link target changed: ${ref}`, `嵌入引用 ${ref} 的目标已变化，请重新打开画布核对`), { path: ref });
        }
      }
    }

    const { changes, skipped } = await this.prepareNotes(drafts, { forceOverwriteNotes, skipConflictingNotes });
    const relocated = new Map(this.relocated);
    const copy = await this.extractAttachments(board, path, format, changes, relocated);

    let data;
    let missingImages = [];
    if (format === DRAWING_MD) {
      data = await this.core.toExcalidrawMarkdownAsync(copy);
    } else if (format === "canvas") {
      data = await this.canvasJson(copy, path);
    } else {
      const exported = await this.excalidrawJson(copy);
      data = exported.json;
      missingImages = exported.missingImages;
    }

    for (const [before, next] of changes) {
      if (before.path) {
        await this.replace(before, next, { force: forceOverwriteNotes, conflictCode: "NOTE_CONFLICT" });
      }
    }

    if (target) {
      const dir = directory(path).replace(/\/$/, "");
      if (dir && typeof this.vault.mkdir === "function") {
        await this.vault.mkdir(dir).catch(() => {});
      }
      await this.vault.create(path, data);
      this.source = { path, raw: data };
    } else {
      await this.replace(this.source, withBom(data, this.source.raw), {
        force: forceOverwrite,
        conflictCode: "FILE_CONFLICT",
      });
    }

    for (const [before, next] of changes) {
      if (!before.path) before.raw = next;
    }
    this.relocated = relocated;
    this.format = format;
    const warnings = [];
    if (skipped.length) {
      warnings.push(tr(this.ctx, "vault.skippedNotes", `Skipped conflicting notes: ${skipped.join(", ")}`, `已跳过冲突的关联笔记：${skipped.join("、")}`));
    }
    if (missingImages.length) {
      warnings.push(tr(this.ctx, "vault.missingImages", `Missing images skipped: ${missingImages.join(", ")}`, `以下图片未在库中找到，已跳过内嵌：${missingImages.join("、")}`));
    }
    return warnings.length ? { ...this.info, warnings } : this.info;
  }
}
