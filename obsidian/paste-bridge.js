import { delayCall, stopDelay } from "../web/timers.js";
import { canInsert, cleanImageName, vaultLink } from "./vault.js";

const BOARD_FILE = /\.(?:canvas|excalidraw(?:\.md)?)$/i;

/**
 * 从 Markdown / Wiki 链接文本中提取可插入画布的库内附件路径。
 */
export function extractLinkedFiles(app, text, sourcePath = "") {
  if (typeof text !== "string" || !text) return [];
  const refs = [];
  for (const match of text.matchAll(/!?\[\[([^\]]+)\]\]/g)) {
    const raw = match[1].split("|")[0].split("#")[0].trim();
    if (raw) refs.push(raw);
  }
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
    let raw = match[1].trim();
    if (raw.startsWith("<") && raw.endsWith(">")) raw = raw.slice(1, -1);
    try { raw = decodeURIComponent(raw); } catch { /* 保留原始路径 */ }
    raw = raw.split("#")[0].trim();
    if (raw && !/^[a-z]+:\/\//i.test(raw)) refs.push(raw);
  }
  const files = [];
  const seen = new Set();
  for (const ref of refs) {
    const file = vaultLink(app, ref, sourcePath);
    if (file && !seen.has(file.path) && canInsert(file, app)) {
      seen.add(file.path);
      files.push(file);
    }
  }
  return files;
}

/**
 * 尝试通过 Obsidian 标准 `editor-paste` 工作区事件桥接画布附件粘贴，
 * 以便 ImageConverter、Paste Image Rename 等第三方插件执行图片压缩、格式转换与重命名。
 * 若无插件拦截，立即返回 false 交给画布原生导入；若插件拦截后超时未产出附件，自动回退原文件导入。
 */
export function bridgeEditorPaste(view, event, { fallbackImport, onInsert, reportError, settleMs = 300, timeoutMs = 8000 } = {}) {
  const clipboardFiles = Array.from(event?.clipboardData?.files || []);
  if (!clipboardFiles.length) return false;
  if (clipboardFiles.some((file) => BOARD_FILE.test(file?.name || ""))) return false;

  const prefs = view.studio?.preferences?.() ?? view.plugin?.preferences;
  if (prefs?.pasteViaObsidianEditor === false) return false;

  const { app } = view;
  if (typeof app?.workspace?.trigger !== "function") return false;

  const doc = view.contentEl?.ownerDocument ?? view.root?.ownerDocument ?? null;
  const sourceFile = view.document?.source?.file ?? null;
  const sourcePath = sourceFile?.path ?? "";

  let buffer = "";
  let settled = false;
  let settleTimer = null;
  let timeoutTimer = null;
  let createRef = null;
  const foundPaths = new Set();

  const cleanup = () => {
    stopDelay(doc, settleTimer);
    stopDelay(doc, timeoutTimer);
    settleTimer = null;
    timeoutTimer = null;
    if (createRef) {
      try { app.vault?.offref?.(createRef); } catch { /* 忽略已卸载引用 */ }
      createRef = null;
    }
  };

  const finish = () => {
    if (settled) return;
    settled = true;
    cleanup();
    if (view.closed || !view.isReady?.()) return;
    if (foundPaths.size > 0) {
      const items = [...foundPaths].map((file) => ({ file }));
      onInsert?.(items);
    } else if (typeof fallbackImport === "function") {
      Promise.resolve(fallbackImport(clipboardFiles)).catch((err) => reportError?.(err));
    }
  };

  const scheduleSettle = () => {
    if (settled) return;
    stopDelay(doc, settleTimer);
    settleTimer = delayCall(doc, finish, settleMs);
  };

  const recordText = (text) => {
    if (settled || typeof text !== "string" || !text) return;
    const files = extractLinkedFiles(app, text, sourcePath);
    for (const file of files) {
      foundPaths.add(file.path);
    }
    if (foundPaths.size > 0) scheduleSettle();
  };

  const cursor = { line: 0, ch: 0 };
  const proxyEditor = {
    getValue: () => buffer,
    setValue: (next) => {
      buffer = String(next ?? "");
      recordText(buffer);
    },
    getLine: () => buffer,
    lastLine: () => 0,
    lineCount: () => 1,
    getCursor: () => ({ ...cursor }),
    setCursor: (pos) => {
      if (pos && typeof pos === "object") {
        cursor.line = Number(pos.line) || 0;
        cursor.ch = Number(pos.ch) || 0;
      }
    },
    getSelection: () => "",
    somethingSelected: () => false,
    getRange: () => "",
    posToOffset: () => 0,
    offsetToPos: () => ({ line: 0, ch: 0 }),
    focus: () => {},
    replaceSelection: (replacement) => {
      const text = String(replacement ?? "");
      buffer += text;
      cursor.ch = buffer.length;
      recordText(text);
    },
    replaceRange: (replacement) => {
      const text = String(replacement ?? "");
      buffer = text;
      cursor.ch = buffer.length;
      recordText(text);
    },
    transaction: (tx) => {
      const changes = Array.isArray(tx?.changes) ? tx.changes : [];
      for (const change of changes) {
        if (typeof change?.text === "string") {
          buffer += change.text;
          recordText(change.text);
        }
      }
    },
  };
  const proxyInfo = {
    file: sourceFile,
    app,
    editor: proxyEditor,
  };

  if (typeof app.vault?.on === "function") {
    createRef = app.vault.on("create", (file) => {
      if (settled || !file) return;
      if (canInsert(file, app)) {
        foundPaths.add(file.path);
        scheduleSettle();
      }
    });
  }

  // 第三方插件能从 files 或 items 取图；用同一份规范化数据保留两条路径。
  const win = doc?.defaultView;
  const names = clipboardFiles.map(file => cleanImageName(file.name));
  let pasteEvent = event;
  if (win?.DataTransfer && win.File && names.some((name, i) => name !== clipboardFiles[i].name)) {
    const transfer = new win.DataTransfer();
    for (const type of event.clipboardData.types) {
      if (type !== "Files") transfer.setData(type, event.clipboardData.getData(type));
    }
    clipboardFiles.forEach((file, i) => transfer.items.add(names[i] === file.name ? file :
      new win.File([file], names[i], { type: file.type, lastModified: file.lastModified })));
    pasteEvent = new Proxy(event, {
      get(target, key) {
        if (key === "clipboardData") return transfer;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  // 保留独立调用桥接时的视图文件上下文。
  const temporaryFile = !Object.hasOwn(view, "file") && sourceFile;
  if (temporaryFile) view.file = sourceFile;
  try {
    app.workspace.trigger("editor-paste", pasteEvent, proxyEditor, proxyInfo);
  } catch {
    // 第三方插件异常时交回原生导入。
  } finally {
    if (temporaryFile) delete view.file;
  }

  if (!event.defaultPrevented) {
    cleanup();
    return false;
  }

  timeoutTimer = delayCall(doc, finish, timeoutMs);
  return true;
}
