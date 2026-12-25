import { TFile, arrayBufferToBase64, base64ToArrayBuffer, normalizePath } from "obsidian";
import {
  BOARD_FORMATS as FORMATS,
  DRAWING_MD,
  IMAGE_TYPES,
  MEDIA_EXTENSIONS as MEDIA,
  assetKey,
  boardStem,
  checkPdfHeader as checkPdf,
  isDrawingName as drawingName,
  isMarkdownNotePath as isNote,
  isPdfFilePath as isPdfPath,
  pathExtension as extension,
  stripBom,
  validateRelativeVaultPath,
  withBom,
} from "../web/host/vault-common.js";

export { DRAWING_MD, boardStem };

// 只去掉已知绘图后缀，保留普通的多段图片名和最终图片格式。
export function cleanImageName(name) {
  const ext = extension(name);
  if (!IMAGE_TYPES.has(ext) && !["ico", "apng", "tif", "tiff"].includes(ext)) return name;
  const end = name.lastIndexOf(".");
  const stem = name.slice(0, end).replace(/(?:\.(?:excalidraw(?:\.md)?|draw\.json)|(?:\.[^.]+)?\.canvas)+$/i, "");
  return stem ? stem + name.slice(end) : name;
}

const isVaultFile = (file) => file instanceof TFile && typeof file.getRealPath !== "function";
const directory = (path = "") => path.slice(0, path.lastIndexOf("/") + 1);
const RESERVED_NOTE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

export function sanitizeNoteStem(raw, fallback = "未命名笔记") {
  const cleaned = Array.from(String(raw ?? "").replace(/[[\]#|/\\:*?"<>]/g, " "))
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join("")
    .replace(/\s+/g, " ")
    .slice(0, 60)
    .replace(/^[. ]+|[. ]+$/g, "");
  if (!cleaned || RESERVED_NOTE_NAME.test(cleaned)) return fallback;
  return cleaned;
}

function normalizeFolderSegments(raw) {
  return String(raw ?? "")
    .replaceAll("\\", "/")
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

// 原版也支持没有双后缀、仅在 YAML 标明 excalidraw-plugin 的 Markdown 文件。
export function boardFormat(file, app) {
  if (!isVaultFile(file)) return null;
  const ext = file.extension.toLowerCase();
  if (ext === "md" && (drawingName(file.path) ||
      app?.metadataCache.getFileCache(file)?.frontmatter?.["excalidraw-plugin"])) return DRAWING_MD;
  return FORMATS.has(ext) ? ext : null;
}

export const isBoard = (file, app) => !!boardFormat(file, app);
export const isPdf = (file) => isVaultFile(file) && isPdfPath(file.path);
export const canInsert = (file, app) => isVaultFile(file) &&
  (!isBoard(file, app) || file.extension.toLowerCase()==="canvas") && isAttachment(file.path);

function isAttachment(path) {
  return MEDIA.has(extension(path)) || isNote(path) || isPdfPath(path) || /\.(base|canvas|draw\.json)$/i.test(path);
}

export function safePath(input, { allowDotDir = false } = {}) {
  return validateRelativeVaultPath(input, { allowDotDir, normalize: normalizePath });
}

// 与 Obsidian 的 [[短链接]] 解析顺序一致，解析前后都限定在当前库内。
// 纯相对路径只允许回退到库根目录，不能交给系统文件 API。
export function vaultLink(app, ref, source) {
  if (typeof ref !== "string" || !ref) return null;
  const { vault, metadataCache } = app;
  try {
    const normalized = ref.replaceAll("\\", "/");
    let file;
    if (/^\.\.?\//.test(normalized)) {
      const parts = directory(source).split("/").filter(Boolean);
      for (const part of normalized.split("/")) {
        if (part === ".") continue;
        if (part === "..") {
          if (!parts.length) return null;
          parts.pop();
        } else parts.push(safePath(part, { allowDotDir: true }));
      }
      const path = safePath(parts.join("/"), { allowDotDir: true });
      file = vault.getFileByPath(path) ?? vault.getFileByPath(path + ".md");
    } else {
      const path = safePath(normalized, { allowDotDir: true });
      file = metadataCache.getFirstLinkpathDest(path, source) ?? vault.getFileByPath(path);
    }
    if (!isVaultFile(file)) return null;
    return vault.getFileByPath(safePath(file.path, { allowDotDir: true })) === file ? file : null;
  } catch {
    return null;
  }
}

export function newPath(vault, input, format) {
  if (!FORMATS.has(format)) throw new Error("未知画布格式");
  const name = boardStem(input.trim());
  const path = safePath(`${name}.${format}`, { allowDotDir: true });
  const folder = directory(path);
  if (folder && !vault.getFolderByPath(folder.slice(0, -1))) {
    throw new Error("请选择库中已有的文件夹");
  }
  if (vault.getAbstractFileByPath(path)) throw new Error(`${path} 已存在，请换一个文件名`);
  return path;
}

// Web 单文件携带的文件名只是映射键。绝不把它解释为可覆盖的库内文件。
function unpackBrowser(input, assets) {
  if (typeof input === "string" && !input.includes('"runeBrowser"')) return input;
  const payload = typeof input === "string" ? JSON.parse(input) : input;
  if (payload?.runeBrowser?.version !== 1) return payload;
  const files = payload.runeBrowser.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error("无效的 Web 附件");
  let remaining = 96 * 1024 * 1024;
  for (const [name, uri] of Object.entries(files)) {
    const path = safePath(assetKey(name));
    const match = typeof uri === "string" && /^data:([a-z0-9/+.~-]+);base64,/i.exec(uri);
    if (!match || !isAttachment(path) || assets.has(path)) throw new Error(`无效的 Web 附件 ${name}`);
    const mime = match[1].toLowerCase();
    const data = uri.slice(match[0].length);
    const size = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if ((remaining -= size) < 0) throw new Error("Web 内嵌附件合计超过 96 MiB");
    if (isNote(path)||/\.(base|canvas|draw\.json)$/i.test(path)) {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      assets.set(path, { raw: decoder.decode(base64ToArrayBuffer(data)) });
    } else if (isPdfPath(path)) {
      if (!["application/pdf", "application/octet-stream"].includes(mime)) {
        throw new Error(`内嵌 PDF 类型与扩展名不符 ${name}`);
      }
      assets.set(path, { uri: `data:application/pdf;base64,${data}` });
    } else {
      if (!/^(image|audio|video)\//.test(mime) && mime !== "application/octet-stream") {
        throw new Error(`不支持的 Web 媒体类型 ${mime}`);
      }
      const expected = IMAGE_TYPES.get(extension(path));
      if (expected && mime !== expected && mime !== "application/octet-stream") {
        throw new Error(`内嵌图片与扩展名不符 ${name}`);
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

function conflict(path, code = "FILE_CONFLICT") {
  return saveError(code, `${path} 已被修改、移动或删除。为保护原件，未覆盖此文件。`, { path });
}

// 一个标签页使用独立的文件快照，关闭和恢复时保留同一基线。
export class VaultDocument {
  constructor(app, core, format = "canvas") {
    this.app = app;
    this.vault = app.vault;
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
    return { title: this.source?.file.name ?? `未命名.${this.format}`, format: this.format };
  }

  async read(file) {
    const format = boardFormat(file, this.app);
    if (!format) throw new Error("请选择 JSON Canvas 或 Excalidraw 画布");
    const path = safePath(file.path, { allowDotDir: true });
    if (this.vault.getFileByPath(path) !== file) throw conflict(path);
    const raw = await this.vault.read(file);
    const assets = new Map();
    let parsed;
    if (format === DRAWING_MD) {
      const source = stripBom(raw);
      if (!source.trim()) {
        // 新建零字节 .excalidraw.md 文件初始化为空画布，保留原字节作为冲突检测基线。
        parsed = { nodes: [], edges: [] };
      } else {
        if (!drawingName(path) && !this.core.isExcalidrawMarkdown(source)) {
          throw new Error("未找到可识别的 Excalidraw 绘图区域");
        }
        parsed = unpackBrowser(await this.core.fromExcalidrawMarkdownAsync(source), assets);
      }
    } else {
      // Obsidian 可能先创建零字节文件，再异步填入空数组。打开期间保留原字节作为冲突检测基线。
      const input = !raw.trim()
        ? { nodes: [], edges: [] } : unpackBrowser(stripBom(raw), assets);
      parsed = format === "canvas" || !raw.trim()
        ? this.core.parseCanvas(input) : this.core.fromExcalidraw(input);
    }
    const editable = this.core.removeSvgProxy(parsed);
    const images = Object.entries(this.core.embeddedImages(editable));
    for (const [ref, uri] of images) assets.set(safePath(assetKey(ref)), { uri });
    // 内嵌图片独立驻留，编辑器的撤销快照里只保留引用。
    const board = images.length ? this.core.stripEmbeddedImages(editable) : editable;
    this.source = { path, file, raw };
    this.format = format;
    this.embedded = assets;
    this.notes.clear();
    this.relocated.clear();
    this.links.clear();
    const refs = new Set(format === DRAWING_MD || board.runeExcalidrawMd
      ? Object.values(this.core.excalidrawMarkdownReferences(board)) : []);
    for (const node of board.nodes ?? []) {
      if (["file","draw"].includes(node.type) && /\.(?:pdf|base|canvas|draw\.json)$/i.test(node.file)) refs.add(node.file);
    }
    for (const ref of refs) {
      if (!ref || assets.has(assetKey(ref))) continue;
      const target = vaultLink(this.app, ref, path);
      if (target && (!isPdfPath(ref) || isPdf(target))) {
        this.links.set(ref, { path: target.path, file: target });
      }
    }
    this.preview = parsed.nodes?.find((node) =>
      node.runeInkProxy && node.id.startsWith("rune-ink-preview")
    )?.file;
    return { board, ...this.info };
  }

  onRename(file, oldPath) {
    let affected = false;
    let nextPath = null;
    try {
      nextPath = safePath(file.path, { allowDotDir: true });
    } catch {
      return false;
    }
    if (this.source?.file === file) {
      this.source.path = nextPath;
      affected = true;
    }
    if (oldPath && this.notes.has(oldPath)) {
      const entry = this.notes.get(oldPath);
      this.notes.delete(oldPath);
      this.notes.set(nextPath, Promise.resolve(entry).then((snap) =>
        snap ? { ...snap, path: nextPath, file } : snap
      ));
      affected = true;
    }
    for (const [ref, link] of this.links) {
      if (link.file === file) {
        this.links.set(ref, { path: nextPath, file });
        affected = true;
      }
    }
    for (const [ref, path] of this.relocated) {
      if (path === oldPath) {
        this.relocated.set(ref, nextPath);
        affected = true;
      }
    }
    if (this.preview === oldPath) this.preview = nextPath;
    return affected;
  }

  fileFor(ref) {
    if (/\.(base|canvas)$/i.test(ref) && this.embedded.has(assetKey(ref)) && !this.relocated.has(ref))
      throw new Error("请先将画布和附件另存到库内，再打开此嵌入");
    const link = this.links.get(ref);
    if (link) {
      if (this.vault.getFileByPath(link.path) !== link.file) throw conflict(link.path);
      return link.file;
    }
    const local = /^\.([/\\])/.test(ref);
    const path = safePath(local ? ref.slice(2) : ref, { allowDotDir: true });
    const dir = directory(this.source?.path);
    const file = this.relocated.has(ref)
      ? this.vault.getFileByPath(this.relocated.get(ref))
      : (!local && this.vault.getFileByPath(path)) || this.vault.getFileByPath(dir + path) ||
        (!local && vaultLink(this.app, ref, this.source?.path ?? ""));
    if (!file) throw new Error(`库内未找到 ${ref}`);
    return file;
  }

  async resolve(ref) {
    if (isPdfPath(ref)) throw new Error("请通过 PDF 页面渲染器读取文档");
    const embedded = this.embedded.get(assetKey(ref));
    if (embedded) {
      if (!embedded.uri) throw new Error("笔记不能作为媒体加载");
      return embedded.uri;
    }
    const file = this.fileFor(ref);
    if (!MEDIA.has(extension(file.path))) throw new Error("不支持的媒体类型");
    return this.vault.getResourcePath(file);
  }

  pdfResource(reference) {
    if (typeof reference !== "string" || /[\r\n]/.test(reference)) throw new Error("无效的 PDF 引用");
    const wiki = /^!?\[\[([^\]]+)\]\]$/.exec(reference.trim());
    const ref = (wiki ? wiki[1].split("|")[0] : reference).split("#")[0].trim();
    if (!isPdfPath(ref)) throw new Error("此接口只允许读取 PDF");
    const embedded = this.embedded.get(assetKey(ref));
    if (embedded) {
      if (!embedded.uri?.startsWith("data:application/pdf;base64,")) throw new Error("内嵌 PDF 无效");
      return { path: assetKey(ref), embedded };
    }
    // 绝不将文档提供的路径直接交给 PDF.js、fetch 或文件系统。
    const file = this.relocated.has(ref) ? this.fileFor(ref) : vaultLink(this.app, ref, this.source?.path ?? "");
    const known = this.links.get(ref);
    if (known && file !== known.file) throw conflict(known.path);
    if (!isPdf(file)) throw new Error("只能打开库内 PDF 文件");
    const path = safePath(file.path);
    if (this.embedded.has(path) || this.vault.getFileByPath(path) !== file) throw conflict(path);
    return { path, file };
  }

  async readBinary(reference) {
    const { file, path, embedded } = this.pdfResource(reference);
    if (embedded) {
      return checkPdf(base64ToArrayBuffer(embedded.uri.slice(embedded.uri.indexOf(",") + 1)));
    }
    const bytes = await this.vault.readBinary(file);
    if (this.vault.getFileByPath(path) !== file) throw conflict(path);
    return checkPdf(bytes);
  }

  resolveNewNoteFolder(preferences = {}) {
    const mode = preferences?.newNoteLocation || "obsidian-default";
    const defaultFolder = () => {
      if (typeof this.app.fileManager?.getNewFileParent === "function") {
        const parent = this.app.fileManager.getNewFileParent(this.source?.path ?? "")?.path ?? "";
        const clean = String(parent).replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
        return clean ? safePath(clean, { allowDotDir: true }) : "";
      }
      if (this.source?.path) {
        return directory(this.source.path).replace(/\/+$/, "");
      }
      return "";
    };
    const canvasDir = () => {
      if (!this.source?.path) return defaultFolder();
      return directory(this.source.path).replace(/\/+$/, "");
    };
    if (mode === "custom-folder") {
      const custom = String(preferences?.newNoteFolder ?? "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "").trim();
      return custom ? safePath(custom, { allowDotDir: true }) : "";
    }
    if (mode === "canvas-folder") {
      return canvasDir();
    }
    if (mode === "canvas-subfolder") {
      const baseDir = canvasDir();
      const rawCanvasName = this.source?.path
        ? boardStem(this.source.path.split("/").pop() || "")
        : "未命名";
      const canvasSlug = sanitizeNoteStem(rawCanvasName, "未命名");
      const template = String(preferences?.newNoteSubfolder || "cards").replaceAll("{canvas}", canvasSlug);
      const subParts = normalizeFolderSegments(template).map((seg) => sanitizeNoteStem(seg, "")).filter(Boolean);
      const combined = [...normalizeFolderSegments(baseDir), ...(subParts.length ? subParts : ["cards"])].join("/");
      return combined ? safePath(combined, { allowDotDir: true }) : "";
    }
    return defaultFolder();
  }

  async ensureFolder(folderPath) {
    const parts = normalizeFolderSegments(folderPath);
    if (!parts.length || typeof this.vault.createFolder !== "function") return;
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.vault.getAbstractFileByPath(current);
      if (existing) {
        if (existing instanceof TFile || (!Array.isArray(existing.children) && typeof existing.extension === "string")) {
          throw new Error(`路径 ${current} 已存在同名文件，无法创建文件夹`);
        }
        continue;
      }
      await this.vault.createFolder(current);
    }
  }

  availableNotePath(folderPath, stem) {
    const cleanStem = sanitizeNoteStem(stem, "未命名笔记");
    const folder = folderPath ? safePath(folderPath, { allowDotDir: true }) : "";
    const prefix = folder ? `${folder}/` : "";
    let candidate = safePath(`${prefix}${cleanStem}.md`, { allowDotDir: true });
    for (let suffix = 1; this.vault.getAbstractFileByPath(candidate); suffix++) {
      candidate = safePath(`${prefix}${cleanStem} ${suffix}.md`, { allowDotDir: true });
    }
    return candidate;
  }

  async createVaultNote({ requestedPath = null, title = "", text = "", preferences = {} } = {}) {
    let folder = "";
    let path = "";
    if (typeof requestedPath === "string") {
      const normalized = requestedPath.trim().replaceAll("\\", "/");
      const stripped = normalized.replace(/\.(?:markdown|md)$/i, "");
      if (!stripped) throw new Error("请输入有效的笔记文件名");
      const slash = stripped.lastIndexOf("/");
      if (slash >= 0) {
        const rawFolder = stripped.slice(0, slash).replace(/^\/+|\/+$/g, "");
        const rawName = stripped.slice(slash + 1).trim();
        folder = rawFolder ? safePath(rawFolder, { allowDotDir: true }) : "";
        const stem = sanitizeNoteStem(rawName, "");
        if (!stem) throw new Error("请输入有效的笔记文件名");
        path = safePath(folder ? `${folder}/${stem}.md` : `${stem}.md`, { allowDotDir: true });
      } else {
        folder = this.resolveNewNoteFolder(preferences);
        const stem = sanitizeNoteStem(stripped, "");
        if (!stem) throw new Error("请输入有效的笔记文件名");
        path = safePath(folder ? `${folder}/${stem}.md` : `${stem}.md`, { allowDotDir: true });
      }
      if (this.vault.getAbstractFileByPath(path)) {
        throw new Error(`${path} 已存在，请换一个笔记名称`);
      }
    } else {
      folder = this.resolveNewNoteFolder(preferences);
      const rawTitle = title || text.split(/\r?\n/).find((line) => line.trim())?.replace(/^[#\s]+/, "") || "";
      const stem = sanitizeNoteStem(rawTitle, "共享卡片");
      path = this.availableNotePath(folder, stem);
    }
    await this.ensureFolder(folder);
    const file = await this.vault.create(path, text);
    this.notes.set(file.path, Promise.resolve({ file, path: file.path, raw: text }));
    return file;
  }

  async createSharedNote(text, preferences = {}) {
    return this.createVaultNote({ text, preferences });
  }

  noteReference(text) {
    const ref = /^!?\[\[([^\r\n[\]]+)\]\]$/.exec(text.trim())?.[1].split("|", 1)[0];
    if (!ref) return null;
    const hash = ref.indexOf("#");
    const file = vaultLink(this.app, hash === -1 ? ref : ref.slice(0, hash), this.source?.path ?? "");
    if (!file || !isNote(file.path) || isBoard(file, this.app)) return null;
    return { file: file.path, ...(hash === -1 ? {} : { subpath: ref.slice(hash) }) };
  }

  async readText(ref, subpath) {
    if (subpath && isNote(ref)) {
      const file = this.fileFor(ref);
      const cache = this.app.metadataCache.getFileCache(file);
      const raw = await this.vault.read(file);
      if (subpath.startsWith("#^")) {
        const id = subpath.slice(2);
        const pos = Object.hasOwn(cache?.blocks ?? {}, id) ? cache.blocks[id].position : null;
        if (!pos) throw new Error(`未找到笔记块 ${subpath}`);
        const text = raw.slice(pos.start.offset, pos.end.offset);
        return text.trimEnd().endsWith("^" + id) ? text.trimEnd().slice(0, -id.length - 1).trimEnd() : text;
      }
      const heading = subpath.slice(1);
      const headings = cache?.headings ?? [];
      const index = headings.findIndex(item => item.heading === heading);
      if (index === -1) throw new Error(`未找到笔记标题 ${subpath}`);
      const next = headings.slice(index + 1).find(item => item.level <= headings[index].level);
      return raw.slice(headings[index].position.start.offset, next?.position.start.offset);
    }
    if (/\.draw\.json$/i.test(ref)) {
      const embedded=this.embedded.get(assetKey(ref));
      if(embedded)return embedded.raw;
      const file=this.fileFor(ref);
      if(!/\.draw\.json$/i.test(file.path)||file.stat.size>16777216)throw Error("无效或过大的笔迹文件");
      return this.vault.read(file);
    }
    if (!isNote(ref)) throw new Error("只允许读取 Markdown 笔记");
    const embedded = this.embedded.get(assetKey(ref));
    if (embedded) return stripBom(embedded.raw);
    const file = this.fileFor(ref);
    if (isBoard(file, this.app)) throw new Error("请将 Excalidraw 绘图单独打开");
    const path = file.path;
    if (!this.notes.has(path)) {
      const pending = this.vault.read(file).then((raw) => ({ file, path, raw }));
      this.notes.set(path, pending);
      pending.catch(() => this.notes.delete(path));
    }
    const snapshot = await this.notes.get(path);
    if (snapshot.file !== file) throw conflict(path);
    return stripBom(snapshot.raw);
  }

  async prepareNotes(drafts, options = {}) {
    const { forceOverwriteNotes = false, skipConflictingNotes = false } = options;
    const changes = new Map();
    const skipped = [];
    for (const [ref, text] of Object.entries(drafts)) {
      if (!isNote(ref) || typeof text !== "string") {
        if (skipConflictingNotes) { skipped.push(ref); continue; }
        throw conflict(ref, "NOTE_CONFLICT");
      }
      let before = this.embedded.get(assetKey(ref));
      if (!before) {
        let file;
        try {
          file = this.fileFor(ref);
        } catch (error) {
          if (skipConflictingNotes) { skipped.push(ref); continue; }
          throw saveError("NOTE_CONFLICT", error?.message || `无法定位关联笔记 ${ref}`, { path: ref });
        }
        if (isBoard(file, this.app)) throw new Error("不能将画布作为普通笔记写回");
        before = await this.notes.get(file.path);
        if (before?.file !== file) {
          if (forceOverwriteNotes) {
            const raw = await this.vault.read(file);
            before = { file, path: file.path, raw };
            this.notes.set(file.path, Promise.resolve(before));
          } else if (skipConflictingNotes) {
            skipped.push(ref);
            continue;
          } else {
            throw conflict(ref, "NOTE_CONFLICT");
          }
        }
      }
      const next = withBom(text, before.raw);
      if (changes.has(before) && changes.get(before) !== next) {
        if (skipConflictingNotes) { skipped.push(ref); continue; }
        throw conflict(ref, "NOTE_CONFLICT");
      }
      changes.set(before, next);
    }
    for (const [before, next] of [...changes]) {
      if (before.raw === next) changes.delete(before);
      else if (before.file && !forceOverwriteNotes) {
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

  async check(snapshot, conflictCode = "FILE_CONFLICT") {
    if (this.vault.getFileByPath(snapshot.path) !== snapshot.file) {
      throw conflict(snapshot.path, conflictCode === "NOTE_CONFLICT" ? "NOTE_CONFLICT" : "FILE_DELETED");
    }
    if (await this.vault.read(snapshot.file) !== snapshot.raw) {
      throw conflict(snapshot.path, conflictCode);
    }
  }

  async replace(snapshot, next, { force = false, conflictCode = "FILE_CONFLICT" } = {}) {
    // 预检后同步工具仍可能改写文件。非强制模式下 process 在实际提交时再次校验原文。
    const { file, path, raw } = snapshot;
    if (force && this.vault.getFileByPath(path) !== file) {
      const existing = this.vault.getFileByPath(path);
      if (existing) {
        const updated = await this.vault.process(existing, () => next);
        snapshot.file = existing;
        snapshot.raw = updated;
        return;
      }
      const created = await this.vault.create(path, next);
      snapshot.file = created;
      snapshot.raw = next;
      return;
    }
    snapshot.raw = await this.vault.process(file, (current) => {
      if (!force && (current !== raw || file.path !== path || this.vault.getFileByPath(path) !== file)) {
        throw conflict(path, conflictCode);
      }
      return next;
    });
  }

  async writeText(ref, text) {
    if (this.embedded.has(assetKey(ref))) throw new Error("请随画布一起保存内嵌笔记");
    const { changes } = await this.prepareNotes({ [ref]: text });
    for (const [before, next] of changes) await this.replace(before, next, { conflictCode: "NOTE_CONFLICT" });
  }

  async attach(name, source, bytes) {
    if (/[/\\]/.test(name) || !isAttachment(name)) throw new Error(`无法导入 ${name}`);
    if (isPdfPath(name)) checkPdf(bytes);
    const path = safePath(
      await this.app.fileManager.getAvailablePathForAttachment(safePath(name), source),
      { allowDotDir: true }
    );
    const file = await this.vault.createBinary(path, bytes);
    return file.path;
  }

  async importFiles(files, report) {
    const results = [];
    // 顺序读入，避免一次持有多个完整视频的 ArrayBuffer。
    for (const file of files) {
      try {
        if (!isAttachment(file.name) || /[/\\]/.test(file.name)) throw new Error(`不支持的附件 ${file.name}`);
        const name = safePath(file.name);
        const path = await this.attach(cleanImageName(name), this.source?.path, await file.arrayBuffer());
        results.push({ file: path });
      } catch (error) {
        // 单个文件也可能是刚录完的音频。必须让录音面板保留片段并显示重试。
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
      if (this.embedded.has(assetKey(ref))) images[ref] = await this.resolve(ref);
      else {
        let file;
        try {
          file = this.fileFor(ref);
        } catch {
          // 缺失或已移除的外部图片不应阻断整张画布保存，保留引用并记录警告。
          missingImages.push(ref);
          continue;
        }
        remaining -= file.stat.size;
        if (file.stat.size > maxBytes || remaining < 0) {
          throw saveError("SIZE_LIMIT", "内嵌图片超过单张 32 MiB 或合计 128 MiB 限制");
        }
        const bytes = await this.vault.readBinary(file);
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
      const key = ["file","draw"].includes(node.type) ? "file" : node.type === "group" ? "background" : null;
      if (!key || !node[key]) continue;
      const ref = node[key];
      const item = this.embedded.get(assetKey(ref));
      if (!item) {
        // 另存至其他目录后，使用原附件的库根相对路径。编辑历史仍沿用旧引用。
        if ((moved || (format !== DRAWING_MD && this.links.has(ref))) && !relocated.has(ref)) {
          try {
            const path = this.fileFor(ref).path;
            if (path !== ref) relocated.set(ref, path);
          } catch {
            // 仍然保留原本就未解析的引用。
          }
        }
        if (relocated.has(ref)) relocate(node, key, relocated.get(ref));
        continue;
      }
      if (format === "excalidraw" && IMAGE_TYPES.has(extension(ref))) continue;
      const raw = changes.get(item) ?? item.raw;
      const old = item.attachment;
      // 仅复用本次会话自行新建且仍未变动的附件，内容变化时另建文件。
      if (!old || old.raw !== raw || this.vault.getFileByPath(old.path) !== old.file ||
          old.file.stat.mtime !== old.mtime) {
        const bytes = item.uri
          ? base64ToArrayBuffer(item.uri.slice(item.uri.indexOf(",") + 1))
          : new TextEncoder().encode(raw).buffer;
        const path = await this.attach(assetKey(ref).split("/").pop(), target, bytes);
        const file = this.vault.getFileByPath(path);
        item.attachment = { path, file, raw, mtime: file.stat.mtime };
      }
      relocate(node, key, item.attachment.path);
    }
    // Rust 同步改写 fileId 索引和 MD 资源链接，保留 #片段、别名和样式。
    return paths.size ? this.core.stripEmbeddedImages(copy, Object.fromEntries(paths)) : copy;
  }

  async canvasJson(editable, target) {
    const { svg } = this.core.makeSvg(editable, "preview.svg");
    if (!svg) return this.core.stringifyCanvas(editable);

    // 旧代理只用于核对。笔迹变动时新建附件，不把文档给出的路径当作写入目标。
    let preview = null;
    if (typeof this.preview === "string" && /\.svg$/i.test(this.preview)) {
      try {
        const old = this.fileFor(this.preview);
        if (await this.vault.read(old) === svg) preview = old.path;
      } catch {
        // 不存在或不是库内文件时，生成新的预览。
      }
    }
    if (!preview) {
      const stem = target.split("/").pop().replace(/\.canvas$/i, "");
      preview = await this.attach(`${stem}.ink.svg`, target, new TextEncoder().encode(svg).buffer);
    }
    this.preview = preview;
    return this.core.stringifyCanvas(this.core.makeSvg(editable, preview).canvas);
  }

  // 有 target 表示创建副本，无 target 表示保存到原件。先预检全部，再逐个提交。
  async save(board, format, target, drafts = {}, options = {}) {
    const {
      forceOverwrite = false,
      skipConflictingNotes = false,
      forceOverwriteNotes = false,
      allowChangedLinks = false,
    } = options;
    if (!target && (!this.source || format !== this.format)) throw new Error("请先选择另存为路径");
    const path = target ? newPath(this.vault, target, format) : this.source.path;
    if (!target && !forceOverwrite) await this.check(this.source, "FILE_CONFLICT");
    const refs = new Set((board.nodes ?? []).map((node) =>
      node.type === "file" ? node.file : node.type === "group" ? node.background : null
    ));
    const sourcePath = this.source?.path ?? path;
    for (const [ref, link] of [...this.links]) {
      if (!refs.has(ref) && !Object.hasOwn(drafts, ref)) continue;
      const resolved = vaultLink(this.app, ref, sourcePath);
      if (this.vault.getFileByPath(link.path) !== link.file ||
          (!this.relocated.has(ref) && resolved !== link.file)) {
        if (allowChangedLinks || forceOverwrite) {
          if (resolved) this.links.set(ref, { path: resolved.path, file: resolved });
          else this.links.delete(ref);
        } else {
          throw saveError("LINK_CHANGED", `嵌入引用 ${ref} 的目标已变化，请重新打开画布核对`, { path: ref });
        }
      }
    }
    const { changes, skipped } = await this.prepareNotes(drafts, { forceOverwriteNotes, skipConflictingNotes });
    // 另存失败时，继续使用原文档的名称映射与冲突检测基线。
    const relocated = new Map(this.relocated);
    const copy = await this.extractAttachments(board, path, format, changes, relocated);
    let data, missingImages = [];
    if (format === DRAWING_MD) data = await this.core.toExcalidrawMarkdownAsync(copy);
    else if (format === "canvas") data = await this.canvasJson(copy, path);
    else {
      const exported = await this.excalidrawJson(copy);
      data = exported.json;
      missingImages = exported.missingImages;
    }
    for (const [before, next] of changes) {
      if (before.file) {
        await this.replace(before, next, { force: forceOverwriteNotes, conflictCode: "NOTE_CONFLICT" });
      }
    }
    if (target) {
      const file = await this.vault.create(path, data);
      this.source = { file, path, raw: data };
    } else {
      await this.replace(this.source, withBom(data, this.source.raw), {
        force: forceOverwrite,
        conflictCode: "FILE_CONFLICT",
      });
    }
    for (const [before, next] of changes) {
      if (!before.file) before.raw = next;
    }
    this.relocated = relocated;
    this.format = format;
    const warnings = [];
    if (skipped.length) warnings.push(`已跳过冲突的关联笔记：${skipped.join("、")}`);
    if (missingImages.length) warnings.push(`以下图片未在库中找到，已跳过内嵌：${missingImages.join("、")}`);
    return warnings.length ? { ...this.info, warnings } : this.info;
  }
}
