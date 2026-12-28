import { createCore } from "../web/core.js";
import { summarizeBoard } from "../web/history.js";
import { HOST_VIEW_SHORTCUTS, classifyFocusTarget } from "../web/input/keymap.js";
import { normalizePreferences } from "../web/preferences.js";
import { mount } from "../web/studio.js";
import { hostGlobal } from "../web/timers.js";
import { showContextMenu } from "../web/ui/context-menu.js";
import { createMorzCanvasAi, resolveMorzAi } from "./ai.js";
import { createMorzAutosave } from "./autosave.js";
import { setMorzContext, tr } from "./context.js";
import { createMorzHistory } from "./history.js";
import { mountMorzNote } from "./native-note.js";
import { createMorzNestedHost } from "./nested.js";
import { defineMorzSettings, loadMorzPreferences } from "./settings.js";
import {
  DRAWING_MD,
  MorzVaultDocument,
  baseName,
  boardStem,
  canInsertPath,
  directory,
  dragItemKind,
  isBoardPath,
  isPdfPath,
  listVaultFiles,
  resolveVaultLink,
  safePath,
  validateNewPath,
} from "./vault.js";

const VIEW_ID = "canvas";
const ICON = "layout-dashboard";
const ACCEPTS = [".canvas", ".excalidraw", ".excalidraw.md"];

let activeRuntime = null;

function formatLabel(ctx, format) {
  if (format === "excalidraw") return tr(ctx, "format.excalidraw", "Excalidraw JSON", "Excalidraw JSON");
  if (format === DRAWING_MD) return tr(ctx, "format.excalidrawMd", "Excalidraw Markdown", "Excalidraw Markdown");
  return tr(ctx, "format.canvas", "JSON Canvas", "JSON Canvas");
}

function syncDarkClass(el, dark) {
  if (!el?.classList) return;
  el.classList.toggle("theme-dark", Boolean(dark));
  el.classList.toggle("theme-light", !dark);
}

function quickPickChoice(ctx, options) {
  if (typeof ctx?.ui?.quickPick !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    ctx.ui.quickPick({
      ...options,
      onPick(item) {
        finish(item);
      },
      onCancel() {
        finish(null);
      },
    });
  });
}

async function pickVaultItem(ctx, title, predicate) {
  const files = (await listVaultFiles(ctx)).filter((item) => predicate(item.path));
  if (!files.length) {
    ctx.ui.notice?.(tr(ctx, "picker.empty", "No matching files found in vault", "库内没有符合条件的文件"), { kind: "info" });
    return null;
  }
  const picked = await quickPickChoice(ctx, {
    placeholder: title,
    items: files.map((file) => ({
      label: file.path,
      detail: directory(file.path).replace(/\/$/, ""),
      icon: "file",
    })),
  });
  return picked?.label ?? null;
}

async function askSavePath(ctx, doc, format) {
  const source = doc?.source?.path;
  const stem = source ? boardStem(source) : tr(ctx, "doc.untitled", "Untitled", "未命名");
  let candidate = `${stem}.${format}`;
  if (typeof ctx.vault.exists === "function") {
    for (let suffix = 1; await ctx.vault.exists(candidate); suffix++) {
      candidate = `${stem} ${suffix}.${format}`;
    }
  }
  if (typeof ctx.ui.input !== "function") return candidate;
  const result = await ctx.ui.input({
    title: tr(ctx, "saveAs.title", `Save as ${formatLabel(ctx, format)}`, `另存为 ${formatLabel(ctx, format)}`),
    message: tr(ctx, "saveAs.message", "Enter a relative path inside the vault.", "请输入库内相对路径（含文件名）。"),
    value: candidate,
    validate(value) {
      const trimmed = String(value || "").trim();
      if (!trimmed) return tr(ctx, "saveAs.empty", "File path cannot be empty", "文件路径不能为空");
      try {
        safePath(`${boardStem(trimmed)}.${format}`, { allowDotDir: true, ctx });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
  });
  if (result === null) return null;
  return validateNewPath(ctx, result, format);
}

async function resolveConflictWithUser(ctx, error, { nested = false } = {}) {
  const code = error?.code;
  if (!["FILE_CONFLICT", "FILE_DELETED", "NOTE_CONFLICT", "LINK_CHANGED"].includes(code)) {
    return null;
  }
  if (typeof ctx.ui.confirm !== "function") return null;

  if (code === "FILE_CONFLICT") {
    const overwrite = await ctx.ui.confirm({
      title: tr(ctx, "conflict.fileTitle", "File conflict detected", "保存遇到文件冲突"),
      message: tr(
        ctx,
        "conflict.fileMsg",
        `${error.message}\n\nOverwrite the file on disk with your current canvas?`,
        `${error.message}\n\n是否强制覆盖磁盘上的原文件？取消后可选择另存为副本。`
      ),
      confirmLabel: tr(ctx, "conflict.overwrite", "Overwrite file", "强制覆盖原文件"),
      cancelLabel: tr(ctx, "common.cancel", "Cancel", "取消"),
      danger: true,
    });
    if (overwrite) return { action: "retry", options: { forceOverwrite: true } };
    if (!nested) {
      const saveAs = await ctx.ui.confirm({
        title: tr(ctx, "conflict.saveAsTitle", "Save as a copy instead?", "改为另存为副本？"),
        message: tr(ctx, "conflict.saveAsMsg", "Keep both versions by saving to a new path.", "保存到新路径以同时保留两个版本。"),
        confirmLabel: tr(ctx, "conflict.saveAsBtn", "Save as copy", "另存为副本"),
        cancelLabel: tr(ctx, "common.cancel", "Cancel", "取消"),
      });
      if (saveAs) return { action: "save-as" };
    }
    return null;
  }

  if (code === "FILE_DELETED") {
    const recreate = await ctx.ui.confirm({
      title: tr(ctx, "conflict.deletedTitle", "Original file was removed", "原画布文件已被移除"),
      message: tr(ctx, "conflict.deletedMsg", "Recreate the file at its original path and save?", "是否在原路径重新创建并保存画布？"),
      confirmLabel: tr(ctx, "conflict.recreate", "Recreate & Save", "重新创建并保存"),
      cancelLabel: tr(ctx, "common.cancel", "Cancel", "取消"),
    });
    return recreate ? { action: "retry", options: { forceOverwrite: true } } : null;
  }

  if (code === "NOTE_CONFLICT") {
    const skip = await ctx.ui.confirm({
      title: tr(ctx, "conflict.noteTitle", "Linked note modified externally", "关联笔记存在外部修改"),
      message: tr(
        ctx,
        "conflict.noteMsg",
        "Save the canvas while skipping conflicting linked notes?",
        "关联 Markdown 笔记已被其他视图修改。是否仅保存画布并跳过冲突笔记？"
      ),
      confirmLabel: tr(ctx, "conflict.skipNotes", "Save canvas only", "仅保存画布（跳过冲突笔记）"),
      cancelLabel: tr(ctx, "common.cancel", "Cancel", "取消"),
    });
    if (skip) return { action: "retry", options: { skipConflictingNotes: true } };
    return null;
  }

  if (code === "LINK_CHANGED") {
    const proceed = await ctx.ui.confirm({
      title: tr(ctx, "conflict.linkTitle", "Embedded link target changed", "嵌入文件引用已变化"),
      message: tr(ctx, "conflict.linkMsg", "Ignore changed link targets and save anyway?", "忽略引用变化并继续保存当前画布？"),
      confirmLabel: tr(ctx, "conflict.ignoreLinks", "Save anyway", "忽略变化并保存"),
      cancelLabel: tr(ctx, "common.cancel", "Cancel", "取消"),
    });
    return proceed ? { action: "retry", options: { allowChangedLinks: true } } : null;
  }
  return null;
}

class MorzCanvasInstance {
  constructor(runtime, container, view, initialFormat) {
    this.runtime = runtime;
    this.ctx = runtime.ctx;
    this.container = container;
    this.view = view;
    this.key = view?.key || view?.instanceId || view?.file || ("canvas-" + (++runtime.seq));
    this.initialFormat = initialFormat || runtime.preferences.newFormat || "canvas";
    this.unsavedHistoryKey = "unsaved:" + this.key;
    this.core = null;
    this.document = null;
    this.studio = null;
    this.ai = null;
    this.root = null;
    this.problem = null;
    this.auto = createMorzAutosave(this.ctx, this);
    this.closed = false;
    this.busy = false;
    this.loading = false;
    this.loadedDocument = false;
    this.savingTask = null;
    this.reloadTimer = undefined;
    this.revision = 0;
    this.disposers = [];
    this.menuAbort = new AbortController();
  }

  getPreferences() {
    return this.runtime.preferences;
  }

  isReady() {
    return Boolean(this.studio && this.loadedDocument && !this.loading && !this.closed);
  }

  pushEmergencyDraft(draft) {
    this.runtime.pushEmergencyDraft(draft);
  }

  notify(message, isError = false) {
    this.ctx.ui.notice?.(String(message), { kind: isError ? "error" : "info", timeout: isError ? 9000 : 5000 });
  }

  report(error) {
    this.notify(error instanceof Error ? error.message : String(error), true);
  }

  updateTitle() {
    const title = this.document?.info?.title || tr(this.ctx, "view.name", "Rune Canvas", "Rune Canvas 画布");
    this.view?.setTitle?.(title);
  }

  focus() {
    if (this.closed || !this.root) return;
    const stage = this.root.querySelector?.(".rc-stage");
    if (typeof stage?.focus === "function") stage.focus({ preventScroll: true });
    else this.root.focus?.({ preventScroll: true });
    this.runtime.lastFocusedKey = this.key;
  }

  refreshTheme() {
    const dark = Boolean(this.ctx.theme?.isDark?.());
    syncDarkClass(this.root, dark);
    this.studio?.refreshTheme?.();
  }

  updatePreferences(next, reschedule = false) {
    if (reschedule) this.auto.reset();
    this.studio?.updatePreferences?.(next);
  }

  async mount() {
    // 按 Morz 界面契约：只为本视图容器挂专属类，不覆写全局 .plugin-view-*，也避免直接写内联 style。
    this.container?.classList?.add?.("rc-morz-host");
    const doc = this.container.ownerDocument;
    const root = doc.createElement("div");
    root.className = "rc-morz-root";
    syncDarkClass(root, this.ctx.theme?.isDark?.());
    this.container.replaceChildren(root);
    this.root = root;

    this.core = await createCore();
    if (this.closed) {
      this.core.dispose();
      this.core = null;
      return;
    }

    this.document = new MorzVaultDocument(this.ctx, this.core, this.initialFormat);
    this.studio = mount(root, this.createHost(), this.core);

    const onFocusIn = () => {
      this.runtime.lastFocusedKey = this.key;
    };
    root.addEventListener("focusin", onFocusIn, true);
    this.disposers.push(() => root.removeEventListener("focusin", onFocusIn, true));

    if (typeof this.ctx.ui?.dropTarget === "function") {
      const updateDropHover = (event) => {
        const acceptable = this.isReady() && this.canAcceptDropPayload(event?.payload);
        if (event) {
          event.dropEffect = acceptable ? "copy" : "none";
          if (acceptable) event.preventDefault?.();
        }
        root.classList.toggle("rc-morz-drop-active", acceptable);
      };
      const offDrop = this.ctx.ui.dropTarget(root, {
        accepts: ["tree", "files", "text"],
        onDragEnter: updateDropHover,
        onDragOver: updateDropHover,
        onDragLeave: () => root.classList.remove("rc-morz-drop-active"),
        onDrop: async (event) => {
          root.classList.remove("rc-morz-drop-active");
          event?.preventDefault?.();
          await this.handleDrop(event);
        },
      });
      if (typeof offDrop === "function") this.disposers.push(offDrop);
    } else if (typeof this.ctx.vault?.decodeDrag === "function") {
      // 过渡期旧宿主回退：未提供 dropTarget 时通过 decodeDrag 解析文件树载荷
      const onDragOver = (ev) => {
        if (!this.isReady()) return;
        const dt = ev.dataTransfer;
        if (!dt) return;
        const types = Array.from(dt.types || []);
        const hasMorz = types.includes("application/x-morz-item");
        const hasFiles = types.includes("Files");
        if (!hasMorz && !hasFiles) return;
        ev.preventDefault();
        dt.dropEffect = "copy";
        root.classList.add("rc-morz-drop-active");
      };
      const onDragLeave = (ev) => {
        if (!root.contains(ev.relatedTarget)) root.classList.remove("rc-morz-drop-active");
      };
      const onDrop = (ev) => {
        root.classList.remove("rc-morz-drop-active");
        if (!this.isReady() || !ev.dataTransfer) return;
        const items = this.ctx.vault.decodeDrag(ev.dataTransfer);
        if (Array.isArray(items) && items.length) {
          ev.preventDefault();
          ev.stopPropagation();
          void this.handleDrop({ payload: { kind: "tree", items }, x: ev.clientX, y: ev.clientY });
          return;
        }
        if (ev.dataTransfer.files?.length) {
          ev.preventDefault();
          ev.stopPropagation();
          void this.handleDrop({ payload: { kind: "files", files: Array.from(ev.dataTransfer.files) }, x: ev.clientX, y: ev.clientY });
        }
      };
      root.addEventListener("dragover", onDragOver, true);
      root.addEventListener("dragleave", onDragLeave);
      root.addEventListener("drop", onDrop, true);
      this.disposers.push(() => {
        root.removeEventListener("dragover", onDragOver, true);
        root.removeEventListener("dragleave", onDragLeave);
        root.removeEventListener("drop", onDrop, true);
      });
    }

    const win = doc.defaultView;
    if (win?.addEventListener) {
      const onRenamed = (ev) => {
        const detail = ev?.detail ?? {};
        if (!detail.oldPath || !detail.newPath) return;
        if (detail.key && this.view?.key && detail.key !== this.view.key) return;
        this.onFileRenamed(detail.oldPath, detail.newPath);
      };
      const onVisible = () => {
        if (!this.closed && this.root?.offsetParent !== null) {
          this.studio?.refit?.(false);
        }
      };
      const onBlur = () => this.auto.leave();
      win.addEventListener("morz:plugin-view-file-renamed", onRenamed);
      win.addEventListener("morz:plugin-view-visible", onVisible);
      win.addEventListener("blur", onBlur);
      this.disposers.push(() => {
        win.removeEventListener("morz:plugin-view-file-renamed", onRenamed);
        win.removeEventListener("morz:plugin-view-visible", onVisible);
        win.removeEventListener("blur", onBlur);
      });
    }

    const filePath = typeof this.view?.file === "string" && this.view.file ? this.view.file : null;
    await this.loadInitial(filePath);
  }

  async loadInitial(filePath) {
    this.loading = true;
    this.problem?.remove();
    this.problem = null;
    if (this.root) this.root.hidden = false;
    try {
      const data = await this.switchDocument(filePath, this.initialFormat);
      if (this.closed || !this.studio) return;
      this.studio.load(data.board, data.title, data.format);
      this.loadedDocument = true;
      this.updateTitle();
    } catch (error) {
      this.loadedDocument = false;
      this.report(error);
      this.showLoadError(filePath, error);
    } finally {
      this.loading = false;
    }
  }

  showLoadError(filePath, error) {
    if (this.closed || !this.container) return;
    if (this.root) this.root.hidden = true;
    const doc = this.container.ownerDocument;
    const panel = doc.createElement("div");
    panel.className = "rc-morz-load-error";
    panel.setAttribute("role", "alert");
    const h3 = doc.createElement("h3");
    h3.textContent = tr(this.ctx, "loadError.title", "Unable to open canvas", "暂时无法打开画布");
    const msg = doc.createElement("p");
    msg.textContent = error instanceof Error ? error.message : String(error);
    const retry = doc.createElement("button");
    retry.type = "button";
    retry.className = "button button-primary";
    retry.textContent = tr(this.ctx, "loadError.retry", "Retry", "重新读取");
    retry.onclick = () => {
      void this.loadInitial(filePath);
    };
    panel.append(h3, msg, retry);
    this.problem = panel;
    this.container.append(panel);
  }

  async switchDocument(path = null, format = this.runtime.preferences.newFormat) {
    if (this.busy) {
      throw new Error(tr(this.ctx, "busy.wait", "Please wait for the current file operation to finish", "请等待当前文件操作完成"));
    }
    if (this.studio?.isRecording?.()) {
      throw new Error(tr(this.ctx, "busy.recording", "Please stop recording first", "请先结束录音"));
    }
    const revision = ++this.revision;
    const next = new MorzVaultDocument(this.ctx, this.core, format);
    const data = path ? await next.read(path) : { ...next.info, board: { nodes: [], edges: [] } };
    if (revision !== this.revision || this.closed || !this.studio || this.busy) {
      throw new Error(tr(this.ctx, "doc.switchCancelled", "Canvas state changed, switch cancelled", "当前画布已发生变化，已取消切换"));
    }
    this.auto.reset();
    this.document = next;
    return data;
  }

  async refresh(force = false) {
    const doc = this.document;
    const source = doc?.source;
    if (!source || !this.isReady()) return;
    if (this.busy || this.studio.isDirty() || this.studio.isRecording()) {
      if (force) {
        throw new Error(tr(this.ctx, "reload.saveFirst", "Save your changes before reloading from disk", "请先结束录音并保存本地更改，再重新读取文件"));
      }
      return;
    }
    const revision = this.revision;
    if (!force && await this.ctx.vault.read(source.path) === source.raw) return;
    if (revision !== this.revision || doc !== this.document || this.closed) return;
    const data = await this.switchDocument(source.path);
    this.studio?.load(data.board, data.title, data.format);
    this.updateTitle();
  }

  onFileModified(path) {
    if (this.closed || this.busy) return;
    if (!this.document?.source || this.document.source.path !== path) return;
    if (this.reloadTimer !== undefined) this.ctx.timers?.clear?.(this.reloadTimer);
    this.reloadTimer = this.ctx.timers.setTimeout(() => {
      this.reloadTimer = undefined;
      void this.refresh(false).catch((err) => this.report(err));
    }, 150);
  }

  onFileRenamed(oldPath, newPath) {
    if (this.closed) return;
    const affected = this.document?.onRename?.(oldPath, newPath);
    if (!affected) return;
    if (this.document?.source?.path === newPath) {
      this.studio?.rename?.(this.document.info.title, this.document.format);
      this.updateTitle();
    }
  }

  async save(board, format, as, drafts, automatic = false, options = {}) {
    if (!this.isReady()) {
      throw new Error(tr(this.ctx, "save.notReady", "Canvas is not ready yet", "画布未完成加载，无法保存"));
    }
    if (this.busy) {
      throw new Error(tr(this.ctx, "busy.wait", "Please wait for the current file operation to finish", "文件操作进行中，请稍后再试"));
    }
    this.busy = true;
    const task = (async () => {
      const doc = this.document;
      const copy = as || !doc.source || format !== doc.format;
      const target = copy ? await askSavePath(this.ctx, doc, format) : null;
      if (this.closed || !this.studio || (copy && !target)) return false;
      const result = await doc.save(board, format, target, drafts, options);
      this.updateTitle();
      return result;
    })();
    this.savingTask = task;
    try {
      return await task;
    } finally {
      if (this.savingTask === task) this.savingTask = null;
      this.busy = false;
    }
  }

  canAcceptDropPayload(payload) {
    if (!payload) return true;
    if (payload.kind === "tree") {
      const items = payload.items ?? [];
      if (!items.length) return true;
      const selfPath = this.document?.source?.path;
      return items.some((item) =>
        !item?.isFolder && typeof item?.path === "string" && (
          (isBoardPath(item.path) && !/\.canvas$/i.test(item.path)) ||
          (canInsertPath(item.path) && item.path !== selfPath)
        )
      );
    }
    if (payload.kind === "files") {
      const files = payload.files ?? [];
      if (!files.length) return true;
      return files.some((file) => !file?.isDirectory);
    }
    return payload.kind === "text";
  }

  resolveSyncNodePath(ref) {
    if (typeof ref !== "string" || !ref.trim()) return null;
    if (this.document?.relocated?.has(ref)) return this.document.relocated.get(ref);
    if (this.document?.links?.has(ref)) return this.document.links.get(ref);
    const cleaned = ref.split("#")[0].trim();
    if (!cleaned) return null;
    try {
      if (cleaned.startsWith("./") || cleaned.startsWith("../")) {
        const base = directory(this.document?.source?.path || "");
        const parts = base ? base.replace(/\/$/, "").split("/") : [];
        for (const seg of cleaned.split("/")) {
          if (!seg || seg === ".") continue;
          if (seg === "..") {
            if (!parts.length) return null;
            parts.pop();
          } else {
            parts.push(seg);
          }
        }
        return safePath(parts.join("/"), { allowDotDir: true, ctx: this.ctx });
      }
      return safePath(cleaned, { allowDotDir: true, ctx: this.ctx });
    } catch {
      return null;
    }
  }

  startDragFromSelection(pointerEvent, nodes) {
    if (typeof this.ctx.ui?.startDrag !== "function" || !this.isReady()) return;
    const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
    if (!list.length) return;

    const fileItems = [];
    let allFiles = true;
    for (const node of list) {
      if (node.type === "file" && typeof node.file === "string" && !node.runeEmbed) {
        const resolved = this.resolveSyncNodePath(node.file);
        if (resolved) {
          fileItems.push({
            path: resolved,
            name: baseName(resolved),
            isFolder: false,
            kind: dragItemKind(resolved),
          });
          continue;
        }
      }
      allFiles = false;
      break;
    }

    if (allFiles && fileItems.length) {
      const effect = pointerEvent?.shiftKey ? "move" : "copy";
      const label = fileItems.length === 1
        ? fileItems[0].name
        : `${fileItems[0].name} +${fileItems.length - 1}`;
      this.ctx.ui.startDrag(pointerEvent, { kind: "tree", items: fileItems }, {
        label,
        effect,
        onEnd: (result) => {
          if (!result?.dropped || result.target !== "file-tree") return;
          const verb = result.dropEffect === "move"
            ? tr(this.ctx, "drag.moved", "Moved to folder", "已移动到目标目录")
            : tr(this.ctx, "drag.copied", "Copied to folder", "已复制到目标目录");
          this.notify(`${verb}：${label}`);
        },
      });
      return;
    }

    const chunks = [];
    for (const node of list) {
      if (node.type === "text" && typeof node.text === "string" && node.text.trim()) {
        chunks.push(node.text.trim());
      } else if (node.type === "link" && typeof node.url === "string" && node.url.trim()) {
        chunks.push(node.url.trim());
      } else if (node.type === "file" && typeof node.file === "string") {
        const resolved = this.resolveSyncNodePath(node.file) || node.file;
        chunks.push(`[[${resolved}]]`);
      } else if (node.type === "group" && typeof node.label === "string" && node.label.trim()) {
        chunks.push(node.label.trim());
      }
    }
    const text = chunks.join("\n\n").trim();
    if (!text) return;
    const firstLine = text.split(/\r?\n/, 1)[0].trim();
    const label = firstLine.length > 24 ? `${firstLine.slice(0, 24)}…` : firstLine;
    this.ctx.ui.startDrag(pointerEvent, { kind: "text", text }, {
      label,
      effect: "copy",
    });
  }

  async handleDrop(event) {
    if (!this.isReady() || !event?.payload) return;
    const { payload } = event;
    const x = event.x ?? event.clientX;
    const y = event.y ?? event.clientY;
    try {
      if (payload.kind === "tree") {
        const items = (payload.items ?? []).filter((item) => !item?.isFolder && typeof item?.path === "string");
        const drawing = items.find((item) => isBoardPath(item.path) && !/\.canvas$/i.test(item.path));
        if (drawing) {
          await this.runtime.openBoard(drawing.path);
          return;
        }
        const attachments = items
          .filter((item) => canInsertPath(item.path) && item.path !== this.document?.source?.path)
          .map((item) => ({ file: item.path }));
        if (attachments.length) this.studio.insertFiles(attachments, x, y);
        return;
      }
      if (payload.kind === "files") {
        const rawFiles = payload.files ?? [];
        if (!rawFiles.length) return;
        const files = rawFiles.filter((file) => !file?.isDirectory);
        if (!files.length) {
          this.notify(tr(this.ctx, "drop.folderOnly", "Folders cannot be dropped directly onto the canvas", "暂不支持直接将文件夹拖入画布"), true);
          return;
        }
        const imported = await this.document.importFiles(files, (err) => this.report(err));
        if (imported.length) this.studio.insertFiles(imported, x, y);
        return;
      }
      if (payload.kind === "text") {
        const raw = typeof payload.text === "string" && payload.text.trim()
          ? payload.text
          : (typeof payload.html === "string" ? payload.html.replace(/<[^>]+>/g, " ").trim() : "");
        const trimmed = raw.trim();
        if (!trimmed) return;
        if (/^https?:\/\/\S+$/i.test(trimmed)) {
          this.studio.insertLink(trimmed, x, y);
          return;
        }
        const mdLink = /^!?\[[^\]]*\]\(([^)\s]+)\)$/.exec(trimmed);
        if (mdLink) {
          const target = mdLink[1].trim();
          if (/^https?:\/\/\S+$/i.test(target)) {
            this.studio.insertLink(target, x, y);
            return;
          }
          const resolvedLink = await resolveVaultLink(this.ctx, target, this.document?.source?.path ?? "");
          if (resolvedLink && canInsertPath(resolvedLink) && resolvedLink !== this.document?.source?.path) {
            this.studio.insertFiles([{ file: resolvedLink }], x, y);
            return;
          }
        }
        const resolved = await resolveVaultLink(this.ctx, trimmed, this.document?.source?.path ?? "");
        if (resolved && canInsertPath(resolved) && resolved !== this.document?.source?.path) {
          this.studio.insertFiles([{ file: resolved }], x, y);
        } else {
          this.studio.insertText(raw, x, y);
        }
      }
    } catch (error) {
      this.report(error);
    }
  }

  async handleBeforeClose() {
    if (this.closed || !this.studio) return true;
    try {
      if (this.savingTask) await this.savingTask.catch(() => {});
      await this.studio.waitSaving?.()?.catch?.(() => {});
      this.studio.cancelGesture?.();
      this.studio.flushEdit?.();
      const dirty = Boolean(this.studio.isOwnDirty?.() ?? this.studio.isDirty?.());
      if (!dirty) return true;

      const prefs = normalizePreferences(this.studio.preferences?.() ?? this.runtime.preferences);
      const canSave = prefs.saveOnClose && this.loadedDocument && !this.loading && !this.busy &&
        Boolean(this.document?.source?.path) && !this.studio.isRecovered?.() &&
        !this.studio.isRecording?.() && !this.studio.activeChild?.();
      if (canSave) {
        try {
          const board = this.studio.serialize();
          const drafts = this.studio.drafts();
          await this.document.save(board, this.document.format, null, drafts);
          const path = this.document.source?.path;
          if (path) {
            await Promise.resolve(this.runtime.history.record(path, board, "auto", true)).catch(() => {});
          }
          return true;
        } catch (error) {
          this.report(error);
        }
      }

      if (typeof this.ctx.ui?.confirm === "function") {
        const discard = await this.ctx.ui.confirm({
          title: tr(this.ctx, "close.unsavedTitle", "Unsaved canvas changes", "画布存在未保存的更改"),
          message: tr(
            this.ctx,
            "close.unsavedMsg",
            "Close this tab and save an emergency recovery draft?",
            "是否关闭标签页？未保存的内容将暂存到恢复草稿中。"
          ),
          confirmLabel: tr(this.ctx, "close.confirm", "Close anyway", "仍要关闭"),
          cancelLabel: tr(this.ctx, "common.cancel", "Cancel", "取消"),
          danger: true,
        });
        if (!discard) return false;
      }

      this.pushEmergencyDraft({
        path: this.document?.source?.path ?? null,
        format: this.document?.format ?? "canvas",
        board: this.studio.serialize(),
        notes: this.studio.drafts(),
      });
      return true;
    } catch {
      return true;
    }
  }

  createHost() {
    const noteHost = {
      get core() { return this.instance.core; },
      get document() { return this.instance.document; },
      instance: this,
      onSaveShortcut: (as) => this.studio?.action?.(as ? "save-as" : "save"),
    };
    const host = {
      ...this.document.info,
      get identity() { return this.document?.source?.path ?? null; },
      preferences: this.runtime.preferences,
      saveWithNotes: true,
      handlesDrop: typeof this.ctx.ui?.dropTarget === "function" || typeof this.ctx.vault?.decodeDrag === "function",
      startDrag: typeof this.ctx.ui?.startDrag === "function"
        ? (pointerEvent, nodes) => this.startDragFromSelection(pointerEvent, nodes)
        : null,
      copyText: async (text) => {
        if (typeof this.ctx.ui?.copy === "function") {
          await this.ctx.ui.copy(text);
        } else {
          throw new Error("copy unavailable");
        }
      },
      contextMenu: (event, items, onClose) => showContextMenu(this.root, event, items, this.menuAbort.signal, onClose),
      mountNote: (parent, node, initial, hooks) => mountMorzNote(this.ctx, noteHost, parent, node, initial, hooks),
      onNestedChange: () => {
        const win = this.root?.ownerDocument?.defaultView;
        win?.dispatchEvent?.(new Event("morz:view-nav"));
      },
      revealFile: async (ref = null) => {
        const target = ref ? await this.document.pathFor(ref) : this.document?.source?.path;
        if (!target) {
          throw new Error(tr(this.ctx, "reveal.unsaved", "Save the canvas first to reveal it in the file tree", "当前画布尚未保存到库内文件"));
        }
        this.ctx.ui.revealInFileTree?.(target);
      },
      pickVaultFile: async () => {
        const doc = this.document;
        const picked = await pickVaultItem(
          this.ctx,
          tr(this.ctx, "picker.insertFile", "Insert vault file (canvas, note, PDF, image, media)", "插入库内白板、笔记、PDF、图片或音视频"),
          (path) => canInsertPath(path) && path !== doc?.source?.path
        );
        return picked && this.document === doc && this.isReady() ? picked : null;
      },
      pickPdf: async () => {
        const doc = this.document;
        const picked = await pickVaultItem(
          this.ctx,
          tr(this.ctx, "picker.pdf", "Choose a PDF from the vault", "选择库内 PDF 文件"),
          (path) => isPdfPath(path)
        );
        return picked && this.document === doc && this.isReady() ? picked : null;
      },
      open: async () => {
        const picked = await pickVaultItem(
          this.ctx,
          tr(this.ctx, "picker.board", "Open .canvas, .excalidraw, or .excalidraw.md", "打开 .canvas、.excalidraw 或 .excalidraw.md"),
          (path) => isBoardPath(path)
        );
        if (!picked) return null;
        const data = await this.switchDocument(picked);
        this.updateTitle();
        return data;
      },
      new: async () => {
        const data = await this.switchDocument(null, this.runtime.preferences.newFormat);
        this.updateTitle();
        return data;
      },
      save: (...args) => this.save(...args),
      resolve: (file) => this.document.resolve(file),
      pdfPath: (ref) => this.document.pdfCacheKey(ref),
      readBinary: (file) => this.document.readBinary(file),
      readText: (file) => this.document.readText(file),
      writeText: (file, text) => this.document.writeText(file, text),
      importFiles: async (files) => {
        if (!this.isReady()) {
          throw new Error(tr(this.ctx, "load.wait", "Please wait until the canvas finishes loading", "请等待画布加载完成"));
        }
        return this.document.importFiles(files, (err) => this.report(err));
      },
      saveScreenshot: async (blob, suggestedName) => {
        if (!this.isReady()) {
          throw new Error(tr(this.ctx, "load.wait", "Please wait until the canvas finishes loading", "请等待画布加载完成"));
        }
        const name = suggestedName || `canvas-shot-${Date.now()}.png`;
        const file = typeof File === "function"
          ? new File([blob], name, { type: "image/png" })
          : { name, type: "image/png", size: blob.size, arrayBuffer: () => blob.arrayBuffer() };
        const items = await this.document.importFiles([file], (err) => this.report(err));
        return items[0]?.file ?? null;
      },
      onManualSave: () => {
        this.auto.reset();
        if (this.studio?.isDirty?.()) this.auto.changed();
      },
      resolveSaveConflict: (error, context) => resolveConflictWithUser(this.ctx, error, context),
      reloadFromDisk: async () => {
        const path = this.document?.source?.path;
        if (!path) return false;
        const data = await this.switchDocument(path);
        this.studio?.load(data.board, data.title, data.format);
        this.updateTitle();
        return true;
      },
      onPreferencesChange: (next, prev) => {
        if (!prev || next.saveMode !== prev.saveMode || next.saveDelay !== prev.saveDelay) {
          this.auto.reset();
        }
      },
      history: {
        list: () => {
          const path = this.document?.source?.path;
          return this.runtime.history.list(path || this.unsavedHistoryKey, Boolean(path));
        },
        record: (board, source) => {
          const path = this.document?.source?.path;
          return this.runtime.history.record(path || this.unsavedHistoryKey, board, source, Boolean(path));
        },
        remove: (id) => {
          const path = this.document?.source?.path;
          return this.runtime.history.remove(path || this.unsavedHistoryKey, id, Boolean(path));
        },
        clear: () => {
          const path = this.document?.source?.path;
          return this.runtime.history.clear(path || this.unsavedHistoryKey, Boolean(path));
        },
      },
      onChange: () => {
        this.revision++;
        this.auto.changed();
      },
      notice: (message, isError = false) => this.notify(message, isError),
    };
    if (resolveMorzAi(this.ctx)) {
      this.ai = createMorzCanvasAi(this.ctx, { viewSignal: this.menuAbort.signal });
      host.ai = this.ai;
    }
    host.openNested = createMorzNestedHost(this.ctx, this, host);
    return host;
  }

  async destroy() {
    if (this.closed) return;
    this.closed = true;
    this.ai?.dispose?.();
    this.ai = null;
    this.auto.destroy();
    if (this.reloadTimer !== undefined) {
      this.ctx.timers?.clear?.(this.reloadTimer);
      this.reloadTimer = undefined;
    }
    this.menuAbort.abort();
    while (this.disposers.length) {
      const fn = this.disposers.pop();
      try { fn(); } catch { /* 清理异常不阻断 */ }
    }
    if (this.savingTask) {
      await this.savingTask.catch(() => {});
    }
    this.runtime.history.dropMemory(this.unsavedHistoryKey);
    this.studio?.destroy?.();
    this.studio = null;
    this.core?.dispose?.();
    this.core = null;
    this.problem?.remove?.();
    this.problem = null;
    this.container?.classList?.remove?.("rc-morz-host");
    this.container?.replaceChildren?.();
  }
}

class MorzPluginRuntime {
  constructor(ctx) {
    this.ctx = ctx;
    this.preferences = normalizePreferences({});
    this.history = createMorzHistory(ctx);
    this.draftStore = ctx?.storage?.scope?.("drafts") ?? null;
    this.drafts = [];
    this.instances = new Map();
    this.embeds = new Set();
    this.lastFocusedKey = null;
    this.pendingNewFormat = null;
    this.seq = 0;
    this.disposers = [];
    this.disposed = false;
  }

  async start() {
    setMorzContext(this.ctx);
    this.preferences = await loadMorzPreferences(this.ctx);
    await this.loadEmergencyDrafts();
    defineMorzSettings(this.ctx);

    if (typeof this.ctx.settings?.onChange === "function") {
      const offSettings = this.ctx.settings.onChange(async () => {
        if (this.disposed) return;
        const prev = this.preferences;
        const next = await loadMorzPreferences(this.ctx);
        const reschedule = next.saveMode !== prev.saveMode || next.saveDelay !== prev.saveDelay;
        this.preferences = next;
        for (const inst of this.instances.values()) {
          inst.updatePreferences(next, reschedule);
        }
      });
      if (typeof offSettings === "function") this.disposers.push(offSettings);
    }

    if (typeof this.ctx.theme?.onChange === "function") {
      const offTheme = this.ctx.theme.onChange(() => {
        if (this.disposed) return;
        for (const inst of this.instances.values()) inst.refreshTheme();
        for (const embed of this.embeds) embed.refreshTheme?.();
      });
      if (typeof offTheme === "function") this.disposers.push(offTheme);
    }

    if (typeof this.ctx.vault?.on === "function") {
      const offModify = this.ctx.vault.on("modify", (info) => {
        const path = typeof info === "string" ? info : info?.path;
        if (!path) return;
        for (const inst of this.instances.values()) inst.onFileModified(path);
      });
      if (typeof offModify === "function") this.disposers.push(offModify);

      const offRename = this.ctx.vault.on("rename", (arg1, arg2) => {
        let oldPath;
        let newPath;
        if (typeof arg1 === "string" && typeof arg2 === "string") {
          // Morz SDK VaultEventCallback: (path: string, oldPath: string | null) => void
          newPath = arg1;
          oldPath = arg2;
        } else if (arg1 && typeof arg1 === "object") {
          oldPath = arg1.oldPath || arg1.from;
          newPath = arg1.newPath || arg1.to || arg1.path;
        }
        if (!oldPath || !newPath) return;
        if (isBoardPath(newPath)) void this.history.rename(oldPath, newPath);
        for (const inst of this.instances.values()) inst.onFileRenamed(oldPath, newPath);
      });
      if (typeof offRename === "function") this.disposers.push(offRename);
    }

    this.registerView();
    this.registerEmbeds();
    this.registerCommandsAndMenus();
  }

  async loadEmergencyDrafts() {
    if (!this.draftStore) return;
    try {
      const saved = await this.draftStore.get("emergency");
      if (Array.isArray(saved)) {
        this.drafts = saved.filter((item) => item && typeof item.board === "object");
      }
    } catch { /* 读取草稿失败不阻断启动 */ }
  }

  pushEmergencyDraft(draft) {
    if (!draft || typeof draft.board !== "object") return;
    this.drafts.push({ ...draft, savedAt: Date.now() });
    void this.persistEmergencyDrafts();
  }

  async persistEmergencyDrafts() {
    if (!this.draftStore) return;
    try {
      const compact = [];
      let budget = 2 * 1024 * 1024;
      for (const item of this.drafts.slice(-5)) {
        const entry = {
          path: item.path ?? null,
          format: item.format ?? "canvas",
          board: item.board,
          notes: item.notes ?? {},
          savedAt: item.savedAt ?? Date.now(),
        };
        const size = JSON.stringify(entry).length;
        if (size <= budget) {
          compact.push(entry);
          budget -= size;
        }
      }
      if (compact.length) await this.draftStore.set("emergency", compact);
      else await this.draftStore.remove("emergency");
    } catch { /* 持久化草稿失败时保留内存副本 */ }
  }

  matchViewInfo(info) {
    if (!info || (info.kind && info.kind !== "plugin")) return null;
    if (info.key && this.instances.has(info.key)) {
      const inst = this.instances.get(info.key);
      if (!inst.closed) return inst;
    }
    if (info.instanceId && this.instances.has(info.instanceId)) {
      const inst = this.instances.get(info.instanceId);
      if (!inst.closed) return inst;
    }
    if (info.file) {
      for (const inst of this.instances.values()) {
        if (!inst.closed && (inst.document?.source?.path === info.file || inst.view?.file === info.file)) {
          return inst;
        }
      }
    }
    return null;
  }

  activeInstance() {
    const active = this.matchViewInfo(this.ctx.views?.active?.());
    if (active) return active;
    if (this.lastFocusedKey && this.instances.has(this.lastFocusedKey)) {
      const focused = this.instances.get(this.lastFocusedKey);
      if (!focused.closed) return focused;
    }
    for (const inst of [...this.instances.values()].reverse()) {
      if (!inst.closed) return inst;
    }
    return null;
  }

  async focusInstance(inst) {
    if (!inst || inst.closed) return false;
    if (this.matchViewInfo(this.ctx.views?.active?.()) === inst) {
      inst.focus();
      return true;
    }
    const listed = typeof this.ctx.views?.list === "function"
      ? (this.ctx.views.list(VIEW_ID) || []).find((entry) => this.matchViewInfo(entry) === inst)
      : null;
    const file = listed?.file || inst.document?.source?.path || inst.view?.file || null;
    const instanceId = listed?.instanceId || inst.view?.instanceId || null;
    if (instanceId) {
      await this.ctx.views.open(VIEW_ID, {
        instanceId,
        title: listed?.title || inst.view?.title || inst.document?.info?.title,
      });
    } else if (file) {
      await this.openBoard(file);
    } else {
      await this.ctx.views.open(VIEW_ID);
    }
    inst.focus();
    return true;
  }

  async openBoard(path = null, format = this.preferences.newFormat) {
    if (path) {
      await this.ctx.views.open(VIEW_ID, { file: path, title: baseName(path) });
      return;
    }
    this.pendingNewFormat = format;
    const id = "new-" + (++this.seq);
    const title = tr(this.ctx, "doc.untitled", "Untitled", "未命名") + "." + format;
    await this.ctx.views.open(VIEW_ID, { instanceId: id, title });
  }

  async recoverDraft() {
    const draft = this.drafts.pop();
    if (!draft) return;
    const format = draft.format || "canvas";
    this.pendingNewFormat = format;
    const id = "recover-" + (++this.seq);
    const title = draft.path ? baseName(draft.path) : tr(this.ctx, "doc.recovered", "Recovered Canvas", "已恢复画布");
    await this.ctx.views.open(VIEW_ID, { instanceId: id, title });
    const inst = this.instances.get(id) || this.activeInstance();
    if (!inst || !inst.studio) {
      this.drafts.push(draft);
      return;
    }
    const doc = new MorzVaultDocument(this.ctx, inst.core, format);
    if (draft.path && await this.ctx.vault.exists?.(draft.path)) {
      try { await doc.read(draft.path); } catch { /* 保留未绑定快照，手动另存即可 */ }
    }
    inst.document = doc;
    inst.studio.load(draft.board, doc.info.title, doc.format, draft.notes || {}, true);
    inst.updateTitle();
    void this.persistEmergencyDrafts();
  }

  registerView() {
    const keymap = {};
    for (const entry of HOST_VIEW_SHORTCUTS) {
      keymap[entry.morzKey] = () => {
        const inst = this.activeInstance();
        if (!inst?.isReady()) return false;
        const activeEl = inst.root?.ownerDocument?.activeElement;
        const focus = classifyFocusTarget(activeEl);
        if (!entry.allowInInput) {
          if (focus === "input" || focus === "blocking-panel") return false;
          if (focus === "side-panel" && entry.action !== "layers" && entry.action !== "backlinks") return false;
          if (focus === "arrange-panel" && !["arrange", "ungroup", "arrange-distribute", "mod-shift-arrow", "undo", "redo"].includes(entry.action)) {
            return false;
          }
        }
        if (!inst.studio) return false;
        if (typeof inst.studio.canHandleShortcut === "function" && !inst.studio.canHandleShortcut(entry.action, entry.value)) return false;
        void inst.studio.action(entry.action, entry.value);
        return true;
      };
    }

    const offView = this.ctx.views.register({
      id: VIEW_ID,
      name: tr(this.ctx, "view.name", "Rune Canvas", "Rune Canvas 画布"),
      icon: ICON,
      accepts: ACCEPTS,
      headerless: true,
      restoreOnReload: true,
      keymap,
      canGoBack: () => Boolean(this.activeInstance()?.studio?.activeChild?.()),
      onBack: () => {
        const inst = this.activeInstance();
        if (!inst?.studio?.activeChild?.()) return false;
        const left = inst.studio.leaveChild?.();
        if (left) {
          const win = inst.root?.ownerDocument?.defaultView;
          win?.dispatchEvent?.(new Event("morz:view-nav"));
        }
        return Boolean(left);
      },
      beforeClose: async (view) => {
        const key = view?.key || view?.instanceId || view?.file;
        const inst = (key && this.instances.get(key))
          || [...this.instances.values()].find((item) => item.view === view || (view?.file && item.view?.file === view.file));
        if (!inst) return true;
        return inst.handleBeforeClose();
      },
      render: (container, view) => {
        const format = this.pendingNewFormat || this.preferences.newFormat || "canvas";
        this.pendingNewFormat = null;
        const inst = new MorzCanvasInstance(this, container, view, format);
        this.instances.set(inst.key, inst);
        this.lastFocusedKey = inst.key;
        void inst.mount().catch((error) => inst.report(error));
        return async () => {
          this.instances.delete(inst.key);
          if (this.lastFocusedKey === inst.key) this.lastFocusedKey = null;
          await inst.destroy();
        };
      },
    });
    if (typeof offView === "function") this.disposers.push(offView);
  }

  registerEmbeds() {
    if (typeof this.ctx.markdown?.embed !== "function") return;
    const offEmbed = this.ctx.markdown.embed(ACCEPTS, async (el, context) => {
      if (this.disposed || !context?.path) return;
      const doc = el.ownerDocument;
      const core = await createCore();
      const boardDoc = new MorzVaultDocument(this.ctx, core, "canvas");
      try {
        const { board, title, format } = await boardDoc.read(context.path);
        if (context.mode === "export") {
          const stats = summarizeBoard(board);
          const card = doc.createElement("div");
          card.className = "rc-morz-export-card";
          const heading = doc.createElement("div");
          heading.className = "rc-morz-export-title";
          heading.textContent = title;
          const meta = doc.createElement("div");
          meta.className = "rc-morz-export-meta";
          meta.textContent = tr(
            this.ctx,
            "embed.exportMeta",
            `${stats.nodes} nodes · ${stats.edges} edges` + (stats.strokes ? ` · ${stats.strokes} strokes` : ""),
            `${stats.nodes} 个节点 · ${stats.edges} 条连线` + (stats.strokes ? ` · ${stats.strokes} 笔迹` : "")
          );
          card.append(heading, meta);
          el.replaceChildren(card);
          core.dispose();
          return;
        }

        const shell = doc.createElement("div");
        shell.className = "rc-morz-embed";
        syncDarkClass(shell, this.ctx.theme?.isDark?.());
        const stage = doc.createElement("div");
        stage.className = "rc-morz-root";
        stage.inert = true;
        syncDarkClass(stage, this.ctx.theme?.isDark?.());

        const openBtn = doc.createElement("button");
        openBtn.type = "button";
        openBtn.className = "rc-morz-embed-open";
        openBtn.textContent = tr(this.ctx, "embed.open", "Open in Rune Canvas", "在 Rune Canvas 中打开");
        openBtn.onclick = (event) => {
          event.stopPropagation();
          void this.openBoard(context.path).catch((err) => {
            this.ctx.ui.notice?.(err instanceof Error ? err.message : String(err), { kind: "error" });
          });
        };

        shell.append(stage, openBtn);
        el.replaceChildren(shell);

        const embedView = {
          core,
          document: boardDoc,
          closed: false,
          getPreferences: () => this.preferences,
        };
        const readOnlyHost = {
          title,
          format,
          readOnly: true,
          preferences: this.preferences,
          resolve: (path) => boardDoc.resolve(path),
          readText: (path) => boardDoc.readText(path),
          readBinary: (path) => boardDoc.readBinary(path),
          pdfPath: (ref) => boardDoc.pdfCacheKey(ref),
          mountNote: (parent, node, initial, hooks) => mountMorzNote(this.ctx, embedView, parent, node, initial, hooks, { readOnly: true }),
        };
        readOnlyHost.openNested = createMorzNestedHost(this.ctx, embedView, readOnlyHost);
        const studio = mount(stage, readOnlyHost, core, { inline: true, ancestors: [context.path] });
        studio.load(board, title, format);

        let cleaned = false;
        let observer = null;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          embedView.closed = true;
          observer?.disconnect?.();
          observer = null;
          this.embeds.delete(handle);
          studio.destroy();
          core.dispose();
        };
        const handle = {
          cleanup,
          refreshTheme: () => {
            const dark = Boolean(this.ctx.theme?.isDark?.());
            syncDarkClass(shell, dark);
            syncDarkClass(stage, dark);
            studio.refreshTheme?.();
          },
        };
        this.embeds.add(handle);

        const MutationObs = doc.defaultView?.MutationObserver ?? hostGlobal().MutationObserver;
        if (typeof MutationObs === "function" && doc.body) {
          observer = new MutationObs(() => {
            if (!shell.isConnected) cleanup();
          });
          observer.observe(doc.body, { childList: true, subtree: true });
        }
      } catch (error) {
        core.dispose();
        throw error;
      }
    });
    if (typeof offEmbed === "function") this.disposers.push(offEmbed);
  }

  registerCommandsAndMenus() {
    const t = (key, en, zh) => tr(this.ctx, key, en, zh);
    const safeRun = (fn) => () => Promise.resolve().then(fn).catch((err) => {
      this.ctx.ui.notice?.(err instanceof Error ? err.message : String(err), { kind: "error" });
    });

    const addCmd = (spec) => {
      const off = this.ctx.ui.command?.(spec);
      if (typeof off === "function") this.disposers.push(off);
    };

    addCmd({
      id: "new-canvas",
      name: t("cmd.newCanvas", "New Canvas", "新建画布"),
      run: safeRun(() => this.openBoard(null, "canvas")),
    });
    addCmd({
      id: "new-excalidraw",
      name: t("cmd.newExcalidraw", "New Excalidraw", "新建 Excalidraw"),
      run: safeRun(() => this.openBoard(null, "excalidraw")),
    });
    addCmd({
      id: "new-excalidraw-md",
      name: t("cmd.newExcalidrawMd", "New Excalidraw Markdown", "新建 Excalidraw Markdown"),
      run: safeRun(() => this.openBoard(null, DRAWING_MD)),
    });
    addCmd({
      id: "open-board",
      name: t("cmd.openBoard", "Open Canvas from Vault", "从库中打开画布"),
      run: safeRun(async () => {
        const picked = await pickVaultItem(
          this.ctx,
          t("picker.board", "Open .canvas, .excalidraw, or .excalidraw.md", "打开 .canvas、.excalidraw 或 .excalidraw.md"),
          (path) => isBoardPath(path)
        );
        if (picked) await this.openBoard(picked);
      }),
    });
    addCmd({
      id: "recover-draft",
      name: t("cmd.recover", "Recover Unsaved Canvas", "恢复未保存的画布"),
      enabled: () => this.drafts.length > 0,
      run: safeRun(() => this.recoverDraft()),
    });

    const hasActiveCanvas = () => Boolean(this.activeInstance()?.isReady());
    addCmd({
      id: "reload",
      name: t("cmd.reload", "Reload Current Canvas", "重新读取当前画布"),
      enabled: () => Boolean(this.activeInstance()?.isReady() && this.activeInstance()?.document?.source?.path),
      run: safeRun(() => this.activeInstance()?.refresh(true)),
    });
    addCmd({
      id: "reveal-file",
      name: t("cmd.revealFile", "Reveal Canvas in File Tree", "在文件列表中显示当前画布"),
      enabled: () => Boolean(this.activeInstance()?.isReady() && this.activeInstance()?.document?.source?.path),
      run: safeRun(() => {
        const path = this.activeInstance()?.document?.source?.path;
        if (path) this.ctx.ui.revealInFileTree?.(path);
      }),
    });

    const studioCommands = [
      ["save", "Save Canvas", "保存画布"],
      ["save-as", "Save Canvas As…", "另存画布"],
      ["save-canvas", "Save As JSON Canvas", "另存为 JSON Canvas"],
      ["save-excalidraw", "Save As Excalidraw", "另存为 Excalidraw"],
      ["save-" + DRAWING_MD, "Save As Excalidraw Markdown", "另存为 Excalidraw Markdown"],
      ["vault-file", "Insert Vault File", "插入库内文件"],
      ["formula", "Insert LaTeX Formula", "插入 LaTeX 公式"],
      ["mermaid", "Insert Mermaid Diagram", "插入 Mermaid 图表"],
      ["pdf", "Insert PDF Page", "插入 PDF 页面"],
      ["fit", "Fit Canvas to View", "适合窗口"],
      ["arrange", "Arrange Selection", "排列组内或选中对象"],
      ["arrange-optimize", "Optimize Selection Layout & Wires", "优化选中对象布局与连线"],
      ["group-selection", "Group Selection", "将所选对象编组"],
      ["ungroup", "Ungroup Selection", "取消分组或拆散笔迹组合"],
      ["select-contents", "Select Group Contents", "选择组内对象"],
      ["history", "View Canvas History", "查看画布历史记录"],
      ["layers", "Toggle Layers Panel", "切换图层与分层面板"],
      ["backlinks", "Toggle Backlinks & Links Panel", "切换反向链接与关联卡片面板"],
      ["toggle-ui", "Toggle Canvas UI", "隐藏或显示画布界面"],
      ["show-all-hidden", "Show All Hidden Elements", "显示全部隐藏元素"],
      ["settings", "Open Canvas Quick Settings", "打开画板快捷设置"],
      ["mindmap-toggle", "Toggle MindMap Mode", "切换脑图模式"],
      ["mindmap-child", "MindMap: Create Child Node", "脑图：创建子节点"],
      ["mindmap-sibling", "MindMap: Create Sibling Node", "脑图：创建兄弟节点"],
      ["mindmap-float", "MindMap: Create Floating Node", "脑图：创建浮动节点"],
      ["mindmap-collapse", "MindMap: Collapse / Expand Subtree", "脑图：折叠或展开子树"],
      ["mindmap-layout", "MindMap: Auto Layout", "脑图：重新整理布局"],
      ["mindmap-select-subtree", "MindMap: Select Subtree", "脑图：选中整棵子树"],
      ["mindmap-split-headings", "MindMap: Split Markdown Headings", "脑图：按 Markdown 标题拆分为脑图"],
      ["mindmap-export-md", "MindMap: Export Markdown Outline", "脑图：导出为 Markdown 大纲"],
      ["search", "Search in Canvas", "画布内搜索"],
      ["card-fold", "Fold / Unfold Selected Cards", "折叠或展开选中卡片"],
      ["card-fold-all", "Fold All Canvas Cards", "全部折叠画布卡片"],
      ["card-expand-all", "Expand All Canvas Cards", "全部展开画布卡片"],
      ["fit-content", "Fit Card Size to Content", "卡片贴合内容尺寸"],
      ["auto-link", "Auto-Link Cards from Wikilinks", "按双链自动补齐连线"],
      ["quick-link", "Quick Link to Canvas Card", "快速连接到画布节点"],
      ["color-brush", "Toggle Continuous Color Brush", "切换连续刷色模式"],
    ];
    for (const [id, en, zh] of studioCommands) {
      addCmd({
        id,
        name: t(`cmd.${id}`, en, zh),
        enabled: hasActiveCanvas,
        run: safeRun(() => this.activeInstance()?.studio?.action?.(id)),
      });
    }

    const hasAi = () => Boolean(resolveMorzAi(this.ctx));
    const canRunAi = () => hasAi() && hasActiveCanvas();
    const aiCommands = [
      ["ai-expand", "expand", "AI: Expand Child Branches", "AI：扩展选中卡片子节点"],
      ["ai-summarize", "summarize", "AI: Summarize Selection", "AI：总结所选卡片或群组"],
      ["ai-mindmap", "generate-mindmap", "AI: Generate MindMap from Topic", "AI：按主题生成画布脑图"],
      ["ai-mindmap-notes", "generate-mindmap-notes", "AI: Generate MindMap with Vault Notes", "AI：结合库内笔记生成脑图"],
      ["ai-mermaid", "mermaid", "AI: Generate Mermaid Diagram", "AI：生成 Mermaid 图表卡片"],
      ["ai-polish", "polish", "AI: Polish or Ask about Card", "AI：润色或提问当前卡片"],
    ];
    for (const [id, actionKey, en, zh] of aiCommands) {
      addCmd({
        id,
        name: t(`cmd.${id}`, en, zh),
        visible: hasAi,
        enabled: canRunAi,
        run: safeRun(() => this.activeInstance()?.studio?.action?.("ai-run", actionKey)),
      });
    }

    if (typeof this.ctx.ui?.ribbon === "function") {
      const offRibbon = this.ctx.ui.ribbon({
        title: t("ribbon.open", "Open or Create Rune Canvas", "打开或新建 Rune Canvas 画布"),
        icon: ICON,
        onClick: safeRun(async () => {
          const currentCanvas = this.matchViewInfo(this.ctx.views?.active?.());
          if (currentCanvas) {
            currentCanvas.focus();
            return;
          }
          const activeDocPath = this.ctx.active?.path?.();
          if (activeDocPath && isBoardPath(activeDocPath)) {
            await this.openBoard(activeDocPath);
            return;
          }
          const existing = this.activeInstance();
          if (existing) {
            await this.focusInstance(existing);
            return;
          }
          await this.openBoard(null, this.preferences.newFormat);
        }),
      });
      if (typeof offRibbon === "function") this.disposers.push(offRibbon);
    }

    if (typeof this.ctx.ui?.fileTreeMenu === "function") {
      const offOpen = this.ctx.ui.fileTreeMenu({
        label: t("menu.openInRune", "Open in Rune Canvas", "用 Rune Canvas 打开"),
        icon: ICON,
        when: "file",
        enabled: (target) => isBoardPath(target?.path),
        run: (target) => {
          if (target?.path) void this.openBoard(target.path);
        },
      });
      if (typeof offOpen === "function") this.disposers.push(offOpen);

      const offCreate = this.ctx.ui.fileTreeMenu({
        label: t("menu.newCanvasHere", "New Rune Canvas Here", "在此处新建 Rune Canvas 画布"),
        icon: "plus",
        when: "folder",
        run: (target) => {
          void this.createBoardInFolder(target?.path || "");
        },
      });
      if (typeof offCreate === "function") this.disposers.push(offCreate);
    }
  }

  async createBoardInFolder(folderPath) {
    try {
      const format = this.preferences.newFormat || "canvas";
      const base = tr(this.ctx, "doc.untitled", "Untitled", "未命名") + "." + format;
      const folder = String(folderPath || "").replace(/^\/+|\/+$/g, "");
      const path = typeof this.ctx.vault.uniquePath === "function"
        ? await this.ctx.vault.uniquePath(folder, base)
        : (folder ? `${folder}/${base}` : base);
      const initialContent = format === "canvas" ? '{"nodes":[],"edges":[]}\n' : "";
      await this.ctx.vault.create(path, initialContent);
      await this.openBoard(path);
    } catch (error) {
      this.ctx.ui.notice?.(error instanceof Error ? error.message : String(error), { kind: "error" });
    }
  }

  async stop() {
    if (this.disposed) return;
    this.disposed = true;
    while (this.disposers.length) {
      const fn = this.disposers.pop();
      try { fn(); } catch { /* 清理不阻断 */ }
    }
    for (const embed of [...this.embeds]) {
      try { embed.cleanup(); } catch { /* 忽略清理异常 */ }
    }
    this.embeds.clear();
    for (const inst of [...this.instances.values()]) {
      try { await inst.destroy(); } catch { /* 忽略清理异常 */ }
    }
    this.instances.clear();
    setMorzContext(null);
  }
}

export async function activate(ctx) {
  if (activeRuntime) {
    await activeRuntime.stop();
    activeRuntime = null;
  }
  const runtime = new MorzPluginRuntime(ctx);
  activeRuntime = runtime;
  try {
    await runtime.start();
    if (typeof ctx.onDispose === "function") {
      ctx.onDispose(() => {
        if (activeRuntime === runtime) {
          activeRuntime = null;
          void runtime.stop();
        }
      });
    }
  } catch (error) {
    activeRuntime = null;
    await runtime.stop();
    throw error;
  }
}

export function deactivate() {
  const runtime = activeRuntime;
  activeRuntime = null;
  if (runtime) return runtime.stop();
}
