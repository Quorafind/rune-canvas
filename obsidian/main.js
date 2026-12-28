import { FileView, FuzzySuggestModal, Modal, Notice, Plugin, Scope } from "obsidian";
import * as obsidianApi from "obsidian";
import { RUNE_ICON_ID, RUNE_ICON_SVG } from "./icon.js";
import { HOST_VIEW_SHORTCUTS, classifyFocusTarget } from "../web/input/keymap.js";
import { mount } from "../web/studio.js";
import { createCore } from "../web/core.js";
import { createPreviewBridge } from "./mermaid-preview.js";
import { editNativeChart } from "./edit-native-chart.js";
import { installSettings } from "./settings.js";
import { openQuickSettingsModal } from "./quick-settings-modal.js";
import { normalizePreferences } from "../web/preferences.js";
import { delayCall, hostGlobal, stopDelay } from "../web/timers.js";
import { autosave } from "./autosave.js";
import { createVaultHistory } from "./history.js";
import { nestedHost } from "./nested.js";
import { buildBaseSampleTemplate, mountBase, openBase } from "./bases.js";
import { collectBacklinks } from "./backlinks.js";
import { hasTemplaterSyntax, renderBaseTemplate } from "./templater.js";
import { hasCachedNativeNote, mountNativeNote } from "./native-note.js";
import { installCanvasMenus, populateMenu, revealFileInExplorer, showCanvasMenu } from "./context-menu.js";
import { buildFolderDropMenu, buildMultiFileDropMenu, categorizeFiles, collectFolderFiles, isVaultFolder } from "./drop-menu.js";
import { installNoteEmbeds } from "./note-embeds.js";
import { renderNoteCanvas } from "./note-preview.js";
import { attachPathSuggest } from "./path-suggest.js";
import { bridgeEditorPaste } from "./paste-bridge.js";
import { DRAWING_MD, VaultDocument, boardStem, canInsert, isBoard, isPdf, newPath, safePath, vaultLink } from "./vault.js";

const VIEW = "rune-canvas";
const ICON = RUNE_ICON_ID;
const EXCALIDRAW = "excalidraw";
const LABELS = {
  canvas: "JSON Canvas",
  excalidraw: "Excalidraw JSON",
  [DRAWING_MD]: "Excalidraw Markdown",
};
const notice = (message, duration = 6000) => new Notice(String(message), duration);
const report = (error) => notice(error instanceof Error ? error.message : error, 9000);
const run = (callback) => () => Promise.resolve().then(callback).catch(report);

function askConflictResolution(app, error, { nested = false } = {}) {
  const code = error?.code;
  if (!["FILE_CONFLICT", "FILE_DELETED", "NOTE_CONFLICT", "LINK_CHANGED"].includes(code)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      resolve(choice);
    };
    const modal = new Modal(app);
    const titles = {
      FILE_CONFLICT: "保存遇到文件冲突",
      FILE_DELETED: "原画布文件已被移除",
      NOTE_CONFLICT: "关联笔记存在外部修改",
      LINK_CHANGED: "嵌入文件引用已变化",
    };
    modal.titleEl.setText(titles[code] || "保存遇到冲突");
    modal.contentEl.createEl("p", { text: error?.message || "目标文件与上次读取时不一致。" });
    const hints = {
      FILE_CONFLICT: "请选择处理方式：覆盖原文件将以当前画布为准写回磁盘；另存为副本可同时保留两个版本。",
      FILE_DELETED: "原文件已被移动或删除。可以直接在原路径重新创建文件，或另存为新路径。",
      NOTE_CONFLICT: "关联 Markdown 笔记已被其他视图修改。可以跳过冲突笔记先保存画布本身，或强制覆盖笔记。",
      LINK_CHANGED: "画布中引用的库内文件已移动或删除。忽略变化后仍可正常保存当前画布。",
    };
    modal.contentEl.createEl("p", { text: hints[code] || "" });
    const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
    const addButton = (text, choice, cls = "") => {
      const btn = buttons.createEl("button", { text, type: "button", cls });
      btn.onclick = () => {
        finish(choice);
        modal.close();
      };
    };
    if (code === "FILE_CONFLICT") {
      addButton("强制覆盖原文件", { action: "retry", options: { forceOverwrite: true } }, "mod-warning");
      if (!nested) addButton("另存为副本", { action: "save-as" }, "mod-cta");
      if (!nested) addButton("重新读取磁盘文件", { action: "reload" });
    } else if (code === "FILE_DELETED") {
      addButton("重新创建并保存", { action: "retry", options: { forceOverwrite: true } }, "mod-cta");
      if (!nested) addButton("另存为新路径", { action: "save-as" });
    } else if (code === "NOTE_CONFLICT") {
      addButton("仅保存画布（跳过冲突笔记）", { action: "retry", options: { skipConflictingNotes: true } }, "mod-cta");
      addButton("强制覆盖笔记并保存", { action: "retry", options: { forceOverwriteNotes: true } }, "mod-warning");
      if (!nested) addButton("另存为副本", { action: "save-as" });
    } else if (code === "LINK_CHANGED") {
      addButton("忽略引用变化并保存", { action: "retry", options: { allowChangedLinks: true } }, "mod-cta");
      if (!nested) addButton("另存为副本", { action: "save-as" });
    }
    addButton("取消", null);
    modal.onClose = () => finish(null);
    modal.open();
  });
}

function askFinishRecordingModal(app, targetName) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      resolve(choice);
    };
    const modal = new Modal(app);
    modal.titleEl.setText("当前正在录音");
    modal.contentEl.createEl("p", {
      text: `当前画布仍在录音中，是否结束录音并继续用 ${targetName} 打开？`,
    });
    const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
    const addButton = (text, choice, cls = "") => {
      const btn = buttons.createEl("button", { text, type: "button", cls });
      btn.onclick = () => {
        finish(choice);
        modal.close();
      };
    };
    addButton("结束并保存录音", "save", "mod-cta");
    addButton("放弃录音并打开", "discard", "mod-warning");
    addButton("取消", null);
    modal.onClose = () => finish(null);
    modal.open();
  });
}

function choose(app, title, items) {
  if (!items.length) {
    notice("库内没有符合条件的文件");
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    class Picker extends FuzzySuggestModal {
      getItems() { return items; }
      getItemText(item) { return item.path; }
      onChooseItem(item) { resolve(item); }
      onClose() {
        super.onClose();
        // 某些版本先关闭候选框，再将选择交给 onChooseItem。
        queueMicrotask(() => resolve(null));
      }
    }
    const picker = new Picker(app);
    picker.setPlaceholder(title);
    picker.open();
  });
}

function chooseBoard(app) {
  return choose(app, "打开 .canvas、.excalidraw 或 .excalidraw.md",
    app.vault.getFiles().filter((file) => isBoard(file, app)));
}

function askNewNotePath(app, document, preferences) {
  let folder = "";
  let initial = "未命名笔记.md";
  try {
    folder = document.resolveNewNoteFolder(preferences);
    initial = document.availableNotePath(folder, "未命名笔记");
  } catch (error) {
    report(error);
    return Promise.resolve(null);
  }
  const defaultFileName = initial.slice(initial.lastIndexOf("/") + 1);
  return new Promise((resolve) => {
    let settled = false;
    let submitting = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const modal = new Modal(app);
    modal.modalEl?.classList?.add?.("rc-obsidian-modal-wide");
    modal.titleEl.setText("新建 Markdown 笔记");
    const form = modal.contentEl.createEl("form");
    form.createEl("p", { text: "输入笔记名称或库内相对路径（若文件夹不存在将自动创建）。" });
    const input = form.createEl("input", {
      type: "text",
      cls: "rc-ask-path-input",
      attr: { "aria-label": "新笔记路径" },
    });
    input.value = initial;
    const detachSuggest = attachPathSuggest(input, app, { format: "md", defaultFileName });
    const buttons = form.createDiv({ cls: "modal-button-container" });
    buttons.createEl("button", { text: "取消", type: "button" }).onclick = () => modal.close();
    const submitBtn = buttons.createEl("button", { text: "创建并插入", type: "submit", cls: "mod-cta" });
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (submitting) return;
      submitting = true;
      submitBtn.disabled = true;
      try {
        const file = await document.createVaultNote({
          requestedPath: input.value,
          text: "",
          preferences,
        });
        finish({ path: file.path, text: "" });
        modal.close();
      } catch (error) {
        report(error);
        submitting = false;
        submitBtn.disabled = false;
        input.focus();
      }
    };
    modal.onClose = () => {
      detachSuggest();
      finish(null);
    };
    modal.open();
    input.focus();
    const start = initial.lastIndexOf("/") + 1;
    const end = initial.toLowerCase().endsWith(".md") ? initial.length - 3 : initial.length;
    input.setSelectionRange(start, Math.max(start, end));
  });
}

function askPath(app, document, format) {
  const source = document.source?.path;
  const folder = app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? "").path;
  const prefix = !folder || folder === "/" ? "" : folder + "/";
  const stem = source ? boardStem(source) : prefix + "未命名";
  let name = `${stem}.${format}`;
  for (let suffix = 1; app.vault.getAbstractFileByPath(name); suffix++) {
    name = `${stem} ${suffix}.${format}`;
  }
  return new Promise((resolve) => {
    const modal = new Modal(app);
    modal.modalEl?.classList?.add?.("rc-obsidian-modal-wide");
    modal.titleEl.setText("另存为 " + LABELS[format]);
    const form = modal.contentEl.createEl("form");
    form.createEl("p", { text: "输入库内相对路径。请选择已有文件夹和新文件名。" });
    const input = form.createEl("input", { type: "text", cls: "rc-ask-path-input", attr: { "aria-label": "新文件路径" } });
    input.value = name;
    const defaultFileName = name.slice(name.lastIndexOf("/") + 1);
    const detachSuggest = attachPathSuggest(input, app, { format, defaultFileName });
    const note = format === EXCALIDRAW
      ? "本地图片会嵌入新文件。"
      : "内嵌媒体将保存为库内独立附件。";
    form.createEl("p", { text: note + "编辑过的关联笔记仍会保存到原文件。" });
    const buttons = form.createDiv({ cls: "modal-button-container" });
    buttons.createEl("button", { text: "取消", type: "button" }).onclick = () => modal.close();
    buttons.createEl("button", { text: "创建并保存", type: "submit", cls: "mod-cta" });
    form.onsubmit = (event) => {
      event.preventDefault();
      try {
        resolve(newPath(app.vault, input.value, format));
        modal.close();
      } catch (error) {
        report(error);
        input.focus();
      }
    };
    modal.onClose = () => {
      detachSuggest();
      resolve(null);
    };
    modal.open();
    input.focus();
    input.setSelectionRange(name.lastIndexOf("/") + 1, name.lastIndexOf("."));
  });
}

function eligible(app, file) {
  return (canInsert(file, app) || isBoard(file, app)) &&
    typeof file.getRealPath !== "function" && app.vault.getFileByPath(safePath(file.path)) === file;
}

// app:// 媒体地址含机器本地路径。仅以路径后缀查询库索引，且须与 Vault 发出的完整 URL 一致。
// 忽略缓存时间戳，不信任 HTML 的 alt、标题或不同库中的同名文件。
function resourceFile(app, uri) {
  const key = (url) => url.host + decodeURIComponent(url.pathname);
  const path = decodeURIComponent(uri.pathname).split("/");
  for (let i = 1; i < path.length; i++) {
    const relative = path.slice(i).join("/");
    if (/[:\\]/.test(relative)) continue;
    const file = app.vault.getFileByPath(relative);
    if (!file || !eligible(app, file)) continue;
    const expected = new URL(app.vault.getResourcePath(file));
    if (expected.protocol === "app:" && key(expected) === key(uri)) return file;
  }
  return null;
}

function fromLink(app, raw, source) {
  let ref = raw.trim();
  if (!ref || ref.startsWith("#")) return null;
  if (/^(?:app|obsidian):\/\//i.test(ref)) {
    const uri = new URL(ref);
    if (uri.username || uri.password) return null;
    if (uri.protocol === "app:") {
      if (uri.host !== "obsidian.md") return resourceFile(app, uri);
      ref = decodeURIComponent(uri.pathname.slice(1));
    } else {
      const params = uri.searchParams;
      if (uri.host !== "open" || (params.has("vault") && params.get("vault") !== app.vault.getName())) return null;
      ref = params.get("file");
    }
  } else {
    const wiki = /^!?\[\[(.+?)\]\]$/.exec(ref);
    const md = /^!?\[.*\]\((.+)\)$/.exec(ref);
    if (wiki) ref = wiki[1].split("|")[0];
    if (md) ref = decodeURIComponent(md[1]);
  }
  return ref ? vaultLink(app, ref.split("#")[0], source) : null;
}

// 仅采纳能解析为同一 TFile 的 PDF 片段。PDF 坐标顺序为左、下、右、上。
function droppedAttachment(app, file, source, transfer, origin) {
  const item = { file: file.path };
  const base = file.extension.toLowerCase()==="base";
  if (!isPdf(file) && !base) return item;
  const html = transfer?.getData("text/html") ?? "";
  const refs = [origin, transfer?.getData("text/uri-list"), transfer?.getData("text/plain"),
    html.match(/\sdata-href=["']([^"']+)["']/i)?.[1]?.replaceAll("&amp;", "&")];
  for (const raw of refs.filter(Boolean)) {
    for (const line of raw.split(/\r?\n/)) {
      try {
        if (fromLink(app, line, source) !== file) continue;
        // Wiki 别名常含字面量 100%，不能把孤立的百分号当作 URI 转义。
        const decoded = decodeURIComponent(line.replace(/%(?![0-9a-f]{2})/ig, "%25"));
        const fragment = decoded.split("#")[1]?.split(/[|\])]/)[0].trim();
        if (!fragment) continue;
        if (base) return {...item,subpath:"#"+fragment};
        const params = new URLSearchParams(fragment);
        if (!params.has("page") && !params.has("rect")) continue;
        const page = Number(params.get("page") ?? 1);
        if (!Number.isInteger(page) || page < 1 || page > 0xffffffff) continue;
        const fields = params.get("rect")?.split(",");
        const rect = fields?.map(Number);
        if (rect && (rect.length !== 4 || fields.some((s) => !s.trim()) || !rect.every(Number.isFinite) ||
            rect[0] >= rect[2] || rect[1] >= rect[3])) continue;
        return { ...item, page, rect: rect ?? null };
      } catch {
        // 含无效转义的链接不改变已验证的文件身份。
      }
    }
  }
  return item;
}

// 与原版 Excalidraw 相同的内部拖放兼容通道。dragManager 未列入 Obsidian 公开接口，
// 只读取当前拖动对象并核对库内身份，宿主没有该字段时使用标准 DragEvent 数据。
function internalFiles(app) {
  const drag = app.dragManager?.draggable;
  const files = drag?.type === "files" ? drag.files
    : ["link", "file"].includes(drag?.type) ? [drag.file] : [];
  return (files ?? []).filter((file) => !isVaultFolder(file) && eligible(app, file));
}

function internalFolders(app) {
  const drag = app.dragManager?.draggable;
  const raw = drag?.type === "folder" ? [drag.file]
    : drag?.type === "files" ? (drag.files ?? [])
    : ["link", "file"].includes(drag?.type) ? [drag.file] : [];
  const seen = new Set();
  const folders = [];
  for (const item of raw) {
    if (!isVaultFolder(item) || seen.has(item.path)) continue;
    const verified = app.vault?.getFolderByPath?.(item.path) ?? app.vault?.getAbstractFileByPath?.(item.path);
    if (verified && isVaultFolder(verified)) {
      seen.add(verified.path);
      folders.push(verified);
    }
  }
  return folders;
}

function droppedFolders(app, transfer) {
  const internal = internalFolders(app);
  if (internal.length) return internal;
  if (!transfer) return [];
  try {
    const text = transfer.getData("text/plain")?.trim();
    if (!text || transfer.files?.length) return [];
    const seen = new Set();
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      const clean = line.trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
      if (!clean || seen.has(clean)) continue;
      const candidate = app.vault?.getFolderByPath?.(clean);
      if (candidate && isVaultFolder(candidate)) {
        seen.add(candidate.path);
        out.push(candidate);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function droppedFiles(app, transfer, source) {
  if (!transfer) return [];
  try {
    const internal = internalFiles(app);
    const uri = transfer.getData("text/uri-list")?.trim();
    const text = transfer.getData("text/plain")?.trim();
    const html = transfer.getData("text/html") ?? "";
    const address = html.match(/<(?:a|img)\b[^>]*?\s(?:href|src)=["']([^"']+)["']/i)?.[1];
    const lines = uri || (/^\w+:\/\//.test(text) ? text : address);
    if (lines) {
      const checked = lines.split(/\r?\n/).map((line) => fromLink(app, line, source))
        .filter((file) => eligible(app, file));
      if (internal.length > 1 && checked.length && checked.every((file) => internal.includes(file))) {
        return internal;
      }
      return [...new Set(checked)];
    }
    if (internal.length) return internal;
    if (!text || transfer.files?.length) return [];
    return text.split(/\r?\n/).map((line) => fromLink(app, line, source)).filter((file) => eligible(app, file));
  } catch {
    return [];
  }
}

// Chromium 快速跨分栏释放时可能只发 dragenter 和 dragend。缺少 drop 时只提供确认，
// 按钮独立于绘图层，钢笔、荧光笔或抓手模式也能点击。
function quickDrop(view, root, surface) {
  let entry, origin, originalItem, blocked = false, prompt, timer;
  const listen = (type, handler) => view.registerDomEvent(surface, type, handler, true);
  function dismiss() {
    stopDelay(root.ownerDocument, timer);
    prompt?.remove();
    prompt = null;
  }
  function cancel() {
    entry = origin = originalItem = null;
    blocked = true;
    dismiss();
  }
  listen("dragstart", (event) => {
    cancel();
    blocked = false;
    if (!event.isTrusted) return;
    const el = event.target?.closest?.("a[href],img[src],video[src]");
    const uri = el?.getAttribute("href") || el?.getAttribute("src");
    if (!uri?.startsWith("app://")) return;
    try {
      const source = view.app.workspace.getActiveFile()?.path ?? "";
      origin = fromLink(view.app, uri, source);
      if (!origin) blocked = true;
      else originalItem = droppedAttachment(view.app, origin, source, event.dataTransfer,
        el.getAttribute("data-href") || uri);
    } catch {
      blocked = true;
    }
  });
  listen("dragend", (event) => {
    const held = entry;
    entry = origin = originalItem = null;
    blocked = false;
    if (!event.isTrusted || !held || event.dataTransfer?.dropEffect !== "none" ||
        view.closed || view.document !== held.doc) return;
    const { clientX: x, clientY: y } = event;
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !root.contains(root.ownerDocument.elementFromPoint(x, y))) return;
    const { file, path, doc, source } = held;
    dismiss();
    const box = prompt = root.createDiv({ cls: "rune-drop-confirm" });
    box.setAttribute("data-interactive", "");
    const confirm = box.createEl("button", { type: "button", text: "插入 " + file.name, cls: "rune-drop-confirm-ok", attr: { title: path } });
    const close = box.createEl("button", { type: "button", text: "×", cls: "rune-drop-confirm-close", attr: { "aria-label": "取消插入" } });
    const rect = root.getBoundingClientRect();
    box.setCssStyles({
      left: Math.max(8, Math.min(x - rect.left + 12, rect.width - box.offsetWidth - 8)) + "px",
      top: Math.max(8, Math.min(y - rect.top + 12, rect.height - box.offsetHeight - 8)) + "px",
    });
    box.onpointerdown = (e) => e.stopPropagation();
    close.onclick = dismiss;
    confirm.onclick = () => {
      if (prompt !== box) return;
      dismiss();
      if (view.closed || !view.studio || view.document !== doc || doc.source?.path !== source ||
          view.app.vault.getFileByPath(path) !== file || !canInsert(file, view.app)) return;
      view.app.workspace.setActiveLeaf(view.leaf, { focus: true });
      view.studio.insertFiles([held.item], x, y);
    };
    timer = delayCall(root.ownerDocument, dismiss, 20_000);
  });
  listen("pointerdown", (event) => {
    if (prompt && !prompt.contains(event.target)) dismiss();
  });
  listen("keydown", (event) => { if (event.key === "Escape") cancel(); });
  listen("blur", (event) => { if (event.target === surface) cancel(); });
  view.registerEvent(view.app.workspace.on("active-leaf-change", (leaf) => {
    if (prompt && leaf !== view.leaf) dismiss();
  }));
  return {
    enter(event) {
      if (blocked || !event.isTrusted || !view.studio) return;
      try {
        const files = internalFiles(view.app);
        const file = files[0] ?? origin;
        if (files.length > 1 || (origin && file !== origin) || !eligible(view.app, file) ||
            !canInsert(file, view.app)) return;
        const item = originalItem ?? { file: file.path };
        entry = { file, item, path: file.path, doc: view.document, source: view.document.source?.path };
      } catch {
        cancel();
      }
    },
    disarm() { if (entry) cancel(); },
    cancel,
  };
}

class CanvasView extends FileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.allowNoFile = true;
    this.plugin = plugin;
    this.auto = autosave(this);
    this.unsavedHistoryKey = "unsaved:" + Math.random().toString(36).slice(2);
    this.pending = plugin.openRequests.get(leaf);
    this.mounted = new Promise((resolve) => { this.signalMount = resolve; });
    this.loadedDocument = false;
    this.navigation = true;
    this.revision = 0;
    this.baseSnapshots = new Map();
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "Enter", (event) => {
      if (event?.defaultPrevented || event?.isComposing) return;
      if (event?.target?.closest?.(".rc-shape-input,.rc-edge-input")) {
        if (!this.isReady()) return false;
        event?.preventDefault?.();
        event?.stopPropagation?.();
        this.studio?.flushEdit?.();
        this.root?.querySelector?.(".rc-stage")?.focus?.({ preventScroll: true });
        return false;
      }
      if (event?.target?.closest?.(".rc-prompt-input")) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        event.target.closest?.("form")?.requestSubmit?.();
        return false;
      }
      return undefined;
    });
    for (const entry of HOST_VIEW_SHORTCUTS) {
      this.scope.register(entry.modifiers, entry.key, (event) => {
        if (event?.defaultPrevented || event?.isComposing) return;
        const focus = classifyFocusTarget(event?.target);
        if (!entry.allowInInput) {
          if (focus === "input" || focus === "blocking-panel") return;
          if (focus === "side-panel" && entry.action !== "layers" && entry.action !== "backlinks") return;
          if (focus === "arrange-panel" && !["arrange", "ungroup", "arrange-distribute", "mod-shift-arrow", "undo", "redo"].includes(entry.action)) {
            return;
          }
        }
        if (!this.isReady()) return entry.allowInInput ? false : undefined;
        if (!this.studio) return undefined;
        if (typeof this.studio.canHandleShortcut === "function" && !this.studio.canHandleShortcut(entry.action, entry.value)) return undefined;
        event?.preventDefault?.();
        event?.stopPropagation?.();
        run(() => this.studio.action(entry.action, entry.value))();
        return false;
      });
    }
    this.addAction?.("help-circle", "画布操作与快捷键指南", () => {
      if (this.isReady()) run(() => this.studio.action("help"))();
    });
    this.addAction?.("sliders-horizontal", "打开 Rune Canvas 全局设置", () => {
      this.plugin.openSettings();
    });
  }

  getViewType() { return VIEW; }
  getDisplayText() { return this.document?.info.title ?? "Rune Canvas"; }
  getIcon() { return ICON; }

  syncHeader() {
    const file = this.document?.source?.file ?? null;
    const changed = this.file !== file;
    this.file = file;
    if (changed && this.app.workspace.activeLeaf === this.leaf) this.app.workspace.trigger?.("file-open", file);
    const title = this.getDisplayText();
    this.titleEl?.setText?.(title);
    this.leaf?.updateHeader?.();
    if (this.leaf?.tabHeaderInnerTitleEl?.setText) {
      this.leaf.tabHeaderInnerTitleEl.setText(title);
    }
  }

  isReady() {
    return !!this.studio && this.loadedDocument && !this.loading && !this.closed;
  }

  // 供命令、状态显示及其他插件查询，返回值不含可写文档或界面句柄。
  getActivity() {
    if (!this.isReady()) return null;
    const { nodes, edges, runeInk } = this.studio.serialize();
    return Object.freeze({
      path: this.document.source?.path ?? null,
      format: this.document.format,
      dirty: this.studio.isDirty(),
      recording: this.studio.isRecording(),
      busy: !!this.busy,
      nodes: nodes?.length ?? 0,
      edges: edges?.length ?? 0,
      strokes: runeInk?.length ?? 0,
    });
  }

  getState() {
    if (!this.loadedDocument || this.loading) return this.pending ?? {};
    return { path: this.document.source?.path, file: this.file?.path, format: this.document.format };
  }

  async setState(state, result) {
    const incoming = this.plugin.openRequests.get(this.leaf) ?? state ?? {};
    this.pending = { ...incoming, path: incoming.path ?? incoming.file };
    // 只有完成 Rune 的加载后才让 Obsidian 把该文件当作活动文件。
    await super.setState({ ...state, file: this.file?.path }, result);
    if (this.studio) await this.restore(this.pending);
  }

  // Obsidian 有时先返回已揭示的 leaf，稍后才结束 setState。合并同一请求，
  // 打开期间让整个编辑区域 inert，避免用户在临时空画布上编辑或保存。
  async restore(state = {}) {
    const key = state.path || state.format || "canvas";
    if (this.loading?.key === key) return this.loading.done;
    if (this.loading) await this.loading.done;
    if (!this.studio || this.closed || this.studio.isDirty() || this.busy) return;
    if (this.loadedDocument && (!state.path || state.path === this.document.source?.path)) return;
    const task = { key };
    this.loading = task;
    this.contentEl.inert = true;
    this.problem?.remove();
    this.problem = null;
    if (this.root) this.root.hidden = false;
    task.done = this.loadState(state).finally(() => {
      if (this.loading === task) {
        this.loading = null;
        this.contentEl.inert = false;
        if (!this.closed && !this.loadedDocument && this.loadError) this.showLoadError(state);
      }
    });
    return task.done;
  }

  showLoadError(state) {
    // 错误时隐藏尚未绑定文档的临时编辑器，留下始终可点的重试入口。
    if (this.root) this.root.hidden = true;
    const panel = this.contentEl.createDiv({ cls: "rc-load-error" });
    this.problem = panel;
    panel.setAttribute("role", "alert");
    panel.createEl("h3", { text: "暂时无法打开画布" });
    panel.createEl("p", { text: this.loadError?.message || "请检查画布文件。" });
    panel.createEl("p", { text: "文件未被改动。可以修复内容后再次读取。" });
    const retry = panel.createEl("button", { text: "重新读取", cls: "mod-cta" });
    retry.onclick = run(() => this.restore(state));
  }

  async loadState(state) {
    try {
      const file = state?.path ? this.app.vault.getFileByPath(safePath(state.path)) : null;
      if (state?.path && !isBoard(file, this.app)) throw new Error(`无法打开 ${state.path}`);
      const data = await this.switchDocument(file, state?.format);
      this.studio?.load(data.board, data.title, data.format);
      this.loadedDocument = true;
      this.loadError = null;
      this.syncHeader();
    } catch (error) {
      this.loadError = error;
      if (!this.plugin.openRequests.has(this.leaf) && !this.closed) report(error);
    }
  }

  async whenReady(state) {
    await this.mounted;
    if (this.loading) await this.loading.done;
    if (this.loadError) throw this.loadError;
    if (!this.loadedDocument && !this.closed) await this.restore(state);
    if (this.loadError) throw this.loadError;
    if (!this.isReady() || (state.path && state.path !== this.document.source?.path)) {
      throw new Error("画布已关闭或切换，未完成打开操作");
    }
  }

  async switchDocument(file = null, format = this.plugin.preferences.newFormat) {
    if (this.busy) throw new Error("请等待当前文件操作完成");
    if (this.studio?.isRecording()) throw new Error("请先结束录音");
    const revision = ++this.revision;
    const next = new VaultDocument(this.app, this.core, format);
    const data = file ? await next.read(file) : { ...next.info, board: { nodes: [], edges: [] } };
    if (revision !== this.revision || !this.studio || this.studio.isRecording() || this.busy) {
      throw new Error("当前画布已发生变化，已取消切换");
    }
    this.quickDrop?.cancel();
    this.auto.reset();
    this.baseSnapshots?.clear?.();
    this.document = next;
    return data;
  }

  async refresh(force = false) {
    const doc = this.document;
    const source = doc?.source;
    if (!source || !this.isReady()) return;
    if (this.busy || this.studio.isDirty() || this.studio.isRecording()) {
      if (force) throw new Error("请先结束录音并保存本地更改，再重新读取文件");
      return;
    }
    const revision = this.revision;
    if (!force && await this.app.vault.read(source.file) === source.raw) return;
    if (revision !== this.revision || doc !== this.document || this.closed) return;
    const data = await this.switchDocument(source.file);
    this.studio?.load(data.board, data.title, data.format);
    this.syncHeader();
  }

  onFileRenamed(file, oldPath) {
    if (this.closed) return;
    if (this.pending?.path === oldPath) this.pending = { ...this.pending, path: file.path };
    const affected = this.document?.onRename?.(file, oldPath);
    if (!affected) return;
    if (this.document?.source?.file === file) {
      this.studio?.rename?.(this.document.info.title, this.document.format);
      this.syncHeader();
      this.app.workspace.requestSaveLayout();
    }
  }

  onNoteChanged(file, fragment) {
    if (!this.isReady() || this.busy) return;
    const document = this.document;
    if (this.studio.refreshNotes?.((ref) => {
      try { return document.fileFor(ref) === file; } catch { return false; }
    }, fragment)) document.notes.delete(file.path);
    this.studio.refreshBacklinks?.();
  }

  onFileChanged(file) {
    if (/^(md|markdown)$/i.test(file.extension)) this.onNoteChanged(file, false);
    const doc = this.contentEl?.ownerDocument;
    if (!this.closed && !this.loadedDocument && this.pending?.path === file.path) {
      stopDelay(doc, this.reloadTimer);
      this.reloadTimer = delayCall(doc, run(async () => {
        if (this.loading) await this.loading.done;
        if (this.closed || this.pending?.path !== file.path) return;
        if (!this.loadedDocument) await this.restore(this.pending);
        else if (this.document.source?.file === file) await this.refresh();
      }), 150);
      return;
    }
    if (file !== this.document?.source?.file || this.busy || this.closed) return;
    this.studio?.refreshBacklinks?.();
    stopDelay(doc, this.reloadTimer);
    this.reloadTimer = delayCall(doc, run(() => this.refresh()), 150);
  }

  async prepareForExternalOpen(targetName, requiredFormat = null) {
    if (!this.studio || !this.isReady()) return false;
    await this.studio.waitSaving?.()?.catch?.(() => {});
    if (this.closed || !this.studio) return false;
    if (this.busy) throw new Error("文件操作进行中，请稍后再试");
    this.studio.flushEdit?.();

    if (this.studio.isRecording()) {
      const choice = await askFinishRecordingModal(this.app, targetName);
      if (!choice || this.closed || !this.studio) return false;
      if (typeof this.studio.finishRecording === "function") {
        const ok = await this.studio.finishRecording(choice);
        if (!ok || this.closed || !this.studio) return false;
      } else {
        this.studio.recording = false;
      }
    }

    if (!this.document?.source?.file) {
      if (requiredFormat === "canvas" && this.document?.format === "canvas") {
        if (typeof this.studio.save === "function") {
          const saved = await this.studio.save("canvas", true);
          if (!saved || !this.document?.source?.file) return false;
        } else {
          return false;
        }
      } else {
        return false;
      }
    }

    if (this.studio.isDirty()) {
      if (typeof this.studio.saveAll === "function") {
        const saved = await this.studio.saveAll();
        if (!saved || this.studio.isDirty()) return false;
      } else if (typeof this.studio.save === "function") {
        const saved = await this.studio.save(this.document.format, false);
        if (!saved || this.studio.isDirty()) return false;
      } else {
        const res = await this.save(
          this.studio.serialize(),
          this.document.format,
          false,
          this.studio.drafts?.() ?? {},
        );
        if (res === false) return false;
        this.studio.dirty = false;
      }
    }
    return !this.closed && Boolean(this.studio) && !this.busy && !this.studio.isDirty() && !this.studio.isRecording();
  }

  async openInNativeCanvas() {
    if (!this.document || this.document.format !== "canvas") {
      throw new Error("请先将当前画布保存为 JSON Canvas (.canvas)");
    }
    if (!(await this.prepareForExternalOpen("Obsidian 原生白板", "canvas"))) return;
    const doc = this.document;
    if (!doc?.source?.file || doc.format !== "canvas") return;
    const { path } = doc.source;
    await doc.check(doc.source);
    if (doc !== this.document || !this.studio || this.busy || this.studio.isDirty() || this.studio.isRecording()) {
      throw new Error("当前画布已变化，已取消切换");
    }
    this.plugin.nativeCanvasBypass?.set?.(this.leaf, path);
    await this.leaf.setViewState({ type: "canvas", active: true, state: { file: path } });
    await this.app.workspace.revealLeaf(this.leaf);
  }

  async openInExcalidraw() {
    const docEl = this.contentEl?.ownerDocument;
    const ea = docEl?.defaultView?.ExcalidrawAutomate ?? hostGlobal().ExcalidrawAutomate;
    if (!ea?.isExcalidrawFile) throw new Error("请先启用 Obsidian 的 Excalidraw 插件");
    if (!this.document?.source || this.document.format === "canvas") {
      throw new Error("请先另存为 Excalidraw Markdown");
    }
    if (!(await this.prepareForExternalOpen("原版 Excalidraw"))) return;
    const doc = this.document;
    if (!doc?.source || doc.format === "canvas") return;
    const { file, path } = doc.source;
    await doc.check(doc.source);
    // 新建后的 YAML 索引异步更新，等待原版确认文件可识别。
    for (let i = 0; i < 20 && !ea.isExcalidrawFile(file); i++) {
      await new Promise((resolve) => delayCall(docEl, resolve, 50));
    }
    if (!ea.isExcalidrawFile(file)) throw new Error("原版 Excalidraw 尚未识别该文件，请检查文件属性");
    if (doc !== this.document || !this.studio || this.busy || this.studio.isDirty() || this.studio.isRecording()) {
      throw new Error("当前画布已变化，已取消切换");
    }
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(EXCALIDRAW).find((leaf) =>
      leaf.getViewState().state?.file === path
    );
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: EXCALIDRAW, active: true, state: { file: path } });
    await workspace.revealLeaf(leaf);
    if (![EXCALIDRAW, "excalidraw-loading"].includes(leaf.view.getViewType())) {
      throw new Error("原版 Excalidraw 未能打开此画布，Rune 标签页仍保留");
    }
    this.plugin.charts?.schedule(leaf);
  }

  async save(board, format, as, drafts, automatic = false, options = {}) {
    if (!this.isReady()) throw new Error("画布未完成加载，无法保存");
    if (this.busy) throw new Error("文件操作进行中，请稍后再试");
    this.busy = true;
    const task = (async () => {
      const doc = this.document;
      const copy = as || !doc.source || format !== doc.format;
      const target = copy ? await askPath(this.app, doc, format) : null;
      if (!this.studio || (copy && !target)) return false;
      const result = await doc.save(board, format, target, drafts, options);
      this.syncHeader();
      this.app.workspace.requestSaveLayout();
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

  async revealFile(ref = null) {
    if (!this.document) throw new Error("当前画布尚未加载");
    const file = ref ? this.document.fileFor(ref) : this.document.source?.file;
    if (!file) throw new Error(ref ? "库内未找到该文件" : "当前画布尚未保存到库内文件");
    await revealFileInExplorer(this.app, file);
  }

  /** 从 metadataCache.resolvedLinks 汇总指向目标卡片/画板的文件，以及目标文件自身链接到的文件。 */
  backlinksFor(ref = null, board = false) {
    const doc = this.document;
    if (!doc) return { incoming: [], outgoing: [] };
    const target = ref ? doc.fileFor(ref) : board ? doc.source?.file : null;
    if (!target) return { incoming: [], outgoing: [] };
    return collectBacklinks(this.app.metadataCache?.resolvedLinks || {}, target.path, doc.source?.path ?? "");
  }

  async openVaultPath(path) {
    if (!this.isReady()) throw new Error("画布未完成加载");
    const file = this.app.vault.getFileByPath(safePath(path));
    if (!file || (!isBoard(file, this.app) && !eligible(this.app, file))) {
      throw new Error(`库内未找到 ${path}`);
    }
    await this.app.workspace.openLinkText(file.path, this.document.source?.path ?? "", true);
  }

  async pickVaultFile(baseOnly=false) {
    const doc=this.document;
    const item = await choose(this.app, baseOnly?"插入 Bases 数据库":"插入白板、Bases、笔记、PDF、图片或音视频",
      this.app.vault.getFiles().filter((file) => canInsert(file, this.app) && file!==doc.source?.file &&
        (!baseOnly||file.extension.toLowerCase()==="base")));
    if(item&&this.document===doc&&this.isReady()&&this.app.vault.getFileByPath(item.path)===item)return item.path;
    return null;
  }

  async insert() {
    const path=await this.pickVaultFile();
    if (path) this.studio?.insertFiles([{file:path}]);
  }

  onPaneMenu(menu, source) {
    super.onPaneMenu?.(menu, source);
    if (!this.isReady()) return;
    const act = (command) => () => this.studio?.action(command);
    const items = [];
    if (this.document?.source?.file) {
      items.push({ title: "在文件列表中显示", icon: "folder-search", run: () => this.revealFile() });
      if (this.document.format === "canvas") {
        items.push({ title: "用 Obsidian 原生白板打开", icon: "layout-grid", run: () => this.openInNativeCanvas() });
      }
      items.push(null);
    }
    items.push(
      {
        title: "插入",
        icon: "plus",
        submenu: [
          { title: "新建卡片", icon: "file-plus-2", run: act("note") },
          { title: "新建 Markdown 笔记", icon: "file-plus", run: act("markdown-note") },
          { title: "库内文件", icon: "paperclip", run: act("vault-file") },
          { title: "Bases 数据库", icon: "database", run: act("base") },
          null,
          { title: "LaTeX 公式", icon: "sigma", run: act("formula") },
          { title: "Mermaid 图表", icon: "workflow", run: act("mermaid") },
          { title: "PDF 页面", icon: "file-text", run: act("pdf") },
        ],
      },
      {
        title: "另存为",
        icon: "file-output",
        submenu: [
          { title: "JSON Canvas (.canvas)", icon: "file", run: act("save-canvas") },
          { title: "Excalidraw (.excalidraw)", icon: "file", run: act("save-excalidraw") },
          { title: "Excalidraw Markdown (.excalidraw.md)", icon: "file-text", run: act("save-" + DRAWING_MD) },
        ],
      },
      null,
      { title: "保存画布", icon: "save", run: act("save") },
      { title: "适合窗口", icon: "maximize", run: act("fit") },
      { title: "历史记录", icon: "history", run: act("history") },
      {
        title: "设置",
        icon: "sliders-horizontal",
        submenu: [
          { title: "画板快捷设置", icon: "settings", run: act("settings") },
          { title: "Rune Canvas 全局设置", icon: "sliders-horizontal", run: () => this.plugin.openSettings() },
        ],
      },
    );
    populateMenu(menu, items);
  }

  host() {
    const host={
      ...this.document.info,
      get identity() { return this.document?.source?.path ?? null; },
      pickVaultFile: (baseOnly) => this.pickVaultFile(baseOnly),
      revealFile: (ref) => this.revealFile(ref),
      openBase: node=>openBase(this,node),
      mountBase: (parent, node, hooks) => {
        const handle = mountBase(this, parent, node, {
          onData: (snapshot) => {
            this.baseSnapshots.set(node.id, snapshot);
            hooks?.onData?.(snapshot);
            this.studio?.notifyBaseData?.(node.id, snapshot);
          },
        });
        return {
          ...handle,
          destroy: () => {
            this.baseSnapshots.delete(node.id);
            handle.destroy();
            this.studio?.notifyBaseData?.(node.id, null);
          },
        };
      },
      hasDynamicSyntax: (text) => hasTemplaterSyntax(text),
      sampleDynamicTemplate: (baseIds = []) => {
        const snap = (baseIds || []).map((id) => this.baseSnapshots.get(id)).find(Boolean) ?? null;
        return buildBaseSampleTemplate(snap);
      },
      renderDynamicCard: async (node, rawText, baseIds = []) => {
        const snapshots = (baseIds || []).map((id) => this.baseSnapshots.get(id)).filter(Boolean);
        if (baseIds?.length && !snapshots.length) return null;
        const isMd = node?.type === "file" && /\.(?:md|markdown)$/i.test(node.file || "");
        const targetFile = isMd ? (this.document?.fileFor?.(node.file) ?? null) : null;
        try {
          return await renderBaseTemplate(this.app, rawText, snapshots, {
            targetFile,
            sourcePath: targetFile?.path || this.document?.source?.path || "",
          });
        } catch (err) {
          const msg = (err instanceof Error ? err.message : String(err || "解析失败")).replace(/\r?\n/g, " ");
          return `> [!danger] 动态模板解析错误\n> \`${msg}\``;
        }
      },
      mountNote: (parent,node,initial,hooks,options)=>mountNativeNote(this,parent,node,initial,hooks,options),
      hasCachedNote: (node, initial) => hasCachedNativeNote(this, this.contentEl?.ownerDocument, node, initial),
      createCardNote: (text) => this.document.createSharedNote(text, this.plugin.preferences),
      createVaultNote: () => askNewNotePath(this.app, this.document, this.plugin.preferences),
      parseCardReference: (text) => this.document.noteReference(text),
      cardReference: (node) => {
        const { path } = this.document.fileFor(node.file);
        if (/[[\]#|]/.test(path)) throw new Error("文件名含有不能用于双链的字符");
        return `![[${path}${node.subpath || ""}]]`;
      },
      openNote: (node) => this.app.workspace.openLinkText(
        this.document.fileFor(node.file).path + node.subpath, this.document.source?.path ?? "", true
      ),
      contextMenu:(event,items,onClose)=>showCanvasMenu(this.app,event,items,onClose),
      getExternalViews: () => {
        const list = [];
        if (this.document?.format === "canvas") {
          list.push({ title: "用 Obsidian 原生白板打开", icon: "layout-grid", run: () => this.openInNativeCanvas() });
        }
        list.push({ title: "用原版 Excalidraw 打开", icon: "pencil-ruler", run: () => this.openInExcalidraw() });
        return list;
      },
      preferences: this.plugin.preferences,
      getEdgeStyleMenuConfig: () => this.plugin.getCanvasStyleMenuSettings?.() ?? null,
      openSettings: () => this.plugin.openSettings(),
      openQuickSettings: (session) => openQuickSettingsModal(this.app, session),
      onManualSave: () => {
        this.auto.reset();
        // 手动保存期间若用户继续编辑导致仍有未保存改动，立刻恢复自动保存计时。
        if (this.studio?.isDirty?.()) this.auto.changed();
      },
      resolveSaveConflict: (error, context) => askConflictResolution(this.app, error, context),
      reloadFromDisk: async () => {
        const file = this.document?.source?.file;
        if (!file) return false;
        const data = await this.switchDocument(file);
        this.studio?.load(data.board, data.title, data.format);
        this.syncHeader();
        return true;
      },
      onPreferencesChange: (next, prev) => {
        if (!prev || next.saveMode !== prev.saveMode || next.saveDelay !== prev.saveDelay) this.auto.reset();
      },
      history: {
        list: () => {
          const path = this.document?.source?.path;
          return this.plugin.history.list(path || this.unsavedHistoryKey, !!path);
        },
        record: (board, source) => {
          const path = this.document?.source?.path;
          return this.plugin.history.record(path || this.unsavedHistoryKey, board, source, !!path);
        },
        remove: (id) => {
          const path = this.document?.source?.path;
          return this.plugin.history.remove(path || this.unsavedHistoryKey, id, !!path);
        },
        clear: () => {
          const path = this.document?.source?.path;
          return this.plugin.history.clear(path || this.unsavedHistoryKey, !!path);
        },
      },
      saveWithNotes: true,
      open: async () => {
        const file = await chooseBoard(this.app);
        if (!file) return null;
        const data = await this.switchDocument(file);
        this.syncHeader();
        this.app.workspace.requestSaveLayout();
        return data;
      },
      new: async () => {
        const data = await this.switchDocument();
        this.syncHeader();
        this.app.workspace.requestSaveLayout();
        return data;
      },
      save: (...args) => this.save(...args),
      resolve: (file) => this.document.resolve(file),
      pdfPath: (ref) => this.document.pdfResource(ref).path,
      readBinary: (file) => this.document.readBinary(file),
      pickPdf: async () => {
        const doc = this.document;
        const file = await choose(this.app, "选择库内 PDF 文件", this.app.vault.getFiles().filter(isPdf));
        if (!file || !this.isReady() || this.document !== doc) return null;
        if (!eligible(this.app, file) || !isPdf(file)) throw new Error("选中的 PDF 已移动或删除");
        return file.path;
      },
      readText: (file, subpath) => this.document.readText(file, subpath),
      writeText: (file, text) => this.document.writeText(file, text),
      getResolvedLinks: () => {
        const raw = this.app.metadataCache?.resolvedLinks || {};
        const out = {};
        for (const [source, targets] of Object.entries(raw)) {
          if (targets && typeof targets === "object") out[source] = Object.keys(targets);
        }
        return out;
      },
      getBacklinks: (options) => this.backlinksFor(options?.path ?? null, Boolean(options?.board)),
      openVaultPath: (path) => this.openVaultPath(path),
      writeCardClipboard: async (payload, text) => {
        this.plugin.cardClipboard = payload && payload.version === 1 ? payload : null;
        if (!text) return true;
        const win = this.contentEl?.ownerDocument?.defaultView ?? hostGlobal();
        const write = win?.navigator?.clipboard?.writeText;
        if (typeof write !== "function") return false;
        try {
          await write.call(win.navigator.clipboard, text);
          return true;
        } catch {
          return false;
        }
      },
      readCardClipboard: () => this.plugin.cardClipboard ?? null,
      importFiles: async (files) => {
        if (!this.isReady()) throw new Error("请等待画布加载完成");
        return this.document.importFiles(files, report);
      },
      saveScreenshot: async (blob, suggestedName) => {
        const name = suggestedName || `canvas-shot-${Date.now()}.png`;
        const file = new File([blob], name, { type: "image/png" });
        const items = await this.document.importFiles([file], report);
        return items[0]?.file ?? null;
      },
      handlePaste: (event) => bridgeEditorPaste(this, event, {
        onInsert: (items) => this.studio?.insertFiles?.(items),
        fallbackImport: async (files) => {
          if (!this.isReady()) return;
          const items = await this.document.importFiles(files, report);
          if (items.length) this.studio?.insertFiles?.(items);
        },
        reportError: report,
      }),
      pin: async (pinned) => {
        this.leaf.setPinned(pinned);
        return pinned;
      },
      onChange: () => { this.revision++; this.auto.changed(); },
      notice: (message, isError = false) => notice(message, isError ? 10_000 : 6000),
    };
    host.openNested=nestedHost(this,host);
    return host;
  }

  async onOpen() {
    this.contentEl.inert = true;
    try {
      await this.mountEditor();
      if (this.pending && this.studio) await this.restore(this.pending);
    } catch (error) {
      this.loadError = error;
      if (!this.plugin.openRequests.has(this.leaf)) report(error);
    } finally {
      this.signalMount();
    }
  }

  async mountEditor() {
    this.core = await createCore();
    if (this.closed) {
      this.core.dispose();
      return;
    }
    this.document = new VaultDocument(this.app, this.core);
    this.contentEl.empty();
    this.contentEl.addClass("rc-obsidian-content");
    const root = this.contentEl.createDiv({ cls: "rc-obsidian-root" });
    this.root = root;
    this.studio = mount(root, this.host(), this.core);
    this.syncHeader();
    // 在宿主工作区接收事件之前声明目标，只接管当前画布内的拖放。
    const surface = root.ownerDocument?.defaultView ?? root;
    const inside = (event) => this.isReady() && !event.target?.closest?.(".rc-base-content") &&
      (surface === root || event.composedPath().includes(root));
    this.quickDrop = quickDrop(this, root, surface);
    const accept = (event) => {
      if (event.type === "dragover") this.quickDrop.disarm();
      if (!inside(event) || !event.dataTransfer) return;
      if (event.type === "dragenter") this.quickDrop.enter(event);
      const transfer = event.dataTransfer;
      const types = Array.from(transfer.types);
      const internal = types.includes("obsidian/drag-id") || !!this.app.dragManager?.draggable;
      if (!internal && !types.some((type) => ["text/plain", "text/uri-list", "text/html", "Files"].includes(type))) return;
      event.preventDefault();
      transfer.dropEffect = "copy";
      if (internal || !types.includes("Files")) event.stopImmediatePropagation();
    };
    this.registerDomEvent(surface, "dragenter", accept, true);
    this.registerDomEvent(surface, "dragover", accept, true);
    if (surface !== root) {
      this.registerDomEvent(surface, "blur", () => this.auto.leave());
    }
    if (root.ownerDocument?.addEventListener) {
      this.registerDomEvent(root.ownerDocument, "visibilitychange", () => {
        if (root.ownerDocument.hidden) this.auto.leave();
      });
    }
    this.registerDomEvent(surface, "drop", (event) => {
      this.quickDrop.disarm();
      if (!inside(event)) return;
      const source = this.document.source?.path ?? "";
      const currentFile = this.document.source?.file ?? null;
      const folders = droppedFolders(this.app, event.dataTransfer);
      const items = droppedFiles(this.app, event.dataTransfer, source);
      if (!folders.length && !items.length && !event.dataTransfer?.types?.includes("obsidian/drag-id")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const clientX = event.clientX;
      const clientY = event.clientY;
      const transfer = event.dataTransfer;
      const insertChosen = (chosenFiles, dropOptions = undefined) => {
        if (!chosenFiles?.length || this.closed || !this.isReady()) return;
        const attachments = [...new Set(chosenFiles)]
          .filter((file) => file !== currentFile && canInsert(file, this.app))
          .map((file) => droppedAttachment(this.app, file, source, transfer));
        if (!attachments.length) return;
        this.app.workspace.setActiveLeaf(this.leaf, { focus: true });
        if (dropOptions) this.studio.insertFiles(attachments, clientX, clientY, undefined, dropOptions);
        else this.studio.insertFiles(attachments, clientX, clientY);
      };

      if (folders.length) {
        const extraFiles = [...new Set(items)].filter((file) => file !== currentFile && canInsert(file, this.app));
        const directFiles = [
          ...extraFiles,
          ...collectFolderFiles(folders, this.app, { recursive: false, excludeFile: currentFile }),
        ];
        const recursiveFiles = [
          ...extraFiles,
          ...collectFolderFiles(folders, this.app, { recursive: true, excludeFile: currentFile }),
        ];
        const menu = buildFolderDropMenu(
          {
            folders,
            direct: categorizeFiles(directFiles, this.app),
            recursive: categorizeFiles(recursiveFiles, this.app),
            defaultGroupMode: this.plugin.preferences?.dropGroupMode ?? "folder",
          },
          (chosen, opts) => insertChosen(chosen, { sourceKind: "folder", ...opts }),
        );
        if (menu.empty) {
          notice("所选文件夹内没有可插入画布的文件");
          return;
        }
        if (!showCanvasMenu(this.app, event, menu.items)) {
          insertChosen(directFiles.length ? directFiles : recursiveFiles, {
            sourceKind: "folder",
            groupLabel: menu.folderLabel,
          });
        }
        return;
      }

      if (!items.length) return;
      const board = items.find((file) => isBoard(file, this.app) && file.extension.toLowerCase() !== "canvas");
      if (board) {
        run(() => this.plugin.openTab(board))();
        return;
      }
      const uniqueFiles = [...new Set(items)].filter((file) => file !== currentFile && canInsert(file, this.app));
      if (!uniqueFiles.length) return;
      const multiMenu = buildMultiFileDropMenu(
        categorizeFiles(uniqueFiles, this.app),
        (chosen) => insertChosen(chosen),
      );
      if (multiMenu && showCanvasMenu(this.app, event, multiMenu)) {
        return;
      }
      insertChosen(uniqueFiles);
    }, true);
    this.addAction("paperclip", "插入库内文件", run(() => this.insert()));
    this.addAction("pencil-ruler", "用原版 Excalidraw 打开", run(() => this.openInExcalidraw()));
  }

  async onClose() {
    if (this.closing) return;
    this.closing = true;
    this.auto.destroy();
    this.quickDrop?.cancel();
    stopDelay(this.contentEl?.ownerDocument, this.reloadTimer);
    try {
      if (this.savingTask) await this.savingTask.catch(() => {});
      await this.studio?.waitSaving?.()?.catch?.(() => {});
      this.studio?.cancelGesture?.();
      this.studio?.flushEdit?.();
      if (this.studio?.isRecording()) notice("未结束的录音已取消");
      let dirty = Boolean(this.studio?.isOwnDirty?.() ?? this.studio?.isDirty());
      const prefs = normalizePreferences(this.studio?.preferences?.() ?? this.plugin.preferences);
      const canSaveOnClose = dirty && prefs.saveOnClose && this.loadedDocument && !this.loading &&
        !this.busy && Boolean(this.document?.source?.file) &&
        !this.studio?.isRecovered?.() && !this.studio?.isRecording() && !this.studio?.activeChild?.();
      let closeSaveError = null;
      if (canSaveOnClose) {
        try {
          const board = this.studio.serialize();
          const drafts = this.studio.drafts();
          await this.document.save(board, this.document.format, null, drafts);
          dirty = false;
          const path = this.document.source?.path;
          if (path && this.plugin.history?.record) {
            await Promise.resolve(this.plugin.history.record(path, board, "auto", true)).catch(() => {});
          }
        } catch (error) {
          closeSaveError = error;
          notice("关闭时自动保存失败：" + (error instanceof Error ? error.message : String(error)), 10_000);
        }
      }
      if (dirty && this.studio) {
        this.plugin.drafts.push({
          document: this.document,
          path: this.document?.source?.path ?? null,
          format: this.document?.format ?? "canvas",
          board: this.studio.serialize(),
          notes: this.studio.drafts(),
        });
        void this.plugin.persistEmergencyDrafts?.();
        const reason = closeSaveError
          ? "自动保存失败（" + (closeSaveError.message || closeSaveError) + "）"
          : !this.document?.source?.file ? "新画布尚未指定保存路径"
          : this.studio?.activeChild?.() ? "子画布处于展开状态"
          : !prefs.saveOnClose ? "已关闭“关闭时自动保存”"
          : "存在未提交更改";
        notice(`画布尚未保存（${reason}）。可通过命令“恢复未保存的画布”找回本次编辑。`, 9000);
      }
    } finally {
      this.closed = true;
      this.baseSnapshots?.clear?.();
      this.plugin.history?.dropMemory(this.unsavedHistoryKey);
      this.signalMount();
      this.studio?.destroy();
      this.studio = null;
      this.core?.dispose();
      this.contentEl.empty();
    }
  }
}

export default class RuneCanvasPlugin extends Plugin {
  openSettings() {
    const page = this.app.setting;
    if (page?.open && page.openTabById) {
      page.open();
      page.openTabById(this.manifest.id);
    } else notice("请从 Obsidian 设置打开 Rune Canvas");
  }

  async updatePreferences(patch) {
    const next = normalizePreferences({ ...this.preferences, ...patch });
    const data = { ...this.savedData, preferences: next };
    await this.saveData(data);
    this.savedData = data;
    const wasIntercepting = Boolean(this.preferences?.openCanvasByDefault);
    const reschedule = next.saveMode !== this.preferences.saveMode || next.saveDelay !== this.preferences.saveDelay;
    this.preferences = next;
    if (!wasIntercepting && next.openCanvasByDefault) {
      // 刚开启开关时豁免当前已打开的原生白板标签页，避免突然强行中断用户正在查看的旧标签。
      for (const leaf of this.app.workspace.getLeavesOfType?.("canvas") ?? []) {
        const p = leaf.view?.file?.path ?? leaf.getViewState?.()?.state?.file;
        if (typeof p === "string" && p) this.nativeCanvasBypass?.set?.(leaf, p);
      }
    }
    for (const { view } of this.app.workspace.getLeavesOfType(VIEW)) {
      if (!(view instanceof CanvasView)) continue;
      if (reschedule) view.auto.reset();
      view.studio?.updatePreferences?.(next);
    }
  }

  async persistEmergencyDrafts() {
    try {
      const compact = [];
      let budget = 2 * 1024 * 1024;
      for (const item of this.drafts.slice(-5)) {
        const entry = {
          path: item.path ?? item.document?.source?.path ?? null,
          format: item.format ?? item.document?.format ?? "canvas",
          board: item.board,
          notes: item.notes ?? {},
          savedAt: Date.now(),
        };
        const size = JSON.stringify(entry).length;
        if (size <= budget) {
          compact.push(entry);
          budget -= size;
        }
      }
      const nextData = { ...this.savedData, emergencyDrafts: compact.length ? compact : undefined };
      if (!compact.length) delete nextData.emergencyDrafts;
      await this.saveData(nextData);
      this.savedData = nextData;
    } catch { /* 插件数据写入失败时至少保留内存草稿 */ }
  }

  onunload() {
    for (const { view } of this.app.workspace.getLeavesOfType(VIEW)) {
      view.auto?.destroy();
      if (view instanceof CanvasView && !view.closed && view.studio?.isOwnDirty?.()) {
        try {
          view.studio.flushEdit?.();
          this.drafts.push({
            document: view.document,
            path: view.document?.source?.path ?? null,
            format: view.document?.format ?? "canvas",
            board: view.studio.serialize(),
            notes: view.studio.drafts(),
          });
        } catch { /* 卸载清理不阻断 */ }
      }
    }
    if (this.drafts?.length) void this.persistEmergencyDrafts();
    this.nativeEditor?.abort();
    this.charts?.cancel();
    this.charts = null;
  }

  getActivity() {
    return this.app.workspace.getActiveViewOfType(CanvasView)?.getActivity() ?? null;
  }

  async openTab(file = null, format = this.preferences.newFormat) {
    const { workspace } = this.app;
    const existing = file && workspace.getLeavesOfType(VIEW).find((leaf) =>
      leaf.getViewState().state?.path === file.path
    );
    const leaf = existing || workspace.getLeaf("tab");
    const state = { path: file?.path, format };
    if (!existing) this.openRequests.set(leaf, state);
    try {
      if (!existing) await leaf.setViewState({ type: VIEW, active: true, state });
      await workspace.revealLeaf(leaf);
      if (!(leaf.view instanceof CanvasView)) throw new Error("无法创建 Rune Canvas 标签页");
      const view = leaf.view;
      await view.whenReady(state);
      if (existing) await view.refresh();
      return view;
    } finally {
      if (!existing) this.openRequests.delete(leaf);
    }
  }

  async recover() {
    const draft = this.drafts.pop();
    if (!draft) return;
    try {
      const view = await this.openTab();
      if (draft.document) {
        view.document = draft.document;
        view.document.core = view.core;
      } else {
        const doc = new VaultDocument(this.app, view.core, draft.format || "canvas");
        if (draft.path) {
          const file = this.app.vault.getFileByPath(draft.path);
          if (file) {
            try { await doc.read(file); } catch { /* 保留未绑定快照，手动另存即可 */ }
          }
        }
        view.document = doc;
      }
      const { title, format } = view.document.info;
      view.studio.load(draft.board, title, format, draft.notes, true);
      view.syncHeader?.();
      this.app.workspace.requestSaveLayout();
      void this.persistEmergencyDrafts();
    } catch (error) {
      this.drafts.push(draft);
      throw error;
    }
  }

  getCanvasStyleMenuSettings() {
    const live = this.app.plugins?.plugins?.["canvas-style-menu"]?.settings;
    if (live && typeof live === "object") return live;
    return this.csmSettingsCache ?? null;
  }

  async loadCanvasStyleMenuCache() {
    try {
      const adapter = this.app.vault?.adapter;
      if (!adapter?.read) return;
      const configDir = this.app.vault?.configDir;
      if (!configDir) return;
      const path = `${configDir}/plugins/canvas-style-menu/data.json`;
      if (typeof adapter.exists === "function" && !(await adapter.exists(path))) return;
      const raw = await adapter.read(path);
      if (typeof raw !== "string" || !raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        this.csmSettingsCache = parsed;
        for (const { view } of this.app.workspace.getLeavesOfType(VIEW)) {
          if (view instanceof CanvasView) view.studio?.refreshEdgeStyleMenu?.();
        }
      }
    } catch { /* 未安装或配置文件不可读时静默回退内置默认配置 */ }
  }

  async maybeInterceptNativeCanvasLeaf(leaf) {
    if (!leaf || !this.preferences?.openCanvasByDefault || this.redirectingLeaves?.has(leaf)) return false;
    const viewType = leaf.view?.getViewType?.() ?? leaf.getViewState?.()?.type;
    if (viewType !== "canvas") {
      if (viewType && viewType !== "empty") this.nativeCanvasBypass?.delete?.(leaf);
      return false;
    }
    const rawPath = leaf.view?.file?.path ?? leaf.getViewState?.()?.state?.file;
    if (typeof rawPath !== "string" || !rawPath) return false;
    let cleanPath;
    try {
      cleanPath = safePath(rawPath, { allowDotDir: true });
    } catch {
      return false;
    }
    if (this.nativeCanvasBypass?.get?.(leaf) === cleanPath) return false;
    this.nativeCanvasBypass?.delete?.(leaf);
    const file = this.app.vault.getFileByPath(cleanPath);
    if (!isBoard(file, this.app) || file.extension?.toLowerCase?.() !== "canvas") return false;
    this.redirectingLeaves.add(leaf);
    const state = { path: file.path, format: "canvas" };
    this.openRequests.set(leaf, state);
    try {
      const active = this.app.workspace.activeLeaf === leaf;
      await leaf.setViewState({ type: VIEW, active, state });
      if (leaf.view instanceof CanvasView) await leaf.view.whenReady(state);
      return true;
    } catch (error) {
      report(error);
      return false;
    } finally {
      this.openRequests.delete(leaf);
      this.redirectingLeaves.delete(leaf);
    }
  }

  async onload() {
    if (typeof obsidianApi.addIcon === "function") {
      obsidianApi.addIcon(RUNE_ICON_ID, RUNE_ICON_SVG);
    }
    this.savedData = await this.loadData() ?? {};
    this.csmSettingsCache = null;
    this.nativeCanvasBypass = new WeakMap();
    this.redirectingLeaves = new WeakSet();
    void this.loadCanvasStyleMenuCache();
    this.preferences = normalizePreferences(this.savedData.preferences);
    this.history = createVaultHistory(this);
    installSettings(this);
    this.drafts = Array.isArray(this.savedData.emergencyDrafts)
      ? this.savedData.emergencyDrafts.filter((item) => item && typeof item.board === "object")
      : [];
    // 跨画布卡片复制使用插件级内存；标签页之间共享，不写入库内文件。
    this.cardClipboard = null;
    this.charts = createPreviewBridge();
    this.openRequests = new WeakMap();
    this.registerView(VIEW, (leaf) => new CanvasView(leaf, this));
    const { workspace } = this.app;
    let previous = workspace.activeLeaf;
    this.registerEvent(workspace.on("active-leaf-change", (leaf) => {
      if (previous !== leaf && previous?.view instanceof CanvasView) previous.view.auto.leave();
      previous = leaf;
      if (this.nativeEditor && leaf !== this.editLeaf) this.nativeEditor.abort();
      this.charts?.schedule(leaf);
      void this.maybeInterceptNativeCanvasLeaf(leaf);
    }));
    this.registerEvent(workspace.on("file-open", () => {
      this.charts.schedule(workspace.activeLeaf);
      void this.maybeInterceptNativeCanvasLeaf(workspace.activeLeaf);
    }));
    this.registerEvent(workspace.on("layout-change", () => {
      if (!this.preferences?.openCanvasByDefault) return;
      for (const leaf of workspace.getLeavesOfType?.("canvas") ?? []) {
        void this.maybeInterceptNativeCanvasLeaf(leaf);
      }
    }));
    this.registerEvent(workspace.on("css-change", () => {
      for (const leaf of workspace.getLeavesOfType(VIEW)) {
        if (leaf.view instanceof CanvasView) leaf.view.studio?.refreshTheme?.();
      }
      this.charts?.schedule(workspace.activeLeaf);
    }));
    workspace.onLayoutReady?.(() => this.charts?.schedule(workspace.activeLeaf));
    const activeView = () => {
      const view = workspace.getActiveViewOfType(CanvasView);
      return view?.isReady() ? view : null;
    };
    const activeFile = () => {
      const view = activeView();
      return view ? view.document?.source?.file : workspace.getActiveFile();
    };
    this.addRibbonIcon(ICON, "用 Rune Canvas 打开当前画布或新建画布", run(() => {
      const file = activeFile();
      return this.openTab(isBoard(file, this.app) ? file : null);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (workspace.activeLeaf?.view?.file === file) this.charts.schedule(workspace.activeLeaf);
      for (const leaf of workspace.getLeavesOfType(VIEW)) {
        if (leaf.view instanceof CanvasView) leaf.view.onFileChanged(file);
      }
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (isBoard(file, this.app)) void this.history.rename(oldPath, file.path);
      for (const leaf of workspace.getLeavesOfType(VIEW)) {
        if (leaf.view instanceof CanvasView) {
          leaf.view.onFileRenamed(file, oldPath);
          leaf.view.studio?.refreshBacklinks?.();
        }
      }
    }));
    const metadata = this.app.metadataCache;
    if (typeof metadata?.on === "function") {
      this.registerEvent(metadata.on("resolved", () => {
        for (const leaf of workspace.getLeavesOfType(VIEW)) {
          if (leaf.view instanceof CanvasView) leaf.view.studio?.refreshBacklinks?.();
        }
      }));
    }
    installCanvasMenus(this);
    installNoteEmbeds(this,(container,file,signal)=>renderNoteCanvas(this,container,file,signal));

    this.addCommand({ id: "new-canvas", name: "新建画布", callback: run(() => this.openTab()) });
    this.addCommand({ id: "preferences", name: "打开全局设置", callback: () => this.openSettings() });
    this.addCommand({ id: "new-excalidraw", name: "新建 Excalidraw", callback: run(() => this.openTab(null, "excalidraw")) });
    this.addCommand({ id: "new-excalidraw-md", name: "新建 Excalidraw Markdown", callback: run(() => this.openTab(null, DRAWING_MD)) });
    this.addCommand({ id: "open", name: "从库中打开画布", callback: run(async () => {
      const file = await chooseBoard(this.app);
      if (file) await this.openTab(file);
    }) });
    const contextual = (id, name, current, action) => this.addCommand({
      id, name, checkCallback: (checking) => {
        const target = current();
        if (!target) return false;
        if (!checking) run(() => action(target))();
        return true;
      },
    });
    contextual("open-active", "打开当前画布文件", () => isBoard(activeFile(), this.app) && activeFile(), (file) => this.openTab(file));
    contextual("open-in-native-canvas", "用 Obsidian 原生白板打开当前画布",
      () => activeView()?.document?.source?.file && activeView()?.document?.format === "canvas" && activeView(),
      (view) => view.openInNativeCanvas());
    contextual("open-in-excalidraw", "用原版 Excalidraw 打开当前画布", activeView, (view) => view.openInExcalidraw());
    contextual("edit-native-mermaid", "编辑原版 Excalidraw 中选中的 Mermaid 图表",
      () => !this.nativeEditor && workspace.activeLeaf?.view?.getViewType?.() === EXCALIDRAW && workspace.activeLeaf,
      async (leaf) => {
        this.editLeaf = leaf;
        this.nativeEditor = new AbortController();
        try {
          if (await editNativeChart(leaf.view, this.nativeEditor.signal) && workspace.activeLeaf === leaf)
            this.charts?.schedule(leaf);
        } finally {
          this.editLeaf = this.nativeEditor = null;
        }
      });
    contextual("reload", "重新读取当前画布", () => activeView()?.document?.source && activeView(), (view) => view.refresh(true));
    contextual("reveal-file", "在文件列表中显示当前画布", () => activeView()?.document?.source?.file && activeView(), (view) => view.revealFile());
    contextual("save-excalidraw-md", "另存为 Excalidraw Markdown", activeView, (view) => view.studio.action("save-" + DRAWING_MD));
    contextual("recover", "恢复未保存的画布", () => this.drafts.length, () => this.recover());
    contextual("insert-vault-file", "插入库内文件", activeView, (view) => view.insert());
    const canvasCommand = (id, name, actionName, actionValue = undefined) => this.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        const view = activeView();
        if (!view) return false;
        const doc = view.root?.ownerDocument;
        const focus = doc ? classifyFocusTarget(doc.activeElement) : "canvas";
        if ((focus === "input" || focus === "blocking-panel") && actionName !== "save" && actionName !== "save-as") {
          return false;
        }
        if (!checking) run(() => view.studio.action(actionName, actionValue))();
        return true;
      },
    });
    for (const [id, name, actionName, actionValue] of [
      ["save", "保存画布", "save"],
      ["save-as", "另存画布", "save-as"],
      ["save-canvas", "另存为 JSON Canvas", "save-canvas"],
      ["save-excalidraw", "另存为 Excalidraw", "save-excalidraw"],
      ["undo", "撤销画布操作", "undo"],
      ["redo", "重做画布操作", "redo"],
      ["select-all", "全选画布对象", "select-all"],
      ["duplicate", "创建所选对象副本", "duplicate"],
      ["delete-selection", "删除所选对象", "delete"],
      ["group-selection", "将所选对象编组", "group-selection"],
      ["ungroup", "取消分组并保留内容", "ungroup"],
      ["select-contents", "选择组内对象", "select-contents"],
      ["arrange", "排列组内或选中对象", "arrange"],
      ["arrange-optimize", "优化选中对象布局与连线", "arrange-optimize"],
      ["align-left", "对齐：左对齐", "arrange-align", "left"],
      ["align-center-x", "对齐：水平居中", "arrange-align", "center-x"],
      ["align-right", "对齐：右对齐", "arrange-align", "right"],
      ["align-top", "对齐：顶对齐", "arrange-align", "top"],
      ["align-center-y", "对齐：垂直居中", "arrange-align", "center-y"],
      ["align-bottom", "对齐：底对齐", "arrange-align", "bottom"],
      ["distribute-horizontal", "分布：水平等距分布", "arrange-distribute", "distribute-x"],
      ["distribute-vertical", "分布：垂直等距分布", "arrange-distribute", "distribute-y"],
      ["bring-to-front", "层级：移到最上层", "front"],
      ["send-to-back", "层级：移到最下层", "back"],
      ["hide-selection", "隐藏所选图层", "hide-selection"],
      ["show-all-hidden", "显示全部隐藏元素", "show-all-hidden"],
      ["markdown-note", "新建 Markdown 笔记卡片", "markdown-note"],
      ["text-to-note", "将选中文本卡转为 Markdown 笔记", "text-to-note"],
      ["insert-link", "插入网页链接", "link"],
      ["import-attachment", "导入外部附件", "import"],
      ["formula", "插入 LaTeX 公式", "formula"],
      ["mermaid", "插入 Mermaid 图表", "mermaid"],
      ["pdf", "插入 PDF 页面", "pdf"],
      ["base", "插入 Bases 数据库", "base"],
      ["record", "开始或结束录音", "record"],
      ["fit", "适合窗口", "fit"],
      ["zoom-in", "放大画布视图", "plus"],
      ["zoom-out", "缩小画布视图", "minus"],
      ["zoom-reset", "重置画布缩放为 100%", "one"],
      ["history", "查看画布历史记录", "history"],
      ["layers", "切换图层与分层面板", "layers"],
      ["backlinks", "反向链接与关联卡片面板", "backlinks"],
      ["toggle-ui", "隐藏或显示画布界面", "toggle-ui"],
      ["settings", "打开画板快捷设置", "settings"],
      ["open-help", "查看画布操作与快捷键指南", "help"],
      ["mindmap-toggle", "切换脑图模式", "mindmap-toggle"],
      ["mindmap-child", "脑图：创建子节点", "mindmap-child"],
      ["mindmap-sibling", "脑图：创建兄弟节点", "mindmap-sibling"],
      ["mindmap-float", "脑图：创建浮动节点", "mindmap-float"],
      ["mindmap-collapse", "脑图：折叠或展开子树", "mindmap-collapse"],
      ["mindmap-layout", "脑图：重新整理布局", "mindmap-layout"],
      ["mindmap-select-subtree", "脑图：选中整棵子树", "mindmap-select-subtree"],
      ["mindmap-split-headings", "脑图：按 Markdown 标题拆分为脑图", "mindmap-split-headings"],
      ["mindmap-export-md", "脑图：导出为 Markdown 大纲", "mindmap-export-md"],
      ["search", "画布内搜索", "search"],
      ["card-fold", "折叠或展开选中卡片", "card-fold"],
      ["card-fold-all", "全部折叠画布卡片", "card-fold-all"],
      ["card-expand-all", "全部展开画布卡片", "card-expand-all"],
      ["fit-content", "卡片贴合内容尺寸", "fit-content"],
      ["auto-link", "按双链自动补齐连线", "auto-link"],
      ["quick-link", "快速连接到画布节点", "quick-link"],
      ["color-brush", "切换连续刷色模式", "color-brush"],
    ]) {
      canvasCommand(id, name, actionName, actionValue);
    }
  }
}
