import { Component, MarkdownRenderer, TFile } from "obsidian";
import { safePath } from "./vault.js";

const enableBases = "请在 Obsidian 设置中启用 Bases（数据库）核心插件";

function resolveBase(view, node) {
  const { app, document } = view;
  if (app.embedRegistry?.isExtensionRegistered?.("base") === false ||
      (typeof app.internalPlugins?.getEnabledPluginById === "function" && !app.internalPlugins.getEnabledPluginById("bases"))) {
    throw new Error(enableBases);
  }
  if (typeof node?.file !== "string" || !/\.base$/i.test(node.file)) {
    throw new Error("请选择库内的 .base 文件");
  }
  const file = document.fileFor(node.file);
  if (!(file instanceof TFile) || file.extension?.toLowerCase() !== "base" ||
      typeof file.getRealPath === "function" || (file.vault && file.vault !== app.vault)) {
    throw new Error("只能打开当前库内的 Bases 文件");
  }
  const path = safePath(file.path);
  const source = document.source?.path ?? "";
  const subpath = node.subpath ?? "";
  if (typeof subpath !== "string" || (subpath && (!subpath.startsWith("#") || !subpath.slice(1).trim()))) {
    throw new Error("Bases 视图名须使用 #视图名 格式");
  }
  // 只能组成一个无别名的内部嵌入，拒绝额外闭合符、换行、HTML 和转义符。
  const hasUnsafe = (text) => /[[\]#|\\<>\u2028\u2029]/.test(text) || Array.from(text).some((ch) => ch.charCodeAt(0) < 32);
  const link = path + subpath;
  if (hasUnsafe(node.file.replaceAll("\\", "/")) || hasUnsafe(path) || hasUnsafe(subpath.slice(1)) ||
      link !== link.replaceAll("\u00a0", " ").trim().normalize("NFC")) {
    throw new Error("路径或视图名含有无法安全嵌入的字符");
  }
  if (app.vault.getFileByPath(path) !== file ||
      app.metadataCache.getFirstLinkpathDest(path, source) !== file) {
    throw new Error("Bases 链接与库内文件不一致，请核对路径后重新打开");
  }
  return { document, file, path, source, subpath, link };
}

function findBasesController(comp, depth = 0) {
  if (!comp || depth > 4) return null;
  if (comp.controller && typeof comp.controller === "object") return comp.controller;
  for (const sub of comp._children || []) {
    const found = findBasesController(sub, depth + 1);
    if (found) return found;
  }
  return null;
}

function unwrapBaseValue(val, depth = 0) {
  if (val == null || typeof val !== "object") return val;
  if (val instanceof Date) return val.toISOString();
  if (Array.isArray(val)) {
    return depth > 3 ? val.map(String) : val.slice(0, 200).map((v) => unwrapBaseValue(v, depth + 1));
  }
  if (typeof val.path === "string" && typeof val.extension === "string") return val.path;
  // Obsidian Bases 原生单元格包装类（原型含 renderTo，有值实例带 data，空值 NullValue 仅含 icon 且 String 为 "null"）
  if (typeof val.renderTo === "function") {
    if ("data" in val) return unwrapBaseValue(val.data, depth + 1);
    if ("value" in val) return unwrapBaseValue(val.value, depth + 1);
    const text = typeof val.toString === "function" ? String(val) : "";
    if (!text || text === "null" || text === "undefined" || text === "[object Object]") {
      return val.isTruthy?.() ? text : null;
    }
    return text;
  }
  if ("value" in val && Object.keys(val).length <= 2 && typeof val.value !== "object") return val.value;
  if ("data" in val && Object.keys(val).length <= 2 && typeof val.data !== "object") return val.data;
  if (depth > 2) {
    const str = String(val);
    return str === "[object Object]" ? null : str;
  }
  const plain = {};
  let count = 0;
  for (const [k, v] of Object.entries(val)) {
    if (k === "app" || k === "ctx" || k === "position" || typeof v === "function") continue;
    plain[k] = unwrapBaseValue(v, depth + 1);
    if (++count >= 64) break;
  }
  if (!count && typeof val.toString === "function") {
    const str = val.toString();
    if (str && str !== "[object Object]") return str;
  }
  return plain;
}

const RESERVED_ROW_KEYS = new Set(["file", "formula", "path", "link"]);

function shortPropertyName(key) {
  if (typeof key !== "string") return "";
  return key.replace(/^(?:note|property|formula|file)\.(?:property\.)?/, "");
}

export function serializeBaseEntry(entry, columns = []) {
  const f = entry?.file;
  const basename = f?.basename ?? (typeof f?.name === "string" ? f.name.replace(/\.[^.]+$/, "") : "");
  const fileInfo = {
    name: f?.name || "",
    basename,
    path: f?.path || "",
    extension: f?.extension || "",
    ctime: f?.stat?.ctime ?? null,
    mtime: f?.stat?.mtime ?? null,
    size: f?.stat?.size ?? null,
  };
  const props = {};
  const assignProp = (rawKey, rawVal) => {
    if (!rawKey || rawKey === "position" || rawVal === undefined) return;
    const clean = unwrapBaseValue(rawVal);
    props[rawKey] = clean;
    const shortKey = shortPropertyName(rawKey);
    if (shortKey && !RESERVED_ROW_KEYS.has(shortKey) && props[shortKey] === undefined) {
      props[shortKey] = clean;
    }
  };
  if (entry?.frontmatter && typeof entry.frontmatter === "object") {
    for (const [k, v] of Object.entries(entry.frontmatter)) assignProp(k, v);
  }
  if (entry?.note && typeof entry.note === "object") {
    for (const [k, v] of Object.entries(entry.note)) {
      if (props[k] === undefined) assignProp(k, v);
    }
  }
  const formula = {};
  const rawFormulas = entry?.formulaResults;
  if (rawFormulas instanceof Map) {
    for (const [k, v] of rawFormulas.entries()) {
      const clean = unwrapBaseValue(v);
      const sk = shortPropertyName(String(k));
      formula[sk || k] = clean;
      assignProp(String(k), clean);
    }
  } else if (rawFormulas && typeof rawFormulas === "object") {
    for (const [k, v] of Object.entries(rawFormulas)) {
      const clean = unwrapBaseValue(v);
      const sk = shortPropertyName(k);
      formula[sk || k] = clean;
      assignProp(k, clean);
    }
  }
  for (const col of columns) {
    if (typeof col !== "string" || col.startsWith("file.") || props[col] !== undefined) continue;
    try {
      const val = entry?.getRawProperty?.(col) ?? entry?.getValue?.(col);
      if (val !== undefined) assignProp(col, val);
    } catch { /* 忽略个别未就绪的计算列 */ }
  }
  const linkTarget = fileInfo.path ? fileInfo.path.replace(/\.md$/i, "") : basename;
  const link = linkTarget
    ? (basename && linkTarget !== basename ? `[[${linkTarget}|${basename}]]` : `[[${linkTarget}]]`)
    : "";
  return {
    ...props,
    file: fileInfo,
    formula,
    name: props.name ?? basename,
    title: props.title ?? basename,
    path: fileInfo.path,
    link,
  };
}

export function extractBaseSnapshot(ctrl, meta, activeState = {}) {
  const viewName = ctrl?.viewName || (meta?.subpath ? meta.subpath.slice(1) : "");
  let columns = [];
  try {
    const cfg = ctrl?.query?.getViewConfig?.(viewName) ?? ctrl?.getViewConfig?.();
    const order = cfg?.getOrder?.();
    if (Array.isArray(order)) columns = order.map(String);
  } catch { /* 回退空列序 */ }
  const viewEntries = ctrl?.view?.data?.data;
  const rawEntries = Array.isArray(viewEntries)
    ? viewEntries
    : (ctrl?.results instanceof Map ? [...ctrl.results.values()] : []);
  const rows = rawEntries.map((entry) => serializeBaseEntry(entry, columns));
  let rowIndex = -1;
  if (activeState.selectedPath) {
    rowIndex = rows.findIndex((r) => r.path === activeState.selectedPath);
  }
  if (rowIndex < 0 && activeState.selectedName) {
    rowIndex = rows.findIndex((r) => r.name === activeState.selectedName || r.file?.name === activeState.selectedName);
  }
  if (rowIndex < 0 && Number.isInteger(activeState.selectedIndex) &&
      activeState.selectedIndex >= 0 && activeState.selectedIndex < rows.length) {
    rowIndex = activeState.selectedIndex;
  }
  if (rowIndex < 0 && rows.length > 0) rowIndex = 0;
  const row = rowIndex >= 0 ? rows[rowIndex] : null;
  const baseName = meta?.file?.basename ?? (meta?.path ? meta.path.split("/").pop().replace(/\.base$/i, "") : "Base");
  return {
    file: {
      name: meta?.file?.name ?? (meta?.path?.split("/").pop() || ""),
      basename: baseName,
      path: meta?.path || "",
    },
    viewName,
    columns,
    count: rows.length,
    rows,
    row,
    rowIndex,
  };
}

export function buildBaseSampleTemplate(snapshot) {
  const customCols = (snapshot?.columns || [])
    .filter((c) => c && c !== "file.name" && c !== "file.basename")
    .map(shortPropertyName)
    .filter(Boolean);
  const sampleProp = customCols[0];
  const detailLine = sampleProp
    ? `当前选中：<% row ? row.link : "暂无" %>（${sampleProp}: <% row?.["${sampleProp}"] ?? "-" %>）`
    : `当前选中：<% row ? row.link : "暂无" %>`;
  const rowExpr = sampleProp
    ? `- <% item.link %> · <% item["${sampleProp}"] ?? "-" %>`
    : `- <% item.link %>`;
  return [
    `### <% base.file.basename %>（共 <% base.count %> 条）`,
    detailLine,
    "",
    `<%* for (const item of rows.slice(0, 5)) { -%>`,
    rowExpr,
    `<%* } -%>`,
  ].join("\n");
}

/** 嵌入只随文件节点的挂载和销毁变化，平移、缩放、选择均由外部容器处理。 */
export function mountBase(view, parent, node, hooks = {}) {
  const doc = parent.ownerDocument;
  const root = doc.createElement("div");
  root.className = "rc-base-render";
  parent.append(root);
  let child, disposed = false;
  let unhookController = null;
  let latestSnapshot = null;
  const activeState = { selectedPath: null, selectedName: null, selectedIndex: -1 };

  function emitSnapshot(ctrl, meta) {
    if (disposed || !ctrl) return;
    latestSnapshot = extractBaseSnapshot(ctrl, meta, activeState);
    hooks?.onData?.(latestSnapshot);
  }

  function release() {
    unhookController?.();
    unhookController = null;
    if (child) view.removeChild(child);
    child = null;
  }

  const hostContainer = view?.contentEl || view?.containerEl || parent;
  const isHostShown = () => (typeof hostContainer?.isShown === "function" ? hostContainer.isShown() : true);

  function waitUntilShown() {
    const win = doc?.defaultView;
    const RO = win?.ResizeObserver;
    const ws = view?.app?.workspace;
    if (typeof RO !== "function" && typeof ws?.on !== "function") return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      let obs = null;
      const refs = [];
      const finish = (ok) => {
        if (done) return;
        done = true;
        obs?.disconnect?.();
        obs = null;
        while (refs.length) ws?.offref?.(refs.pop());
        resolve(ok);
      };
      const check = () => {
        if (disposed) finish(false);
        else if (isHostShown()) finish(true);
      };
      if (typeof RO === "function" && hostContainer) {
        obs = new RO(check);
        obs.observe(hostContainer);
      }
      if (typeof ws?.on === "function") {
        refs.push(ws.on("active-leaf-change", check));
        refs.push(ws.on("layout-change", check));
      }
      const prev = unhookController;
      unhookController = () => {
        finish(false);
        prev?.();
      };
    });
  }

  async function mount() {
    try {
      const meta = resolveBase(view, node);
      const { document, file, path, source, link } = meta;
      if (!isHostShown()) {
        if (!(await waitUntilShown()) || disposed) return;
        if (view.document !== document || view.app.vault.getFileByPath(path) !== file) return;
      }
      child = view.addChild(new Component());
      // 让原生 Bases 负责表格编辑、空文件的默认视图、文件保存及外部修改监听。
      await MarkdownRenderer.render(view.app, "![[" + link + "]]", root, source, child);
      if (disposed) return;
      if (view.document !== document || view.app.vault.getFileByPath(path) !== file) {
        throw new Error("Bases 文件已移动或替换，请重新打开画布");
      }
      const embed = root.querySelector(".internal-embed.bases-embed");
      if (!embed) throw new Error(enableBases);
      if (embed.getAttribute("src") !== link) throw new Error("原生嵌入与指定的 Bases 链接不一致");

      let attachedCtrl = null;
      let emitQueued = false;
      const scheduleEmit = () => {
        if (disposed || emitQueued || !attachedCtrl) return;
        emitQueued = true;
        queueMicrotask(() => {
          emitQueued = false;
          emitSnapshot(attachedCtrl, meta);
        });
      };

      const bindController = () => {
        if (disposed || attachedCtrl) return Boolean(attachedCtrl);
        const ctrl = findBasesController(child);
        if (!ctrl) return false;
        attachedCtrl = ctrl;
        const cleanups = [];

        // 挂接 view.onDataUpdated，捕获构造函数已绑定闭包的 requestNotifyView 防抖刷新与首次异步扫描完成事件
        let hookedView = null;
        let origViewUpdate = null;
        let wrappedViewUpdate = null;
        const detachViewHook = () => {
          if (hookedView && origViewUpdate && hookedView.onDataUpdated === wrappedViewUpdate) {
            hookedView.onDataUpdated = origViewUpdate;
          }
          hookedView = null;
          origViewUpdate = null;
          wrappedViewUpdate = null;
        };
        const syncViewHook = () => {
          const curView = ctrl.view;
          if (!curView || curView === hookedView || typeof curView.onDataUpdated !== "function") return;
          detachViewHook();
          hookedView = curView;
          origViewUpdate = curView.onDataUpdated;
          wrappedViewUpdate = function (...args) {
            const res = origViewUpdate.apply(this, args);
            scheduleEmit();
            return res;
          };
          curView.onDataUpdated = wrappedViewUpdate;
        };
        syncViewHook();
        cleanups.push(detachViewHook);

        for (const method of ["setQueryAndView", "setQuery", "selectView", "notifyView"]) {
          if (typeof ctrl[method] !== "function") continue;
          const orig = ctrl[method];
          const wrapped = function (...args) {
            const res = orig.apply(this, args);
            syncViewHook();
            if (!ctrl.initialScan) scheduleEmit();
            return res;
          };
          ctrl[method] = wrapped;
          cleanups.push(() => {
            if (ctrl[method] === wrapped) ctrl[method] = orig;
          });
        }

        const prevUnhook = unhookController;
        unhookController = () => {
          while (cleanups.length) cleanups.pop()();
          prevUnhook?.();
        };

        if (!ctrl.initialScan && (Array.isArray(ctrl.view?.data?.data) || ctrl.results instanceof Map)) {
          scheduleEmit();
        }
        return true;
      };

      const win = doc?.defaultView;
      if (!bindController() && typeof win?.setTimeout === "function") {
        const timer = win.setTimeout(() => { if (!disposed) bindController(); }, 120);
        const prevUnhook = unhookController;
        unhookController = () => {
          win.clearTimeout?.(timer);
          prevUnhook?.();
        };
      }

      const handleRowSelect = (event) => {
        if (disposed) return;
        if (!attachedCtrl) bindController();
        if (!attachedCtrl) return;
        const target = event?.target;
        const rowEl = target?.closest?.(".bases-tr, tr, .bases-card, .bases-list-item");
        if (!rowEl || rowEl.getAttribute?.("data-ignore-swipe") === "true") return;
        const linkEl = target?.closest?.("a.internal-link") || rowEl.querySelector?.("a.internal-link");
        const href = linkEl?.getAttribute?.("data-href") || linkEl?.dataset?.href;
        let changed = false;
        if (href) {
          const dest = view.app.metadataCache?.getFirstLinkpathDest?.(href.split("#")[0], path);
          const nextPath = dest?.path || href;
          if (nextPath && activeState.selectedPath !== nextPath) {
            activeState.selectedPath = nextPath;
            activeState.selectedName = null;
            changed = true;
          }
        } else {
          const nameCell = rowEl.querySelector?.("[data-property='file.name'], [data-property='file.basename']");
          const text = (linkEl?.textContent || nameCell?.textContent || "").trim();
          if (text && activeState.selectedName !== text) {
            activeState.selectedName = text;
            activeState.selectedPath = null;
            changed = true;
          }
        }
        if (changed) scheduleEmit();
      };
      root.addEventListener?.("pointerdown", handleRowSelect, true);
    } catch (error) {
      if (disposed) return;
      release();
      const message = doc.createElement("div");
      message.className = "rc-base-message";
      message.textContent = error?.message ? "无法打开 Bases，" + error.message : "无法打开此 Bases 文件";
      root.replaceChildren(message);
    }
  }
  void mount();
  return {
    getSnapshot: () => latestSnapshot,
    destroy() {
      if (disposed) return;
      disposed = true;
      release();
      root.remove();
    },
  };
}

export async function openBase(view, node) {
  const { file, subpath } = resolveBase(view, node);
  const options = { active: true };
  if (subpath) options.eState = { subpath };
  await view.app.workspace.getLeaf("tab").openFile(file, options);
}
