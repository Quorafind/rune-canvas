import { TFile } from "obsidian";

const cachedWidgetClass = new WeakMap();
const attachedCmViews = new WeakSet();
const cmEditableCompartments = new WeakMap();
const viewCmPools = new WeakMap();
const MAX_FROZEN_CACHE = 1200;
const MAX_FROZEN_TEXT_LEN = 12000;
const ASYNC_SYNTAX_RE = /!\[\[|!\[[^\]]*\]\(|\$\$|\$[^\s$][^$\n]*\$|(?:^|\n)\s*(?:```|~~~)\s*(?:mermaid|dataview|dataviewjs|tasks|bases|chart|ad-\w+)\b|<(?:iframe|video|audio)\b/i;
const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([^\]])(\])/;
const INTERACTIVE_SELECTOR = [
  "input.task-list-item-checkbox",
  "label.task-list-label",
  ".cm-hmd-internal-link",
  ".cm-link",
  ".cm-url",
  "a.internal-link",
  "a.external-link",
  ".cm-fold-indicator",
  ".collapse-indicator",
  ".callout-title",
  ".copy-code-button",
  ".code-block-flair",
].join(",");

function makeProbeFile(app) {
  const existing = app?.vault?.getMarkdownFiles?.()?.[0];
  if (existing) return existing;
  const proto = typeof TFile === "function" && TFile.prototype ? TFile.prototype : Object.prototype;
  return Object.assign(Object.create(proto), {
    vault: app?.vault ?? null,
    path: "__rune_probe__.md",
    name: "__rune_probe__.md",
    basename: "__rune_probe__",
    extension: "md",
    stat: { ctime: 0, mtime: 0, size: 0 },
    parent: app?.vault?.getRoot?.() ?? { path: "/", name: "" },
  });
}

/**
 * 从 Obsidian 原生 Markdown 嵌入注册表解析纯内存 WidgetEditorView 基类，
 * 避免依赖压缩后的内部类名，也绝不创建 iframe。
 */
export function resolveWidgetEditorClass(app, ownerDoc = null) {
  if (!app || typeof app !== "object") return null;
  if (cachedWidgetClass.has(app)) return cachedWidgetClass.get(app);
  const probeFile = makeProbeFile(app);
  const factory = app.embedRegistry?.embedByExtension?.md ??
    app.embedRegistry?.getEmbedCreator?.(probeFile);
  if (typeof factory !== "function") return null;
  const doc = ownerDoc ?? (typeof activeDocument !== "undefined" ? activeDocument : null) ??
    (typeof window !== "undefined" ? window.document : null);
  const probe = doc ? doc.createElement("div") : null;
  if (!probe) return null;
  let sample = null;
  let resolved = null;
  const probeCtx = {
    app,
    containerEl: probe,
    sourcePath: "",
    linktext: probeFile.path || "__rune_probe__",
    displayMode: false,
    showInline: false,
    depth: 0,
    addChild() {},
    removeChild() {},
  };
  try {
    try {
      sample = factory(probeCtx, probeFile, "");
    } catch {
      sample = factory({ app, containerEl: probe, displayMode: false }, null, "");
    }
    // 沿原型链向上定位最顶层具备 showEditor/showPreview 的纯内存基类 WidgetEditorView。
    let cur = sample && Object.getPrototypeOf(sample);
    while (cur && cur !== Object.prototype) {
      if (typeof cur.showEditor === "function" && typeof cur.showPreview === "function") {
        resolved = cur.constructor;
      }
      cur = Object.getPrototypeOf(cur);
    }
  } catch {
    resolved = null;
  } finally {
    try { sample?.unload?.(); } catch { /* 探测实例销毁异常可忽略 */ }
    probe.remove();
  }
  if (resolved) cachedWidgetClass.set(app, resolved);
  return resolved;
}

function resolveHostRequire() {
  if (typeof require === "function") return require;
  if (typeof window !== "undefined" && typeof window.require === "function") return window.require;
  return null;
}

/**
 * 检测当前宿主 CodeMirror 6 是否具备原生 CSS transform 缩放支持（@codemirror/view >= 6.18 的 scaleX/scaleY）。
 */
export function hasCodeMirrorScaleSupport(cm) {
  if (cm && (typeof cm.scaleX === "number" || typeof cm.scaleY === "number")) return true;
  try {
    const req = resolveHostRequire();
    const viewMod = req ? req("@codemirror/view") : null;
    const proto = viewMod?.EditorView?.prototype;
    if (proto && ("scaleX" in proto || "scaleY" in proto)) return true;
  } catch { /* 非 Electron 环境下缺少外部模块时回退 */ }
  return false;
}

function tryLoadCmModules() {
  const req = resolveHostRequire();
  if (!req) return null;
  try {
    const view = req("@codemirror/view");
    const state = req("@codemirror/state");
    if (view?.EditorView && state?.StateEffect) {
      return {
        EditorView: view.EditorView,
        StateEffect: state.StateEffect,
        Compartment: state.Compartment ?? null,
        EditorState: state.EditorState ?? null,
        EditorSelection: state.EditorSelection ?? null,
        Prec: state.Prec ?? null,
      };
    }
  } catch { /* 无法解析外部 CodeMirror 模块时回退 DOM 监听 */ }
  return null;
}

function buildEditableExtension(cmMods, isEditable, hardReadOnly) {
  const allowed = Boolean(isEditable && !hardReadOnly);
  const exts = [];
  if (cmMods?.EditorView?.editable?.of) {
    exts.push(cmMods.EditorView.editable.of(allowed));
  }
  if (cmMods?.EditorView?.contentAttributes?.of) {
    // 压过 Obsidian OM.getDynamicExtensions 中硬编码的 contenteditable: "true"。
    const attrExt = cmMods.EditorView.contentAttributes.of({
      contenteditable: allowed ? "true" : "false",
    });
    exts.push(cmMods.Prec?.highest ? cmMods.Prec.highest(attrExt) : attrExt);
  }
  if (hardReadOnly && cmMods?.EditorState?.readOnly?.of) {
    exts.push(cmMods.EditorState.readOnly.of(true));
  }
  return exts;
}

function syncCmEditable(cmMods, cm, isEditable, hardReadOnly) {
  if (!cm || typeof cm.dispatch !== "function" || !cmMods?.Compartment || !cmMods?.StateEffect?.appendConfig) {
    return false;
  }
  let compartment = cmEditableCompartments.get(cm);
  if (!compartment) {
    compartment = new cmMods.Compartment();
    cmEditableCompartments.set(cm, compartment);
  }
  const ext = buildEditableExtension(cmMods, isEditable, hardReadOnly);
  try {
    const installed = cm.state && typeof compartment.get === "function"
      ? compartment.get(cm.state) !== undefined
      : false;
    cm.dispatch({
      effects: installed
        ? compartment.reconfigure(ext)
        : cmMods.StateEffect.appendConfig.of(compartment.of(ext)),
    });
    return true;
  } catch {
    return false;
  }
}

function canFreezeMarkdown(text) {
  return typeof text === "string" && text.length <= MAX_FROZEN_TEXT_LEN && !ASYNC_SYNTAX_RE.test(text);
}

function isDetachedEl(el) {
  if (!el) return false;
  return typeof el.isConnected === "boolean" ? !el.isConnected : !el.parentNode;
}

function extractMarkdownInternalLinks(rawText) {
  if (typeof rawText !== "string" || !rawText.includes("[[")) return [];
  const targets = [];
  const lines = rawText.split("\n");
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    const fenceMatch = /^(```+|~~~+)/.exec(trimmed);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence || !lines[i].includes("[[")) continue;
    const re = /\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g;
    let m;
    while ((m = re.exec(lines[i])) !== null) {
      const target = m[1].trim();
      if (target) targets.push(target);
    }
  }
  return targets;
}

function toggleCheckboxInMarkdown(text, rcPos, checkboxIndex) {
  if (typeof text !== "string") return null;
  if (Number.isFinite(rcPos) && rcPos >= 0 && rcPos <= text.length) {
    const lineStart = text.lastIndexOf("\n", Math.max(0, rcPos - 1)) + 1;
    const rawEnd = text.indexOf("\n", lineStart);
    const lineEnd = rawEnd < 0 ? text.length : rawEnd;
    const line = text.slice(lineStart, lineEnd);
    const hit = TASK_LINE_RE.exec(line);
    if (hit) {
      const nextMark = hit[2] === " " ? "x" : " ";
      const replaced = hit[1] + nextMark + hit[3] + line.slice(hit[0].length);
      return text.slice(0, lineStart) + replaced + text.slice(lineEnd);
    }
  }
  if (!Number.isInteger(checkboxIndex) || checkboxIndex < 0) return null;
  const lines = text.split("\n");
  let fence = null;
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    const fenceMatch = /^(```+|~~~+)/.exec(trimmed);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const hit = TASK_LINE_RE.exec(lines[i]);
    if (!hit) continue;
    if (seen === checkboxIndex) {
      const nextMark = hit[2] === " " ? "x" : " ";
      lines[i] = hit[1] + nextMark + hit[3] + lines[i].slice(hit[0].length);
      return lines.join("\n");
    }
    seen++;
  }
  return null;
}

function clearStyleProps(st, props) {
  if (!st) return;
  for (let i = 0; i < props.length; i++) {
    const [cssProp, jsProp] = props[i];
    if (typeof st.removeProperty === "function") {
      st.removeProperty(cssProp);
    } else if (jsProp in st) {
      delete st[jsProp];
    }
  }
}

function clearInlineScrollPadding(root) {
  if (!root) return;
  const query = (sel) => {
    if (typeof root.querySelectorAll === "function") {
      return Array.from(root.querySelectorAll(sel) || []);
    }
    const one = root.querySelector?.(sel);
    return one ? [one] : [];
  };
  const innerProps = [
    ["min-height", "minHeight"],
    ["height", "height"],
    ["padding-top", "paddingTop"],
    ["padding-bottom", "paddingBottom"],
  ];
  for (const sel of [".cm-sizer", ".cm-contentContainer", ".cm-content", ".markdown-preview-sizer"]) {
    const targets = query(sel);
    for (let i = 0; i < targets.length; i++) {
      clearStyleProps(targets[i]?.style, innerProps);
    }
  }
  const scrollers = query(".cm-scroller");
  for (let i = 0; i < scrollers.length; i++) {
    clearStyleProps(scrollers[i]?.style, [["min-height", "minHeight"]]);
  }
}

function captureFrozenSnapshot(sourceRoot, cm, rawText) {
  if (!sourceRoot || typeof sourceRoot.cloneNode !== "function") return null;
  const docLen = cm?.state?.doc?.length;
  if (cm?.viewport && Number.isFinite(docLen)) {
    if (cm.viewport.from > 0 || cm.viewport.to < docLen) return null;
  }
  const hasScroller = Boolean(sourceRoot.querySelector?.(".cm-scroller"));
  const hasContent = Boolean(sourceRoot.querySelector?.(".cm-content"));
  if (!hasScroller || !hasContent) return null;

  const checkboxes = sourceRoot.querySelectorAll?.('input[type="checkbox"]') || [];
  for (let i = 0; i < checkboxes.length; i++) {
    const cb = checkboxes[i];
    if (cb.checked) cb.setAttribute("checked", "");
    else cb.removeAttribute("checked");
  }

  if (typeof rawText === "string" && rawText.includes("[[")) {
    const links = sourceRoot.querySelectorAll?.(".cm-hmd-internal-link") || [];
    if (links.length) {
      const targets = extractMarkdownInternalLinks(rawText);
      const count = Math.min(links.length, targets.length);
      for (let i = 0; i < count; i++) {
        links[i].dataset.rcLink = targets[i];
      }
    }
  }

  const snap = sourceRoot.cloneNode(true);
  snap.hidden = false;
  snap.style?.removeProperty?.("display");
  if (snap.style && snap.style.display === "none") snap.style.display = "";
  snap.classList?.remove?.("is-focused");
  snap.querySelector?.(".cm-editor")?.classList?.remove?.("cm-focused");
  const snapContent = snap.querySelector?.(".cm-content");
  snapContent?.setAttribute?.("contenteditable", "false");
  snap.querySelector?.(".cm-cursorLayer")?.replaceChildren?.();
  snap.querySelector?.(".cm-selectionLayer")?.replaceChildren?.();
  clearInlineScrollPadding(snap);
  return snap;
}

function getOrCreateViewCmPool(view, doc, WidgetEditorView, cmMods) {
  if (!view || !doc || !WidgetEditorView || !cmMods?.Compartment) return null;
  let docMap = viewCmPools.get(view);
  if (!docMap) {
    docMap = new Map();
    viewCmPools.set(view, docMap);
  }
  if (docMap.has(doc)) return docMap.get(doc);

  const mountRoot = view.contentEl ?? doc.body ?? null;
  if (!mountRoot || typeof mountRoot.cloneNode !== "function") {
    docMap.set(doc, null);
    return null;
  }

  const bakerHost = doc.createElement("div");
  if (typeof bakerHost?.cloneNode !== "function") {
    docMap.set(doc, null);
    return null;
  }
  bakerHost.className = "rc-cm-baker-host rc-native-note markdown-embed";
  bakerHost.setAttribute?.("aria-hidden", "true");
  mountRoot.append(bakerHost);

  const { app } = view;
  const cache = new Map();
  let disposed = false;

  const createBaker = (ctorMode) => {
    const probeFallback = makeProbeFile(app);
    const embedCtx = {
      app,
      containerEl: bakerHost,
      sourcePath: "",
      linktext: "",
      displayMode: false,
      showInline: false,
      depth: 0,
    };
    class BakerWidgetEditor extends WidgetEditorView {
      constructor() {
        if (ctorMode === "ctx") {
          super(embedCtx, probeFallback, "");
          this.file = null;
        } else {
          super(app, bakerHost, null, { mode: "preview" });
        }
        this.editable = true;
        this.useIframe = false;
        this.scope = null;
        this.currentSourcePath = "";
      }
      get path() {
        return this.currentSourcePath || "";
      }
      getFile() {
        return null;
      }
      getHoverSource() {
        return "editor";
      }
      getFoldInfo() {
        return null;
      }
      onMarkdownFold() {}
      addChild(child) {
        if (child && (child.cm || child.editorEl)) {
          if (typeof child.focus === "function") child.focus = () => {};
          if (typeof child.onContextMenu === "function") child.onContextMenu = () => {};
        }
        return typeof super.addChild === "function" ? super.addChild(child) : child;
      }
      async loadFile() {}
      save() {}
      applyScope() {}
      onunload() {
        disposed = true;
        cache.clear();
        bakerHost.remove();
        if (docMap.get(doc) === pool) docMap.delete(doc);
        this.requestSave?.cancel?.();
        super.onunload();
      }
    }
    const inst = new BakerWidgetEditor();
    if ((inst.containerEl && inst.containerEl !== bakerHost) || (inst.app && inst.app !== app)) {
      throw new Error("Baker WidgetEditorView constructor signature mismatch");
    }
    return inst;
  };

  let baker = null;
  let pool = null;
  try {
    try {
      baker = createBaker("app");
    } catch {
      bakerHost.replaceChildren?.();
      baker = createBaker("ctx");
    }
    view.addChild?.(baker);
    baker.text = "";
    baker.useIframe = false;
    baker.showEditor();
    if (baker.editMode) {
      if (typeof baker.editMode.focus === "function") baker.editMode.focus = () => {};
      if (typeof baker.editMode.onContextMenu === "function") baker.editMode.onContextMenu = () => {};
      if (baker.editMode.sourceMode === true) {
        baker.editMode.sourceMode = false;
        baker.editMode.updateOptions?.();
      }
    }
    const cm = baker.editMode?.cm;
    if (!cm || typeof cm.dispatch !== "function" || !cm.state?.doc) {
      throw new Error("Baker CM6 unavailable");
    }
    if (!syncCmEditable(cmMods, cm, false, false)) {
      throw new Error("Baker Compartment unavailable");
    }
    cm.contentDOM?.blur?.();
    // 校验宿主 CM6 支持真实 changes 派发并生成 .markdown-source-view/.cm-content，避免仅 mock effects 的单测桩误走烘炉。
    cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "x" } });
    const sourceRoot = baker.editorEl ?? bakerHost.querySelector?.(".markdown-source-view");
    if (
      cm.state.doc.toString() !== "x" ||
      !sourceRoot ||
      typeof sourceRoot.cloneNode !== "function" ||
      !sourceRoot.querySelector?.(".cm-scroller") ||
      !sourceRoot.querySelector?.(".cm-content")
    ) {
      throw new Error("Baker CM6 probe failed");
    }

    const resolveSourceRoot = () => baker.editorEl ?? bakerHost.querySelector?.(".markdown-source-view");
    const pruneCache = () => {
      if (cache.size <= MAX_FROZEN_CACHE) return;
      for (const [k, rec] of cache) {
        if (cache.size <= MAX_FROZEN_CACHE) break;
        if (isDetachedEl(rec?.snapshotEl)) cache.delete(k);
      }
    };

    let lastBakerW = 280;
    let lastBakerH = 360;

    pool = {
      cmScaled: hasCodeMirrorScaleSupport(cm),
      hasSnapshot(cacheKey, text, sourcePath) {
        if (disposed || !cacheKey) return false;
        const hit = cache.get(cacheKey);
        return Boolean(hit && hit.text === text && hit.sourcePath === sourcePath && isDetachedEl(hit.snapshotEl));
      },
      acquireSnapshot(cacheKey, text, sourcePath, node) {
        if (disposed) return null;
        if (cacheKey) {
          const hit = cache.get(cacheKey);
          if (hit && hit.text === text && hit.sourcePath === sourcePath && isDetachedEl(hit.snapshotEl)) {
            cache.delete(cacheKey);
            cache.set(cacheKey, hit);
            return { snapshotEl: hit.snapshotEl, scrollTop: hit.scrollTop || 0, fromCache: true };
          }
        }
        if (bakerHost.style) {
          const w = Math.max(80, Math.round(Number(node?.width) || 260));
          const h = Math.max(360, Math.round(Number(node?.height) || 240));
          if (Math.abs(w - lastBakerW) > 4) {
            bakerHost.style.width = `${w}px`;
            lastBakerW = w;
          }
          if (Math.abs(h - lastBakerH) > 4) {
            bakerHost.style.height = `${h}px`;
            lastBakerH = h;
          }
        }
        baker.currentSourcePath = sourcePath || "";
        baker.text = text;
        if (cm.state.doc.toString() !== text) {
          cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text } });
        }
        if (cm.hasFocus) cm.contentDOM?.blur?.();
        const snap = captureFrozenSnapshot(resolveSourceRoot(), cm, text);
        if (!snap) return null;
        const prevTop = cacheKey ? (cache.get(cacheKey)?.scrollTop || 0) : 0;
        if (cacheKey) {
          cache.delete(cacheKey);
          cache.set(cacheKey, { text, sourcePath, snapshotEl: snap, scrollTop: prevTop });
          pruneCache();
        }
        return { snapshotEl: snap, scrollTop: prevTop, fromCache: false };
      },
      storeSnapshot(cacheKey, text, sourcePath, snapshotEl, scrollTop = 0) {
        if (disposed || !cacheKey || !snapshotEl) return;
        cache.delete(cacheKey);
        cache.set(cacheKey, {
          text,
          sourcePath,
          snapshotEl,
          scrollTop: Number.isFinite(scrollTop) ? scrollTop : 0,
        });
        pruneCache();
      },
      updateScrollTop(cacheKey, scrollTop) {
        if (disposed || !cacheKey || !Number.isFinite(scrollTop)) return;
        const rec = cache.get(cacheKey);
        if (rec) rec.scrollTop = Math.max(0, scrollTop);
      },
      invalidate(cacheKey) {
        if (cacheKey) cache.delete(cacheKey);
      },
    };
    docMap.set(doc, pool);
    return pool;
  } catch {
    if (baker) {
      try { view.removeChild?.(baker); } catch { /* 清理失败可忽略 */ }
    }
    bakerHost.remove();
    docMap.set(doc, null);
    return null;
  }
}

export function hasCachedNativeNote(view, doc, node, text) {
  if (!view || !doc || !node || node.id == null) return false;
  const raw = typeof text === "string" ? text : "";
  if (!canFreezeMarkdown(raw)) return false;
  const pool = viewCmPools.get(view)?.get(doc);
  if (!pool) return false;
  const isMarkdownFile = node.type === "file" && /\.(?:md|markdown)$/i.test(node.file || "");
  let targetFile = null;
  if (isMarkdownFile) {
    const candidate = view.document?.fileFor?.(node.file);
    if (candidate instanceof TFile) targetFile = candidate;
  }
  const sourcePath = targetFile?.path || view.document?.source?.path || "";
  return pool.hasSnapshot(String(node.id), raw, sourcePath);
}

/**
 * 在 Obsidian 中无 iframe 直接挂载原生 Live Preview：
 * - 可编辑卡片且宿主暴露 @codemirror/state Compartment 时，单实例常驻 CM6 Live Preview，
 *   以 Compartment 动态切换 editable（非编辑态只读锁定、编辑态原地解锁），保证双态 DOM 与排版 100% 一致；
 * - 只读嵌入或无 CM6 模块环境自动回退预览/编辑双态，文本修改统一托管给画布草稿缓冲（hooks.onChange）。
 */
export function mountNativeNote(view, parent, node, initial, hooks, options = {}) {
  const { app } = view;
  const doc = parent.ownerDocument;
  const readOnly = Boolean(options?.readOnly);
  const WidgetEditorView = resolveWidgetEditorClass(app, doc);
  if (!WidgetEditorView) return null;

  const hostEl = doc.createElement("div");
  hostEl.className = "rc-native-note markdown-embed";
  parent.append(hostEl);

  const isMarkdownFile = node.type === "file" && /\.(?:md|markdown)$/i.test(node.file || "");
  let targetFile = null;
  if (isMarkdownFile) {
    const candidate = view.document?.fileFor?.(node.file);
    if (candidate instanceof TFile) targetFile = candidate;
  }

  let currentText = initial || "";
  let dynamicText = null;
  let editing = false;
  let disposed = false;
  let residentLive = false;
  let widget = null;
  let frozenEl = null;
  let listenerAttachedFor = null;
  let cmCleanup = null;
  let lastScrollTop = 0;
  let hasNonZeroScroll = false;
  let previewDirty = false;
  const cmMods = options?.cmModules ?? tryLoadCmModules();
  const isRealDom = Boolean(doc?.defaultView?.HTMLElement && hostEl instanceof doc.defaultView.HTMLElement);
  const allowFreeze = !readOnly && options?.freezeCmHtml !== false;
  const cacheKey = node?.id != null ? String(node.id) : "";
  const sourcePath = targetFile?.path || view.document?.source?.path || "";
  const pool = allowFreeze ? getOrCreateViewCmPool(view, doc, WidgetEditorView, cmMods) : null;

  function patchEditMode(em) {
    if (!em || typeof em !== "object") return;
    if (!em._runeFocusPatched && typeof em.focus === "function") {
      em._runeFocusPatched = true;
      const origFocus = em.focus.bind(em);
      em.focus = (...args) => {
        if (!editing || disposed) return;
        return origFocus(...args);
      };
    }
    if (!em._runeCtxPatched && typeof em.onContextMenu === "function") {
      em._runeCtxPatched = true;
      const origCtx = em.onContextMenu.bind(em);
      em.onContextMenu = (...args) => {
        if (!editing || disposed) return;
        return origCtx(...args);
      };
    }
  }

  function emitChange(next) {
    if (disposed || typeof next !== "string" || next === currentText) return;
    currentText = next;
    dynamicText = null;
    previewDirty = true;
    hooks.onChange?.(next);
  }

  function createWidget(ctorMode) {
    const probeFallback = targetFile ?? makeProbeFile(app);
    const embedCtx = {
      app,
      containerEl: hostEl,
      sourcePath: targetFile?.path || view.document?.source?.path || "",
      linktext: targetFile?.path ? targetFile.path + (node.subpath || "") : "",
      displayMode: false,
      showInline: false,
      depth: 0,
    };
    class CanvasWidgetEditor extends WidgetEditorView {
      constructor() {
        if (ctorMode === "ctx") {
          super(embedCtx, probeFallback, "");
          if (!targetFile) this.file = null;
        } else {
          super(app, hostEl, targetFile, { mode: "preview" });
        }
        this.editable = !readOnly;
        // 显式关闭 iframe，直接使用 Obsidian 内置 CodeMirror 6.18+ 原生 scaleX/scaleY 缩放。
        this.useIframe = false;
        this.scope = null;
      }
      get path() {
        return targetFile?.path || view.document?.source?.path || "";
      }
      getFile() {
        return this.file ?? null;
      }
      getHoverSource() {
        return this.editMode ? "editor" : "preview";
      }
      getFoldInfo() {
        if (this._localFoldInfo) return this._localFoldInfo;
        return this.file ? (this.app?.foldManager?.load?.(this.file) ?? null) : null;
      }
      onMarkdownFold() {
        const info = this.getMode?.() === "preview"
          ? this.previewMode?.renderer?.getFoldInfo?.()
          : this.editMode?.getFoldInfo?.();
        if (info) this._localFoldInfo = info;
        if (this.file && info) this.app?.foldManager?.save?.(this.file, info);
      }
      addChild(child) {
        if (child && (child.cm || child.editorEl)) patchEditMode(child);
        return typeof super.addChild === "function" ? super.addChild(child) : child;
      }
      showPreview(focus = false) {
        if (residentLive && dynamicText === null) {
          if (editing) blur();
          return;
        }
        return typeof super.showPreview === "function" ? super.showPreview(focus) : undefined;
      }
      async loadFile() {
        // 草稿托管模式不主动从磁盘重载，统一使用内存文本快照。
      }
      save(data, immediately = false) {
        void immediately;
        this.text = data;
        this.dirty = false;
        this.requestSave?.cancel?.();
        emitChange(data);
        if ((!residentLive || dynamicText !== null) && !editing && this._loaded && this.previewMode) {
          this.previewMode.set(dynamicText ?? data);
        }
      }
      applyScope(scope) {
        if (!editing && scope) return;
        if (scope === this.scope) return;
        if (this.scope) app.keymap?.popScope?.(this.scope);
        this.scope = scope;
        if (scope) {
          // 确保编辑原生 Markdown 卡片时按 Ctrl/Cmd+S 先同步草稿，再触发画布保存，不被编辑器 Scope 吞掉。
          if (typeof scope.register === "function" && !scope._runeSaveBound) {
            scope._runeSaveBound = true;
            for (const [mods, as] of [[["Mod"], false], [["Mod", "Shift"], true]]) {
              scope.register(mods, "s", (event) => {
                if (event?.defaultPrevented) return;
                event?.preventDefault?.();
                event?.stopPropagation?.();
                const latest = readCmDoc();
                if (latest !== null) emitChange(latest);
                void view.studio?.action?.(as ? "save-as" : "save");
                return false;
              });
            }
          }
          app.keymap?.pushScope?.(scope);
        }
      }
      onunload() {
        this.requestSave?.cancel?.();
        this.applyScope(null);
        super.onunload();
      }
    }
    const inst = new CanvasWidgetEditor();
    if ((inst.containerEl && inst.containerEl !== hostEl) || (inst.app && inst.app !== app)) {
      throw new Error("WidgetEditorView constructor signature mismatch");
    }
    return inst;
  }

  function createWidgetInstance() {
    let inst;
    try {
      inst = createWidget("app");
    } catch {
      hostEl.replaceChildren?.();
      inst = createWidget("ctx");
    }
    view.addChild(inst);
    return inst;
  }

  function mountWidgetLive({ forEdit = false } = {}) {
    if (frozenEl) {
      frozenEl.remove();
      frozenEl = null;
    }
    hostEl.replaceChildren?.();
    delete hostEl.dataset.cmFrozen;
    widget = createWidgetInstance();
    if (!readOnly && cmMods?.Compartment) {
      widget.text = currentText;
      widget.useIframe = false;
      widget.showEditor();
      patchEditMode(widget.editMode);
      const cm = widget.editMode?.cm;
      if (cm && typeof cm.dispatch === "function") {
        if (widget.editMode.sourceMode === true) {
          widget.editMode.sourceMode = false;
          widget.editMode.updateOptions?.();
        }
        if (syncCmEditable(cmMods, cm, forEdit, readOnly)) {
          residentLive = true;
          hostEl.dataset.cmResident = "true";
          hostEl.dataset.cmLive = "true";
          if (!forEdit && cm.hasFocus) cm.contentDOM?.blur?.();
          if (hasCodeMirrorScaleSupport(cm)) {
            hostEl.dataset.cmScaled = "true";
          }
          attachCmListeners();
          clearInlineScrollPadding(hostEl);
          return;
        }
      }
    }
    residentLive = false;
    delete hostEl.dataset.cmResident;
    delete hostEl.dataset.cmLive;
    widget.set(currentText, true);
    clearInlineScrollPadding(hostEl);
  }

  function mountFrozenSnapshot(snap, scrollTop = lastScrollTop) {
    if (!snap) return false;
    if (widget) {
      detachCmListeners();
      widget.requestSave?.cancel?.();
      view.removeChild(widget);
      widget = null;
    }
    residentLive = false;
    delete hostEl.dataset.cmResident;
    delete hostEl.dataset.cmLive;
    hostEl.dataset.cmFrozen = "true";
    if (pool?.cmScaled) hostEl.dataset.cmScaled = "true";
    frozenEl = snap;
    hostEl.replaceChildren?.(snap);
    applyScrollerTop(getEditorScroller(), scrollTop);
    return true;
  }

  function refreshFrozenFromText(scrollTop = lastScrollTop) {
    if (!pool || !allowFreeze || !canFreezeMarkdown(currentText)) return false;
    const acquired = pool.acquireSnapshot(cacheKey, currentText, sourcePath, node);
    if (!acquired?.snapshotEl) return false;
    const targetTop = Number.isFinite(scrollTop) ? scrollTop : acquired.scrollTop;
    mountFrozenSnapshot(acquired.snapshotEl, targetTop);
    if (cacheKey) pool.updateScrollTop(cacheKey, targetTop);
    return true;
  }

  try {
    let mountedFrozen = false;
    if (pool && allowFreeze && canFreezeMarkdown(currentText)) {
      const acquired = pool.acquireSnapshot(cacheKey, currentText, sourcePath, node);
      if (acquired?.snapshotEl) {
        lastScrollTop = acquired.scrollTop || 0;
        mountFrozenSnapshot(acquired.snapshotEl, lastScrollTop);
        mountedFrozen = true;
      }
    }
    if (!mountedFrozen) {
      mountWidgetLive({ forEdit: false });
    }
  } catch {
    hostEl.remove();
    return null;
  }

  function readCmDoc() {
    const cm = widget?.editMode?.cm;
    return cm?.state?.doc ? cm.state.doc.toString() : null;
  }

  function detachCmListeners() {
    cmCleanup?.();
    cmCleanup = null;
    listenerAttachedFor = null;
  }

  function attachCmListeners() {
    const cm = widget?.editMode?.cm;
    if (!cm || listenerAttachedFor === cm) return;
    detachCmListeners();
    listenerAttachedFor = cm;

    const ac = new (doc.defaultView?.AbortController || AbortController)();
    const { signal } = ac;
    const sync = () => {
      const text = readCmDoc();
      if (text !== null) emitChange(text);
    };

    // 优先挂接原生 CM6 EditorView.updateListener 零延迟捕获文档变更（含 IME、粘贴、表格编辑、撤销）。
    let hasCmListener = attachedCmViews.has(cm);
    const activeCmMods = !hasCmListener ? (cmMods || tryLoadCmModules()) : null;
    if (activeCmMods && typeof cm.dispatch === "function") {
      try {
        cm.dispatch({
          effects: activeCmMods.StateEffect.appendConfig.of(
            activeCmMods.EditorView.updateListener.of((update) => {
              if (update.docChanged) emitChange(update.state.doc.toString());
            })
          ),
        });
        attachedCmViews.add(cm);
        hasCmListener = true;
      } catch { /* CM6 扩展挂接失败时退回 DOM 输入监听 */ }
    }

    const dom = cm.dom || widget.editorEl;
    if (dom) {
      if (!hasCmListener) {
        for (const type of ["input", "keyup", "compositionend", "paste", "cut"]) {
          dom.addEventListener(type, () => queueMicrotask(sync), { signal });
        }
      }
      dom.addEventListener("keydown", (event) => {
        if (!editing) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.isComposing &&
            event.key?.toLowerCase?.() === "s") {
          event.preventDefault();
          event.stopPropagation();
          sync();
          void view.studio?.action?.(event.shiftKey ? "save-as" : "save");
          return;
        }
        if (event.key === "Escape" && !event.isComposing) {
          // 补全弹窗开启时先让 Obsidian 关闭弹窗，否则退出编辑返回画布。
          if (doc.querySelector?.(".suggestion-container")) return;
          event.preventDefault();
          event.stopPropagation();
          blur();
          return;
        }
        if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
          if (doc.querySelector?.(".suggestion-container")) return;
          if ((event.ctrlKey || event.metaKey) && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            blur();
            return;
          }
          if (hooks.shouldEnterFinish?.()) {
            if (!event.shiftKey && !event.altKey) {
              event.preventDefault();
              event.stopPropagation();
              blur();
              return;
            }
            if (event.shiftKey && !event.altKey) {
              const activeCm = widget.editMode?.cm;
              if (activeCm?.state && typeof activeCm.dispatch === "function") {
                event.preventDefault();
                event.stopPropagation();
                activeCm.dispatch(activeCm.state.replaceSelection("\n"), { scrollIntoView: true });
              }
            }
          }
        }
      }, { signal, capture: true });
      // 在 CM6 挂载后主动请求一次尺寸重测，确保外层 CSS scale 立即生效。
      queueMicrotask(() => {
        if (!disposed && (editing || residentLive)) widget?.editMode?.cm?.requestMeasure?.();
      });
    }
    cmCleanup = () => ac.abort();
  }

  function getPreviewScroller() {
    const previewContainer = widget?.previewMode?.containerEl;
    if (previewContainer?.classList?.contains?.("markdown-preview-view")) return previewContainer;
    const fromContainer = previewContainer?.querySelector?.(".markdown-preview-view");
    if (fromContainer) return fromContainer;
    if (widget?.previewEl?.classList?.contains?.("markdown-preview-view")) return widget.previewEl;
    return widget?.previewEl?.querySelector?.(".markdown-preview-view") ??
      hostEl.querySelector?.(".markdown-preview-view") ?? null;
  }

  function getEditorScroller() {
    return widget?.editMode?.cm?.scrollDOM ??
      widget?.editorEl?.querySelector?.(".cm-scroller") ??
      frozenEl?.querySelector?.(".cm-scroller") ??
      hostEl.querySelector?.(".cm-scroller") ?? null;
  }

  function applyScrollerTop(el, top, forceZero = false) {
    if (!el || !Number.isFinite(top)) return;
    const next = Math.max(0, top);
    // 未曾发生非零滚动时绝不触碰 el.scrollTop = 0，避免在批量插拔 DOM 时触发全文档强制同步重排。
    if (next === 0 && !forceZero && !hasNonZeroScroll) return;
    el.scrollTop = next;
    if (next > 0) hasNonZeroScroll = true;
  }

  function readScrollerTopSafe(el) {
    if (!el) return lastScrollTop;
    if (isRealDom && !hasNonZeroScroll) return lastScrollTop;
    const val = el.scrollTop;
    if (Number.isFinite(val)) {
      if (val > 0) hasNonZeroScroll = true;
      return val;
    }
    return lastScrollTop;
  }

  function applyPreview() {
    if (disposed || editing || !widget) return;
    const shown = dynamicText ?? currentText;
    if (typeof widget.previewMode?.set === "function") {
      widget.previewMode.set(shown);
    } else {
      widget.set(shown, true);
    }
    previewDirty = false;
    clearInlineScrollPadding(hostEl);
  }

  function edit(event) {
    if (disposed || readOnly) return;
    if (editing) {
      if (app.workspace && widget) app.workspace.activeEditor = widget;
      widget?.editMode?.focus?.();
      return;
    }
    let mountedNow = false;
    if (!widget) {
      const prevTop = dynamicText !== null
        ? readScrollerTopSafe(getPreviewScroller())
        : readScrollerTopSafe(getEditorScroller());
      lastScrollTop = prevTop;
      if (prevTop > 0) hasNonZeroScroll = true;
      try {
        mountWidgetLive({ forEdit: true });
      } catch {
        return;
      }
      if (!widget) return;
      mountedNow = true;
      applyScrollerTop(getEditorScroller(), prevTop);
    }
    if (residentLive && widget.editMode?.cm) {
      const cm = widget.editMode.cm;
      const wasDynamic = dynamicText !== null;
      const prevTop = mountedNow
        ? lastScrollTop
        : wasDynamic
          ? readScrollerTopSafe(getPreviewScroller())
          : readScrollerTopSafe(cm.scrollDOM);
      lastScrollTop = prevTop;
      if (prevTop > 0) hasNonZeroScroll = true;
      if (wasDynamic) {
        widget.previewEl?.hide?.();
        widget.editorEl?.show?.();
      }
      if (readCmDoc() !== currentText) {
        widget.text = currentText;
        widget.editMode.set?.(currentText, false);
      }
      editing = true;
      hostEl.dataset.interactive = "";
      hostEl.dataset.cmLive = "true";
      delete hostEl.dataset.cmFrozen;
      hostEl.classList.add("rc-native-editing");
      if (app.workspace) app.workspace.activeEditor = widget;
      syncCmEditable(cmMods, cm, true, readOnly);
      if (!widget.editor && widget.editMode?.editor) {
        widget.editor = widget.editMode.editor;
      }
      if (!widget.scope && widget.editMode?.scope) {
        widget.applyScope(widget.editMode.scope);
      }
      attachCmListeners();
      applyScrollerTop(cm.scrollDOM, prevTop);
      if (typeof cm.contentDOM?.focus === "function") {
        cm.contentDOM.focus({ preventScroll: true });
      } else {
        widget.editMode?.focus?.();
      }
      if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        cm.requestMeasure?.();
        const pos = cm.posAtCoords?.({ x: event.clientX, y: event.clientY }, false);
        if (typeof pos === "number" && cmMods?.EditorSelection) {
          cm.dispatch({
            selection: cmMods.EditorSelection.cursor(pos),
            userEvent: "select.pointer",
            scrollIntoView: false,
          });
        }
      }
      applyScrollerTop(cm.scrollDOM, prevTop);
      clearInlineScrollPadding(hostEl);
      queueMicrotask(() => {
        if (disposed || !editing) return;
        clearInlineScrollPadding(hostEl);
        applyScrollerTop(cm.scrollDOM, prevTop);
        cm.requestMeasure?.();
      });
      if (hasCodeMirrorScaleSupport(cm)) {
        hostEl.dataset.cmScaled = "true";
      }
      return;
    }
    const savedScrollTop = getPreviewScroller()?.scrollTop ?? lastScrollTop;
    lastScrollTop = savedScrollTop;
    if (widget.text !== currentText) {
      widget.text = currentText;
    }
    editing = true;
    hostEl.dataset.interactive = "";
    hostEl.dataset.cmLive = "true";
    hostEl.classList.add("rc-native-editing");
    if (app.workspace) app.workspace.activeEditor = widget;
    const coords = event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? { x: event.clientX, y: event.clientY }
      : undefined;
    widget.useIframe = false;
    widget.showEditor(coords);
    if (!widget.editor && widget.editMode?.editor) {
      widget.editor = widget.editMode.editor;
    }
    if (!widget.scope && widget.editMode?.scope) {
      widget.applyScope(widget.editMode.scope);
    }
    attachCmListeners();
    applyScrollerTop(getEditorScroller(), savedScrollTop);
    clearInlineScrollPadding(hostEl);
    queueMicrotask(() => {
      if (disposed || !editing) return;
      clearInlineScrollPadding(hostEl);
      applyScrollerTop(getEditorScroller(), savedScrollTop);
      widget?.editMode?.cm?.requestMeasure?.();
    });
    if (hasCodeMirrorScaleSupport(widget.editMode?.cm)) {
      hostEl.dataset.cmScaled = "true";
    }
  }

  function blur() {
    if (disposed || !editing || !widget) return;
    const savedScrollTop = readScrollerTopSafe(getEditorScroller());
    lastScrollTop = savedScrollTop;
    if (savedScrollTop > 0) hasNonZeroScroll = true;
    const latest = readCmDoc();
    if (latest !== null && latest !== currentText) {
      emitChange(latest);
    }
    if (widget.text !== currentText) {
      widget.text = currentText;
    }
    editing = false;
    hostEl.removeAttribute("data-interactive");
    hostEl.classList.remove("rc-native-editing");
    widget.requestSave?.cancel?.();
    widget.applyScope?.(null);
    if (residentLive && widget.editMode?.cm) {
      const cm = widget.editMode.cm;
      const mainSel = cm.state?.selection?.main;
      if (mainSel && !mainSel.empty && cmMods?.EditorSelection) {
        cm.dispatch({
          selection: cmMods.EditorSelection.cursor(mainSel.head),
          scrollIntoView: false,
        });
      }
      syncCmEditable(cmMods, cm, false, readOnly);
      cm.contentDOM?.blur?.();
      applyScrollerTop(cm.scrollDOM, savedScrollTop);
      if (app.workspace?.activeEditor === widget) {
        app.workspace.unsetActiveEditor?.(widget);
      }
      if (pool && allowFreeze && dynamicText === null && canFreezeMarkdown(currentText)) {
        // CM6 同步 blur 后隐藏当前行 Markdown 源码符号可能滞后一帧，交由始终无焦点的共享烘炉重烘最新文本以确保零源码标记残留。
        pool.invalidate(cacheKey);
        const acquired = pool.acquireSnapshot(cacheKey, currentText, sourcePath, node);
        if (acquired?.snapshotEl) {
          mountFrozenSnapshot(acquired.snapshotEl, savedScrollTop);
          if (cacheKey) pool.updateScrollTop(cacheKey, savedScrollTop);
          hooks.onBlur?.();
          return;
        }
      }
      if (dynamicText !== null) {
        widget.editorEl?.hide?.();
        widget.previewEl?.show?.();
        applyPreview();
        applyScrollerTop(getPreviewScroller(), savedScrollTop);
      }
      hooks.onBlur?.();
      return;
    }
    detachCmListeners();
    delete hostEl.dataset.cmLive;
    widget.showPreview(false);
    if (previewDirty || dynamicText !== null) applyPreview();
    const restorePreviewScroll = () => {
      if (disposed || editing) return;
      clearInlineScrollPadding(hostEl);
      applyScrollerTop(getPreviewScroller(), savedScrollTop);
    };
    restorePreviewScroll();
    widget.previewMode?.renderer?.onRendered?.(restorePreviewScroll);
    queueMicrotask(restorePreviewScroll);
    doc.defaultView?.requestAnimationFrame?.(restorePreviewScroll);
    if (app.workspace?.activeEditor === widget) {
      app.workspace.unsetActiveEditor?.(widget);
    }
    hooks.onBlur?.();
  }

  function setText(next) {
    if (disposed || editing) return;
    const value = next || "";
    if (value === currentText) return;
    currentText = value;
    dynamicText = null;
    previewDirty = false;
    if (!widget && frozenEl) {
      const prevTop = readScrollerTopSafe(getEditorScroller());
      lastScrollTop = prevTop;
      if (refreshFrozenFromText(prevTop)) return;
      pool?.invalidate?.(cacheKey);
      mountWidgetLive({ forEdit: false });
      applyScrollerTop(getEditorScroller(), prevTop);
      return;
    }
    if (residentLive && widget?.editMode?.cm) {
      widget.text = value;
      widget.previewEl?.hide?.();
      widget.editorEl?.show?.();
      widget.editMode.set?.(value, false);
      syncCmEditable(cmMods, widget.editMode.cm, false, readOnly);
      return;
    }
    widget?.set?.(value, true);
  }

  function setDynamicPreview(rendered) {
    if (disposed) return;
    const next = typeof rendered === "string" ? rendered : null;
    if (next === dynamicText) return;
    dynamicText = next;
    if (!widget && frozenEl && !editing) {
      if (dynamicText !== null) {
        const prevTop = getEditorScroller()?.scrollTop ?? lastScrollTop;
        lastScrollTop = prevTop;
        frozenEl.remove();
        frozenEl = null;
        delete hostEl.dataset.cmFrozen;
        widget = createWidgetInstance();
        residentLive = false;
        applyPreview();
        applyScrollerTop(getPreviewScroller(), prevTop);
      }
      return;
    }
    if (widget && !residentLive && !editing && dynamicText === null && pool && allowFreeze && canFreezeMarkdown(currentText)) {
      if (refreshFrozenFromText(lastScrollTop)) return;
    }
    if (residentLive && !editing && widget) {
      if (dynamicText !== null) {
        widget.editorEl?.hide?.();
        widget.previewEl?.show?.();
        applyPreview();
      } else {
        widget.previewEl?.hide?.();
        widget.editorEl?.show?.();
        if (readCmDoc() !== currentText) {
          widget.text = currentText;
          widget.editMode?.set?.(currentText, false);
        }
        syncCmEditable(cmMods, widget.editMode?.cm, false, readOnly);
      }
      return;
    }
    applyPreview();
  }

  function onZoom() {
    if (disposed || !widget || (!editing && !residentLive)) return;
    widget.editMode?.cm?.requestMeasure?.();
  }

  function isScrollbarHit(event) {
    const scroller = getEditorScroller();
    if (!scroller || !(scroller.scrollHeight > scroller.clientHeight + 1)) return false;
    const content = widget?.editMode?.cm?.contentDOM ?? frozenEl?.querySelector?.(".cm-content");
    return event?.target === scroller && !content?.contains?.(event.target);
  }

  hostEl.addEventListener("scroll", (event) => {
    if (disposed) return;
    const target = event?.target;
    if (!target || !Number.isFinite(target.scrollTop)) return;
    if (target === getPreviewScroller() || target === getEditorScroller()) {
      lastScrollTop = target.scrollTop;
      if (lastScrollTop > 0) hasNonZeroScroll = true;
      if (!widget && frozenEl && cacheKey) {
        pool?.updateScrollTop?.(cacheKey, lastScrollTop);
      }
    }
  }, true);

  // 焦点重回编辑中的卡片时保活 activeEditor，确保 Obsidian 内置与插件编辑器命令/自定义快捷键始终命中当前卡片。
  hostEl.addEventListener("focusin", () => {
    if (!disposed && editing && widget && app.workspace) {
      app.workspace.activeEditor = widget;
    }
  });

  const inMultiSelectedCard = () => Boolean(
    hostEl.closest?.(".rc-stage.rc-multi-selected") &&
    hostEl.closest?.(".rc-node.rc-selected")
  );

  // 非编辑态允许点击任务复选框、链接、折叠箭头、复制按钮与原生滚动条；多选态下优先交由画布整组拖动。
  hostEl.addEventListener("pointerdown", (event) => {
    if (editing || disposed || inMultiSelectedCard()) return;
    if ((!readOnly && event.target?.closest?.(INTERACTIVE_SELECTOR)) || isScrollbarHit(event)) {
      event.stopPropagation();
    }
  });

  // 冻结静态 HTML 态下的轻量浏览交互委托：勾选任务、跳转双链/外链、复制代码与按需升级折叠。
  hostEl.addEventListener("click", (event) => {
    if (editing || disposed || widget || !frozenEl || inMultiSelectedCard()) return;
    const target = event?.target;
    if (!target?.closest) return;

    const checkboxEl = target.closest("input.task-list-item-checkbox") ??
      target.closest("label.task-list-label")?.querySelector?.("input.task-list-item-checkbox");
    if (checkboxEl && !readOnly) {
      event.preventDefault();
      event.stopPropagation();
      const allBoxes = Array.from(frozenEl.querySelectorAll?.("input.task-list-item-checkbox") || []);
      const idx = allBoxes.indexOf(checkboxEl);
      const rcPos = checkboxEl.dataset?.rcPos != null ? Number(checkboxEl.dataset.rcPos) : Number.NaN;
      const nextText = toggleCheckboxInMarkdown(currentText, rcPos, idx);
      if (nextText !== null && nextText !== currentText) {
        const prevTop = getEditorScroller()?.scrollTop ?? lastScrollTop;
        lastScrollTop = prevTop;
        emitChange(nextText);
        if (!refreshFrozenFromText(prevTop)) {
          pool?.invalidate?.(cacheKey);
          mountWidgetLive({ forEdit: false });
          applyScrollerTop(getEditorScroller(), prevTop);
        }
      }
      return;
    }

    const internalLink = target.closest(".cm-hmd-internal-link, a.internal-link");
    if (internalLink) {
      event.preventDefault();
      event.stopPropagation();
      const linkText = (
        internalLink.dataset?.rcLink ||
        internalLink.getAttribute?.("data-href") ||
        internalLink.textContent ||
        ""
      ).trim();
      if (linkText) {
        app.workspace?.openLinkText?.(linkText, sourcePath, Boolean(event.ctrlKey || event.metaKey));
      }
      return;
    }

    const extLink = target.closest("a.external-link, .cm-url, .cm-link");
    if (extLink) {
      const href = extLink.getAttribute?.("href") || extLink.textContent?.trim() || "";
      if (/^https?:\/\//i.test(href)) {
        event.preventDefault();
        event.stopPropagation();
        doc.defaultView?.open?.(href, "_blank", "noopener");
      }
      return;
    }

    const copyBtn = target.closest(".copy-code-button");
    if (copyBtn) {
      event.preventDefault();
      event.stopPropagation();
      const block = copyBtn.closest?.(".HyperMD-codeblock, pre");
      const codeText = block?.querySelector?.("code")?.textContent ?? block?.textContent ?? "";
      if (codeText) {
        doc.defaultView?.navigator?.clipboard?.writeText?.(codeText)?.catch?.(() => {});
      }
      return;
    }

    const foldBtn = target.closest(".cm-fold-indicator, .collapse-indicator");
    if (foldBtn) {
      event.stopPropagation();
      const prevTop = getEditorScroller()?.scrollTop ?? lastScrollTop;
      lastScrollTop = prevTop;
      mountWidgetLive({ forEdit: false });
      applyScrollerTop(getEditorScroller(), prevTop);
    }
  });

  // 非编辑态拦截落入 CM6 正文的 mousedown，避免拖动卡片时触发 CM6 内部鼠标拉选文本或抢焦（画布手势均基于 pointer 事件）。
  hostEl.addEventListener("mousedown", (event) => {
    if (editing || disposed) return;
    if (!inMultiSelectedCard() && ((!readOnly && event.target?.closest?.(INTERACTIVE_SELECTOR)) || isScrollbarHit(event))) return;
    if (
      widget?.editMode?.cm?.contentDOM?.contains?.(event.target) ||
      widget?.editorEl?.contains?.(event.target) ||
      frozenEl?.contains?.(event.target)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  function destroy() {
    if (disposed) return;
    disposed = true;
    detachCmListeners();
    if (frozenEl) {
      // 真实浏览器中所有滚动均已由捕获 scroll 监听器实时更新至 lastScrollTop，卸载时禁止读 DOM scrollTop 避免全文档同步重排。
      const currentTop = isRealDom ? lastScrollTop : (getEditorScroller()?.scrollTop ?? lastScrollTop);
      if (cacheKey) pool?.updateScrollTop?.(cacheKey, currentTop);
      // 虚拟化卸载时先将静态 HTML 快照无损摘出，保留在视图 LRU 缓存中供下次滑回零成本挂回。
      frozenEl.remove();
      frozenEl = null;
    }
    if (widget) {
      if (editing) {
        editing = false;
        if (app.workspace?.activeEditor === widget) {
          app.workspace.unsetActiveEditor?.(widget);
        }
      }
      widget.requestSave?.cancel?.();
      view.removeChild(widget);
      widget = null;
    }
    editing = false;
    hostEl.remove();
  }

  return { edit, blur, setText, setDynamicPreview, onZoom, destroy };
}
