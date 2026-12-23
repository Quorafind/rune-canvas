import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { activate, deactivate } from "../morz/main.js";
import {
  extractMermaidSource,
  parseBranchItems,
  parseMindmapTree,
  resolveMorzAi,
} from "../morz/ai.js";
import { renderDiagram } from "../morz/diagrams.js";
import { getPdfLibrary, openPdfDocument } from "../morz/pdf-loader.js";
import { mountMorzNote } from "../morz/native-note.js";
import { MorzVaultDocument } from "../morz/vault.js";
import { setMorzContext } from "../morz/context.js";
import { createCore } from "../web/core.js";

const root = fileURLToPath(new URL("../", import.meta.url));

async function waitFor(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 15));
  }
}

function createFakeDom() {
  class FakeElement {
    constructor(doc, tag) {
      this.ownerDocument = doc;
      this.tagName = String(tag).toUpperCase();
      this.localName = String(tag).toLowerCase();
      this.childNodes = [];
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this.parentNode = null;
      this.hidden = false;
      this.inert = false;
      this.clientWidth = 1280;
      this.clientHeight = 760;
      this.offsetWidth = 240;
      this.offsetHeight = 80;
      this.scrollWidth = 240;
      this.scrollHeight = 80;
      this.className = "";
      this.style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      };
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const name of names) set.add(name);
          this.className = [...set].join(" ");
        },
        remove: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const name of names) set.delete(name);
          this.className = [...set].join(" ");
        },
        toggle: (name, force) => {
          const has = this.classList.contains(name);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(name);
          else this.classList.remove(name);
          return next;
        },
        contains: (name) => this.className.split(/\s+/).includes(name),
      };
    }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get childElementCount() { return this.children.length; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
    get firstChild() { return this.childNodes[0] ?? null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get nodeType() { return this.localName === "#text" ? 3 : 1; }
    set textContent(value) {
      this._text = String(value ?? "");
      this.childNodes = [];
    }
    get textContent() {
      if (this.childNodes.length) return this.childNodes.map((n) => n.textContent || "").join("");
      return this._text ?? "";
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === "class") this.className = String(v);
    }
    getAttribute(k) {
      if (k === "class") return this.className;
      return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null;
    }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    remove() {
      if (!this.parentNode) return;
      const list = this.parentNode.childNodes;
      const idx = list.indexOf(this);
      if (idx >= 0) list.splice(idx, 1);
      this.parentNode = null;
    }
    appendChild(n) { return this.insertBefore(n, null); }
    insertBefore(n, ref) {
      if (typeof n === "string") n = this.ownerDocument.createTextNode(n);
      if (n.localName === "#fragment") {
        for (const child of [...n.childNodes]) this.insertBefore(child, ref);
        return n;
      }
      if (n === ref) return n;
      n.remove();
      n.parentNode = this;
      if (ref === null) this.childNodes.push(n);
      else {
        const idx = this.childNodes.indexOf(ref);
        if (idx >= 0) this.childNodes.splice(idx, 0, n);
        else this.childNodes.push(n);
      }
      return n;
    }
    replaceChildren(...nodes) {
      while (this.lastChild) this.lastChild.remove();
      this.append(...nodes);
    }
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); }
    removeEventListener(k, fn) {
      const list = this.listeners[k];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    contains(node) { return this === node || this.childNodes.some((c) => c.contains?.(node)); }
    focus() { this.ownerDocument.activeElement = this; }
    select() {}
    blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
    setPointerCapture() {}
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === ".theme-dark" && cur.classList?.contains?.("theme-dark")) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(sel) {
      for (const child of this.childNodes) {
        if (sel.includes("mjx-merror") && (child.localName === "mjx-merror" || child.hasAttribute?.("data-mjx-error") || child.classList?.contains?.("merror"))) {
          return child;
        }
        if (sel === "svg" && child.localName === "svg") return child;
        if (sel === ".rc-stage" && child.classList?.contains?.("rc-stage")) return child;
        const dataAct = /^\[data-action=["']([^"']+)["']\]$/.exec(sel);
        if (dataAct && child.dataset?.action === dataAct[1]) return child;
        const hit = child.querySelector?.(sel);
        if (hit) return hit;
      }
      return null;
    }
    querySelectorAll() { return []; }
    getBoundingClientRect() { return { left: 0, top: 0, width: this.offsetWidth || 240, height: this.offsetHeight || 80 }; }
  }

  const frames = new Map();
  let nextFrame = 1;
  const winListeners = new Map();
  const win = {
    performance,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController,
    setTimeout,
    clearTimeout,
    requestAnimationFrame(fn) {
      const id = nextFrame++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener(k, fn) {
      let set = winListeners.get(k);
      if (!set) { set = new Set(); winListeners.set(k, set); }
      set.add(fn);
    },
    removeEventListener(k, fn) { winListeners.get(k)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
    getSelection() { return { rangeCount: 0, setBaseAndExtent() {} }; },
  };
  const doc = {
    defaultView: win,
    activeElement: null,
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => new FakeElement(doc, tag),
    createElementNS: (_, tag) => new FakeElement(doc, tag),
    createDocumentFragment: () => new FakeElement(doc, "#fragment"),
    createTextNode: (text) => Object.assign(new FakeElement(doc, "#text"), { _text: String(text ?? "") }),
    createTreeWalker: () => ({ nextNode: () => null }),
    importNode: (node) => node,
  };
  doc.body = new FakeElement(doc, "body");
  win.document = doc;
  return {
    document: doc,
    window: win,
    flush() {
      for (const [id, fn] of [...frames.entries()]) {
        frames.delete(id);
        fn(performance.now());
      }
    },
    cleanup() {
      frames.clear();
      winListeners.clear();
      doc.body.replaceChildren();
    },
  };
}

class FakeDOMParser {
  constructor(doc) {
    this.doc = doc;
  }
  parseFromString(markup, mime) {
    const doc = this.doc;
    if (mime === "image/svg+xml" && /<svg\b/i.test(markup)) {
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.localName = "svg";
      svg.namespaceURI = "http://www.w3.org/2000/svg";
      const vb = /viewBox=["']([^"']+)["']/i.exec(markup);
      if (vb) svg.setAttribute("viewBox", vb[1]);
      const w = /width=["']([^"']+)["']/i.exec(markup);
      if (w) svg.setAttribute("width", w[1]);
      const h = /height=["']([^"']+)["']/i.exec(markup);
      if (h) svg.setAttribute("height", h[1]);
      return { documentElement: svg, querySelector: () => null };
    }
    const body = doc.createElement("div");
    const span = doc.createElement("span");
    span.textContent = markup.replace(/<[^>]+>/g, " ").trim();
    if (/mjx-merror/i.test(markup)) {
      const err = doc.createElement("div");
      err.setAttribute("data-mjx-error", "Bad TeX");
      err.textContent = "Bad TeX";
      body.append(err);
      body.querySelector = (sel) => (sel.includes("mjx-merror") ? err : null);
    } else {
      body.append(span);
      body.querySelector = () => null;
    }
    body.querySelectorAll = () => [];
    return {
      body,
      querySelector: body.querySelector,
      querySelectorAll: body.querySelectorAll,
    };
  }
}

function createFakeMorzHost({ lang = "zh", files = {}, binaries = {} } = {}) {
  const { document: doc, window: win, flush: flushFrames, cleanup: cleanupDom } = createFakeDom();
  win.DOMParser = class extends FakeDOMParser {
    constructor() {
      super(doc);
    }
  };

  const textFiles = new Map(Object.entries(files));
  const blobFiles = new Map(Object.entries(binaries));
  const vaultListeners = { create: new Set(), modify: new Set(), delete: new Set(), rename: new Set() };
  const themeListeners = new Set();
  const settingsListeners = new Set();
  const disposeCallbacks = [];
  const activeTimers = new Map();
  let nextTimerId = 1;
  let dark = false;

  const settingsData = {};
  let settingsSchema = [];
  const storageRoot = new Map();

  const commands = new Map();
  const ribbons = [];
  const fileTreeMenus = [];
  const notices = [];
  const dropTargets = new Map();
  const startedDrags = [];
  const embeds = [];
  const createdEditors = [];
  const revealed = [];
  const copied = [];
  const i18nCalls = [];

  let registeredView = null;
  const openViews = new Map();
  let activeViewKey = null;
  let activeEditorPath = null;
  let viewOpenCalls = [];
  let nextInputResponse = null;
  let nextConfirmResponse = true;
  let nextQuickPickIndex = 0;

  function makeStorageScope(prefix) {
    const map = storageRoot.get(prefix) ?? new Map();
    storageRoot.set(prefix, map);
    return {
      async get(key) {
        return map.has(key) ? structuredClone(map.get(key)) : undefined;
      },
      async set(key, value) {
        map.set(key, structuredClone(value));
      },
      async remove(key) {
        map.delete(key);
      },
      async keys() {
        return [...map.keys()];
      },
      async clear() {
        map.clear();
      },
      scope(sub) {
        return makeStorageScope(`${prefix}:${sub}`);
      },
    };
  }

  const ctx = {
    manifest: { id: "rune-canvas", version: "0.4.1", sdk: 1 },
    i18n: {
      language: () => lang,
      t(key, dict) {
        i18nCalls.push({ key, dict });
        assert.equal(typeof dict?.en, "string", `i18n key ${key} 缺少英文`);
        assert.equal(typeof dict?.zh, "string", `i18n key ${key} 缺少中文`);
        assert.ok(dict.en.trim().length > 0 && dict.zh.trim().length > 0, `i18n key ${key} 文案不能为空`);
        return lang.startsWith("zh") ? dict.zh : dict.en;
      },
    },
    theme: {
      isDark: () => dark,
      variable: () => "#22675e",
      onChange(cb) {
        themeListeners.add(cb);
        return () => themeListeners.delete(cb);
      },
    },
    settings: {
      defineSchema(schema) {
        settingsSchema = schema;
      },
      async get() {
        return { ...settingsData };
      },
      async set(patch) {
        Object.assign(settingsData, patch);
        for (const cb of [...settingsListeners]) await cb();
      },
      onChange(cb) {
        settingsListeners.add(cb);
        return () => settingsListeners.delete(cb);
      },
    },
    storage: makeStorageScope("root"),
    timers: {
      setTimeout(cb, ms) {
        const id = nextTimerId++;
        const handle = setTimeout(() => {
          activeTimers.delete(id);
          cb();
        }, ms);
        handle.unref?.();
        activeTimers.set(id, handle);
        return id;
      },
      clear(id) {
        const handle = activeTimers.get(id);
        if (handle) {
          clearTimeout(handle);
          activeTimers.delete(id);
        }
      },
    },
    onDispose(fn) {
      disposeCallbacks.push(fn);
    },
    vault: {
      async list() {
        return [...textFiles.keys()].map((path) => ({ path, name: path.split("/").pop() }));
      },
      async attachments() {
        return [...blobFiles.keys()].map((path) => ({
          path,
          name: path.split("/").pop(),
          ext: path.split(".").pop().toLowerCase(),
        }));
      },
      async exists(path) {
        return textFiles.has(path) || blobFiles.has(path);
      },
      async read(path) {
        if (!textFiles.has(path)) throw new Error(`Missing file: ${path}`);
        return textFiles.get(path);
      },
      async write(path, text) {
        textFiles.set(path, text);
      },
      async create(path, text = "") {
        if (textFiles.has(path)) throw new Error(`Already exists: ${path}`);
        textFiles.set(path, text);
        return { path };
      },
      async mkdir() {},
      async uniquePath(folder, name) {
        const prefix = folder ? folder + "/" : "";
        let candidate = prefix + name;
        const dot = name.lastIndexOf(".");
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : "";
        for (let i = 2; textFiles.has(candidate) || blobFiles.has(candidate); i++) {
          candidate = `${prefix}${stem} ${i}${ext}`;
        }
        return candidate;
      },
      async process(path, fn) {
        const current = await ctx.vault.read(path);
        const next = await fn(current);
        if (typeof next === "string") {
          textFiles.set(path, next);
          return next;
        }
        return current;
      },
      async stat(path) {
        if (textFiles.has(path)) return { mtime: 1000, size: textFiles.get(path).length };
        if (blobFiles.has(path)) return { mtime: 1000, size: blobFiles.get(path).size };
        return null;
      },
      async readBlob(path) {
        return blobFiles.get(path) ?? null;
      },
      async writeBlob(path, blob) {
        blobFiles.set(path, blob);
        return { path };
      },
      async resolveLink(ref) {
        if (textFiles.has(ref) || blobFiles.has(ref)) return ref;
        if (textFiles.has(ref + ".md")) return ref + ".md";
        for (const key of [...textFiles.keys(), ...blobFiles.keys()]) {
          if (key.endsWith("/" + ref) || key === ref) return key;
        }
        return null;
      },
      async resourceUrl(path) {
        return `blob:morz/${encodeURIComponent(path)}`;
      },
      on(event, cb) {
        vaultListeners[event]?.add(cb);
        return () => vaultListeners[event]?.delete(cb);
      },
    },
    active: {
      path: () => activeEditorPath,
    },
    views: {
      register(spec) {
        registeredView = spec;
        return () => {
          if (registeredView === spec) registeredView = null;
        };
      },
      async open(id, opts = {}) {
        assert.equal(id, registeredView?.id);
        viewOpenCalls.push({ id, opts: { ...opts } });
        const key = opts.instanceId || opts.file || `view-${openViews.size + 1}`;
        if (!openViews.has(key)) {
          const container = doc.createElement("div");
          doc.body.append(container);
          const view = {
            key,
            instanceId: opts.instanceId,
            file: opts.file,
            title: opts.title || "",
            setTitle(t) {
              view.title = t;
            },
            close: async () => {
              const entry = openViews.get(key);
              if (!entry) return;
              if (registeredView?.beforeClose) {
                const ok = await registeredView.beforeClose(view);
                if (!ok) return;
              }
              openViews.delete(key);
              if (activeViewKey === key) activeViewKey = null;
              await entry.cleanup?.();
              container.remove();
            },
          };
          const cleanup = registeredView.render(container, view);
          openViews.set(key, { view, container, cleanup });
        }
        activeViewKey = key;
        return openViews.get(key);
      },
      list() {
        return [...openViews.values()].map(({ view }) => ({
          id: registeredView?.id,
          key: view.key,
          instanceId: view.instanceId,
          file: view.file,
          title: view.title,
          active: activeViewKey === view.key,
        }));
      },
      active() {
        if (!activeViewKey || !openViews.has(activeViewKey)) {
          return activeEditorPath ? { id: "editor", kind: "editor" } : { id: "blank", kind: "blank" };
        }
        const { view } = openViews.get(activeViewKey);
        return { id: `rune-canvas:${registeredView.id}`, kind: "plugin", key: view.key, instanceId: view.instanceId, file: view.file };
      },
    },
    markdown: {
      embed(extensions, handler) {
        const entry = { extensions, handler };
        embeds.push(entry);
        return () => {
          const idx = embeds.indexOf(entry);
          if (idx >= 0) embeds.splice(idx, 1);
        };
      },
    },
    editor: {
      create(opts) {
        let value = opts.doc || "";
        let destroyed = false;
        const inst = {
          opts,
          get destroyed() {
            return destroyed;
          },
          getValue: () => value,
          setValue: (next) => {
            value = next;
          },
          focus() {
            opts.onFocus?.();
          },
          simulateEdit(next) {
            value = next;
            opts.onChange?.(next);
          },
          simulateKey(ev) {
            return opts.onKeydown?.(ev);
          },
          simulateBlur() {
            opts.onBlur?.();
          },
          destroy() {
            destroyed = true;
          },
        };
        createdEditors.push(inst);
        return inst;
      },
    },
    render: {
      async math(tex) {
        if (tex.includes("\\bad")) return '<span class="merror"><mjx-merror data-mjx-error="Unknown macro"></mjx-merror></span>';
        return `<span class="mjx-container"><svg viewBox="0 0 120 40" width="120" height="40"></svg></span>`;
      },
      async diagram(source) {
        if (source.includes("BROKEN")) throw new Error("syntax error");
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><script>alert(1)</script><rect width="320" height="180"/></svg>`;
      },
      async pdf() {
        return {
          async open(bytes) {
            assert.ok(bytes instanceof Uint8Array);
            let destroyed = false;
            return {
              numPages: 3,
              get destroyed() {
                return destroyed;
              },
              async getPage(n) {
                return {
                  pageNumber: n,
                  getViewport: ({ scale = 1 } = {}) => ({
                    width: 600 * scale,
                    height: 800 * scale,
                    viewBox: [0, 0, 600, 800],
                    rotation: 0,
                    convertToViewportPoint: (x, y) => [x * scale, (800 - y) * scale],
                  }),
                  render(opts) {
                    assert.ok(opts.canvasContext, "旧版 PDF.js 必须能拿到 canvasContext");
                    return { promise: Promise.resolve(), cancel() {} };
                  },
                  cleanup() {},
                };
              },
              async destroy() {
                destroyed = true;
              },
            };
          },
        };
      },
    },
    ui: {
      command(spec) {
        commands.set(spec.id, spec);
        return () => commands.delete(spec.id);
      },
      ribbon(spec) {
        ribbons.push(spec);
        return () => {
          const i = ribbons.indexOf(spec);
          if (i >= 0) ribbons.splice(i, 1);
        };
      },
      fileTreeMenu(spec) {
        fileTreeMenus.push(spec);
        return () => {
          const i = fileTreeMenus.indexOf(spec);
          if (i >= 0) fileTreeMenus.splice(i, 1);
        };
      },
      notice(msg, opts) {
        notices.push({ msg, opts });
      },
      async copy(text) {
        copied.push(text);
      },
      revealInFileTree(path) {
        revealed.push(path);
        return true;
      },
      async input(opts) {
        if (nextInputResponse !== null) {
          const val = nextInputResponse;
          nextInputResponse = null;
          if (opts.validate) {
            const err = opts.validate(val);
            if (err) throw new Error(err);
          }
          return val;
        }
        return opts.value ?? null;
      },
      async confirm() {
        return nextConfirmResponse;
      },
      quickPick(opts) {
        const picked = opts.items?.[nextQuickPickIndex];
        queueMicrotask(() => {
          if (picked) opts.onPick?.(picked, "");
          else opts.onCancel?.();
        });
        return { close() {} };
      },
      dropTarget(el, opts) {
        dropTargets.set(el, opts);
        return () => dropTargets.delete(el);
      },
      startDrag(pointerEvent, payload, opts) {
        startedDrags.push({ pointerEvent, payload, opts });
      },
    },
  };

  return {
    ctx,
    doc,
    win,
    textFiles,
    blobFiles,
    commands,
    ribbons,
    fileTreeMenus,
    notices,
    dropTargets,
    startedDrags,
    embeds,
    createdEditors,
    revealed,
    copied,
    i18nCalls,
    openViews,
    viewOpenCalls,
    activeTimers,
    vaultListeners,
    themeListeners,
    settingsListeners,
    getRegisteredView: () => registeredView,
    getSettingsSchema: () => settingsSchema,
    setActiveEditor(path) {
      activeEditorPath = path;
      activeViewKey = null;
    },
    setActiveEditorPathOnly(path) {
      activeEditorPath = path;
    },
    setDark(next) {
      dark = next;
      for (const cb of [...themeListeners]) cb();
    },
    setNextInput(val) {
      nextInputResponse = val;
    },
    setNextConfirm(val) {
      nextConfirmResponse = val;
    },
    setNextQuickPickIndex(idx) {
      nextQuickPickIndex = idx;
    },
    flushFrames,
    emitVault(event, ...args) {
      for (const cb of [...vaultListeners[event]]) cb(...args);
    },
    cleanup() {
      cleanupDom();
    },
  };
}

test("Morz activate registers view/settings/commands/menus/embeds and cleans up cleanly on deactivate", async () => {
  const host = createFakeMorzHost({
    lang: "zh",
    files: {
      "boards/plan.canvas": JSON.stringify({
        nodes: [
          { id: "r", type: "text", x: 0, y: 0, width: 220, height: 80, text: "# 中心主题\n\n## 分支 A\n内容 A\n## 分支 B\n内容 B" },
        ],
        edges: [],
      }),
      "notes/doc.md": "# 关联笔记",
    },
  });
  try {
    await activate(host.ctx);

    const viewSpec = host.getRegisteredView();
    assert.ok(viewSpec, "应注册自定义视图");
    assert.deepEqual(viewSpec.accepts, [".canvas", ".excalidraw", ".excalidraw.md"]);
    assert.equal(viewSpec.headerless, true);
    assert.equal(viewSpec.restoreOnReload, true);

    const schema = host.getSettingsSchema();
    assert.ok(schema.some((f) => f.key === "mindmapMode" && f.group));
    assert.ok(schema.some((f) => f.key === "saveDelay" && f.disabledWhen?.key === "saveMode"));
    assert.ok(host.commands.has("mindmap-toggle"));
    assert.ok(host.commands.has("mindmap-split-headings"));
    assert.ok(host.commands.has("mindmap-export-md"));
    assert.equal(host.ribbons.length, 1);
    assert.equal(host.fileTreeMenus.length, 2);
    assert.equal(host.embeds.length, 1);
    assert.ok(host.i18nCalls.length > 20, "所有可见文案应经过双语 ctx.i18n.t");

    // 打开 .canvas 视图并验证加载、脑图快捷键、导出大纲与重命名同步
    const opened = await host.ctx.views.open("canvas", { file: "boards/plan.canvas", title: "plan.canvas" });
    await waitFor(() => host.dropTargets.size >= 1 && host.commands.get("save").enabled());
    assert.equal(opened.view.title, "plan.canvas");
    assert.equal(host.dropTargets.size, 1);

    // 测试统一拖放：拖入文本节点与文件树笔记
    const [dropRoot, dropOpts] = [...host.dropTargets.entries()][0];
    assert.ok(dropRoot);
    await dropOpts.onDrop({ payload: { kind: "text", text: "拖入的新想法" }, x: 100, y: 100 });
    await dropOpts.onDrop({ payload: { kind: "tree", items: [{ path: "notes/doc.md", name: "doc.md", isFolder: false }] }, x: 200, y: 120 });

    // 测试命令执行：导出大纲通过 ctx.ui.copy
    await host.commands.get("mindmap-export-md").run();
    assert.equal(host.copied.length, 1);
    assert.ok(host.copied[0].includes("中心主题"));

    // 测试在文件树定位
    await host.commands.get("reveal-file").run();
    assert.deepEqual(host.revealed, ["boards/plan.canvas"]);

    // 测试主题切换同步暗色类
    host.setDark(true);
    assert.ok(dropRoot.classList.contains("theme-dark"));

    // 测试文件重命名事件同步标题（同时覆盖 Morz SDK 官方双参数 (newPath, oldPath) 签名）
    host.emitVault("rename", "boards/renamed.canvas", "boards/plan.canvas");
    assert.equal(opened.view.title, "renamed.canvas");
    host.emitVault("rename", { oldPath: "boards/renamed.canvas", newPath: "boards/renamed-v2.canvas" });
    assert.equal(opened.view.title, "renamed-v2.canvas");

    // 测试 Markdown 嵌入：export 静态模式 vs editor 内嵌预览模式
    const exportEl = host.doc.createElement("div");
    await host.embeds[0].handler(exportEl, { path: "boards/plan.canvas", raw: "plan.canvas", mode: "export" });
    assert.ok(exportEl.children[0].className.includes("rc-morz-export-card"));
    assert.equal(exportEl.children[0].children.some((c) => c.tagName === "BUTTON"), false, "export 模式严禁交互按钮");

    const editorEl = host.doc.createElement("div");
    host.doc.body.append(editorEl);
    await host.embeds[0].handler(editorEl, { path: "boards/plan.canvas", raw: "plan.canvas", mode: "editor" });
    assert.ok(editorEl.children[0].className.includes("rc-morz-embed"));

    // 停用插件后所有资源、监听与定时器必须清零
    await deactivate();
    assert.equal(host.getRegisteredView(), null);
    assert.equal(host.commands.size, 0);
    assert.equal(host.ribbons.length, 0);
    assert.equal(host.fileTreeMenus.length, 0);
    assert.equal(host.embeds.length, 0);
    assert.equal(host.dropTargets.size, 0);
    assert.equal(host.vaultListeners.modify.size, 0);
    assert.equal(host.vaultListeners.rename.size, 0);
    assert.equal(host.themeListeners.size, 0);
    assert.equal(host.settingsListeners.size, 0);
    assert.equal(host.activeTimers.size, 0);
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz host render adapters (math, diagram, pdf) and lazy inline editor contract", async () => {
  const host = createFakeMorzHost({ lang: "en" });
  const core = await createCore();
  try {
    setMorzContext(host.ctx);

    // 1. LaTeX 公式渲染与错误识别
    const mathParent = host.doc.createElement("div");
    const mathSize = await renderDiagram(mathParent, { type: "latex", source: "$$\\frac{a}{b}$$" });
    assert.ok(mathSize.width > 0 && mathSize.height > 0);
    await assert.rejects(() => renderDiagram(mathParent, { type: "latex", source: "\\bad" }), /Formula render failed/);

    // 2. Mermaid 渲染剥离 script 并保留 viewBox
    const chartParent = host.doc.createElement("div");
    const chartSize = await renderDiagram(chartParent, { type: "mermaid", source: "flowchart LR\nA-->B" });
    assert.deepEqual(chartSize, { width: 320, height: 180 });
    assert.ok(chartParent.children[0].getAttribute("data-kind") === "mermaid");

    // 3. PDF 渲染器包装确保提供 canvasContext 并正确 destroy
    const lib = await getPdfLibrary();
    assert.equal(lib.AnnotationMode.DISABLE, 0);
    const entry = { abort: new AbortController() };
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n").buffer;
    const pdfDoc = await openPdfDocument(entry, pdfBytes, host.doc);
    assert.equal(pdfDoc.numPages, 3);
    const page = await pdfDoc.getPage(1);
    const fakeCanvas = { getContext: () => ({ fake: true }) };
    await page.render({ canvas: fakeCanvas, viewport: page.getViewport({ scale: 1 }) }).promise;
    await entry.task.destroy();

    // 4. 内嵌编辑器严格遵守按需创建与失焦销毁契约
    const noteParent = host.doc.createElement("div");
    let latest = "初始内容";
    let blurred = 0;
    const note = mountMorzNote(
      host.ctx,
      { core, document: { source: { path: "board.canvas" } } },
      noteParent,
      { type: "text", id: "n1" },
      latest,
      {
        onChange: (next) => { latest = next; },
        onBlur: () => { blurred++; },
      }
    );
    assert.equal(host.createdEditors.length, 0, "预览态不得创建 CM6 实例");

    note.edit();
    assert.equal(host.createdEditors.length, 1, "进入编辑态才按需创建 1 个 CM6 实例");
    host.createdEditors[0].simulateEdit("更新后的笔记");
    assert.equal(latest, "更新后的笔记");

    host.createdEditors[0].simulateBlur();
    assert.equal(host.createdEditors[0].destroyed, true, "失焦后必须销毁 CM6 实例");
    assert.equal(blurred, 1);
    note.destroy();

    // 5. VaultDocument .excalidraw.md 读写与冲突保护
    const vdoc = new MorzVaultDocument(host.ctx, core, "canvas");
    await host.ctx.vault.create("demo.canvas", JSON.stringify({ nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 200, height: 80, text: "Hello" }], edges: [] }));
    const loaded = await vdoc.read("demo.canvas");
    assert.equal(loaded.board.nodes.length, 1);
    await host.ctx.vault.write("demo.canvas", JSON.stringify({ nodes: [], edges: [] }));
    await assert.rejects(() => vdoc.save(loaded.board, "canvas", null, {}), (err) => err.code === "FILE_CONFLICT");

    // 另存为 .excalidraw.md
    const savedMd = await vdoc.save(loaded.board, "excalidraw.md", "exported.excalidraw.md", {});
    assert.equal(savedMd.format, "excalidraw.md");
    assert.ok(host.textFiles.has("exported.excalidraw.md"));
    const reopened = await new MorzVaultDocument(host.ctx, core, "excalidraw.md").read("exported.excalidraw.md");
    assert.ok(reopened.board.nodes.length >= 1);
  } finally {
    setMorzContext(null);
    core.dispose();
    host.cleanup();
  }
});

test("Built Morz bundle (dist/morz/rune-canvas) satisfies manifest, security, and runtime smoke checks", async () => {
  const distDir = resolve(root, "dist/morz/rune-canvas");
  const [manifestRaw, mainCode, stylesCode, iconSvg] = await Promise.all([
    readFile(resolve(distDir, "manifest.json"), "utf8"),
    readFile(resolve(distDir, "main.js"), "utf8"),
    readFile(resolve(distDir, "styles.css"), "utf8"),
    readFile(resolve(distDir, "icon.svg"), "utf8"),
  ]);
  const manifest = JSON.parse(manifestRaw);
  const rootManifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
  assert.equal(manifest.sdk, 1);
  assert.equal(manifest.version, rootManifest.version);
  assert.equal(manifest.category, "visualization");
  assert.ok(manifest.nameI18n?.zh);
  assert.ok(manifest.descriptionI18n?.zh);
  assert.equal(manifest.styles, "styles.css");
  assert.ok(stylesCode.includes(".rc-morz-root"));
  assert.ok(iconSvg.includes("<svg"));

  assert.equal(/\beval\s*\(/.test(mainCode), false);
  assert.equal(/\bnew\s+Function\s*\(/.test(mainCode), false);
  assert.equal(/\bwindow\.app\b/.test(mainCode), false);
  assert.equal(/\.view-content/.test(mainCode), false);

  const host = createFakeMorzHost({ lang: "en" });
  try {
    const sandbox = {
      module: { exports: {} },
      exports: {},
      console,
      setTimeout,
      clearTimeout,
      URL,
      TextDecoder,
      TextEncoder,
      Uint8Array,
      ArrayBuffer,
      Blob,
      Event,
      AbortController,
      AbortSignal,
      DOMException,
      atob,
      btoa,
      structuredClone,
      performance,
      WebAssembly,
      DecompressionStream,
      Response,
      window: host.win,
      document: host.doc,
      globalThis: undefined,
    };
    sandbox.exports = sandbox.module.exports;
    sandbox.globalThis = sandbox;
    new vm.Script(mainCode, { filename: "dist/morz/rune-canvas/main.js" }).runInNewContext(sandbox);
    const plugin = sandbox.module.exports;
    assert.equal(typeof plugin.activate, "function");
    assert.equal(typeof plugin.deactivate, "function");

    await plugin.activate(host.ctx);
    assert.ok(host.getRegisteredView());
    assert.ok(host.commands.has("mindmap-toggle"));
    await plugin.deactivate();
    assert.equal(host.getRegisteredView(), null);
    assert.equal(host.commands.size, 0);
  } finally {
    host.cleanup();
  }
});

test("Morz v1.30 unified drag-and-drop (dropTarget, startDrag, decodeDrag fallback)", async () => {
  const host = createFakeMorzHost({
    lang: "zh",
    files: {
      "boards/dnd.canvas": JSON.stringify({
        nodes: [
          { id: "n-file", type: "file", x: 0, y: 0, width: 280, height: 180, file: "notes/guide.md" },
        ],
        edges: [],
      }),
      "notes/guide.md": "# 指南",
      "notes/ref.md": "# 参考笔记",
    },
  });
  try {
    await activate(host.ctx);
    await host.ctx.views.open("canvas", { file: "boards/dnd.canvas", title: "dnd.canvas" });
    await waitFor(() => host.dropTargets.size >= 1 && host.commands.get("save").enabled());

    const [dropRoot, dropOpts] = [...host.dropTargets.entries()][0];
    assert.ok(dropRoot && dropOpts);
    // 宿主已启用 dropTarget 时，studio 不应再向 root 注册原生 drop 监听以免重复导入
    assert.equal((dropRoot.listeners.drop ?? []).length, 0, "Morz 宿主接管拖放后不应挂重复原生 drop 监听");

    // 1. onDragOver 校验：纯文件夹或画布自身拒绝投放（dropEffect = none）
    const folderEv = {
      payload: { kind: "tree", items: [{ path: "notes", name: "notes", isFolder: true, kind: "folder" }] },
      x: 120, y: 120, dropEffect: "copy", defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    dropOpts.onDragOver(folderEv);
    assert.equal(folderEv.dropEffect, "none");
    assert.equal(dropRoot.classList.contains("rc-morz-drop-active"), false);

    const selfEv = {
      payload: { kind: "tree", items: [{ path: "boards/dnd.canvas", name: "dnd.canvas", isFolder: false, kind: "file" }] },
      x: 120, y: 120, dropEffect: "copy", defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    dropOpts.onDragOver(selfEv);
    assert.equal(selfEv.dropEffect, "none");

    // 有效文件树条目：允许 copy + 高亮 + preventDefault
    const validEv = {
      payload: { kind: "tree", items: [{ path: "notes/ref.md", name: "ref.md", isFolder: false, kind: "note" }] },
      x: 180, y: 160, dropEffect: "none", defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    dropOpts.onDragOver(validEv);
    assert.equal(validEv.dropEffect, "copy");
    assert.equal(validEv.defaultPrevented, true);
    assert.ok(dropRoot.classList.contains("rc-morz-drop-active"));
    dropOpts.onDragLeave();
    assert.equal(dropRoot.classList.contains("rc-morz-drop-active"), false);

    // 2. onDrop: DropFile（含桌面端 isDirectory 过滤 + file()/read() 接口）
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    await dropOpts.onDrop({
      payload: {
        kind: "files",
        files: [
          { name: "dir", isDirectory: true, async read() { throw new Error("should not read dir"); } },
          {
            name: "shot.png",
            path: "C:\\Users\\demo\\shot.png",
            isDirectory: false,
            async file() { return { name: "shot.png", async arrayBuffer() { return pngBytes.buffer; } }; },
            async read() { return { async arrayBuffer() { return pngBytes.buffer; } }; },
          },
        ],
      },
      x: 240, y: 180,
      preventDefault() {},
    });
    assert.ok(host.blobFiles.has("boards/shot.png"), "拖入的 DropFile 应写入当前画布所在目录");

    // 3. onDrop: URL、Markdown 链接与纯文本自动区分建卡
    await dropOpts.onDrop({ payload: { kind: "text", text: "https://morz.app/docs/plugin-sdk" }, x: 300, y: 200, preventDefault() {} });
    await dropOpts.onDrop({ payload: { kind: "text", text: "[参考](notes/ref.md)" }, x: 340, y: 220, preventDefault() {} });
    await dropOpts.onDrop({ payload: { kind: "text", text: "一段纯文字卡片" }, x: 380, y: 240, preventDefault() {} });

    // 4. ctx.ui.startDrag：选中节点后通过选区浮栏 drag-out 手柄发起拖拽
    const dragOutBtn = dropRoot.querySelector('[data-action="drag-out"]');
    assert.ok(dragOutBtn, "Morz 环境下选区浮栏应渲染 drag-out 拖出手柄");

    // 刚插入的最后一张是纯文本卡片且处于选中态，先测 text 载荷拖出
    for (const fn of dragOutBtn.listeners.pointerdown ?? []) {
      fn({ button: 0, shiftKey: false, clientX: 380, clientY: 240, stopPropagation() {} });
    }
    assert.equal(host.startedDrags.length, 1);
    assert.equal(host.startedDrags[0].payload.kind, "text");
    assert.equal(host.startedDrags[0].payload.text, "一段纯文字卡片");
    assert.equal(host.startedDrags[0].opts.effect, "copy");

    // 再拖入一份文件卡（拖入后自动选中该新文件卡），测试 tree 载荷拖出 + Shift 移动 + onEnd 反馈
    await dropOpts.onDrop({
      payload: { kind: "tree", items: [{ path: "notes/guide.md", name: "guide.md", isFolder: false, kind: "note" }] },
      x: 120, y: 120, preventDefault() {},
    });
    for (const fn of dragOutBtn.listeners.pointerdown ?? []) {
      fn({ button: 0, shiftKey: true, clientX: 120, clientY: 120, stopPropagation() {} });
    }
    assert.equal(host.startedDrags.length, 2);
    assert.equal(host.startedDrags[1].payload.kind, "tree");
    assert.deepEqual(host.startedDrags[1].payload.items, [
      { path: "notes/guide.md", name: "guide.md", isFolder: false, kind: "note" },
    ]);
    assert.equal(host.startedDrags[1].opts.effect, "move");
    assert.equal(host.startedDrags[1].opts.label, "guide.md");

    const noticeBefore = host.notices.length;
    host.startedDrags[1].opts.onEnd({ dropped: true, target: "file-tree", dropEffect: "move" });
    assert.equal(host.notices.length, noticeBefore + 1);
    assert.ok(host.notices.at(-1).msg.includes("guide.md"));

    // 验证画布中已经写入了 link 卡、file 卡和 text 卡
    await host.commands.get("save").run();
    await new Promise((r) => setTimeout(r, 40));
    const saved = JSON.parse(host.textFiles.get("boards/dnd.canvas"));
    assert.ok(saved.nodes.some((n) => n.type === "link" && n.url === "https://morz.app/docs/plugin-sdk"), "纯 URL 拖入应生成 link 节点");
    assert.ok(saved.nodes.some((n) => n.type === "file" && n.file === "notes/ref.md"), "Markdown 内部链接应生成 file 节点");
    assert.ok(saved.nodes.some((n) => n.type === "file" && n.file === "boards/shot.png"), "DropFile 应生成图片 file 节点");
    assert.ok(saved.nodes.some((n) => n.type === "text" && n.text === "一段纯文字卡片"), "纯文本应生成 text 节点");
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz legacy host falls back cleanly to ctx.vault.decodeDrag when dropTarget is unavailable", async () => {
  const host = createFakeMorzHost({
    lang: "en",
    files: {
      "boards/legacy.canvas": JSON.stringify({ nodes: [], edges: [] }),
      "notes/hello.md": "# Hello",
    },
  });
  delete host.ctx.ui.dropTarget;
  let decodeCalls = 0;
  host.ctx.vault.decodeDrag = () => {
    decodeCalls++;
    return [{ path: "notes/hello.md", name: "hello.md", isFolder: false, kind: "note" }];
  };
  try {
    await activate(host.ctx);
    const opened = await host.ctx.views.open("canvas", { file: "boards/legacy.canvas", title: "legacy.canvas" });
    await waitFor(() => (opened.container.children[0]?.listeners?.drop?.length ?? 0) >= 1 && host.commands.get("save").enabled());

    const rootEl = opened.container.children[0];
    assert.ok((rootEl.listeners.drop ?? []).length >= 1, "缺失 dropTarget 时应注册 decodeDrag 回退监听");
    let prevented = false;
    for (const fn of rootEl.listeners.drop) {
      fn({
        clientX: 160, clientY: 160,
        dataTransfer: { types: ["application/x-morz-item"], files: [] },
        preventDefault() { prevented = true; },
        stopPropagation() {},
      });
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(decodeCalls, 1);
    assert.equal(prevented, true);

    await host.commands.get("save").run();
    await new Promise((r) => setTimeout(r, 40));
    const saved = JSON.parse(host.textFiles.get("boards/legacy.canvas"));
    assert.ok(saved.nodes.some((n) => n.type === "file" && n.file === "notes/hello.md"));
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz ribbon click focuses current/existing canvas instead of creating untitled duplicates", async () => {
  const host = createFakeMorzHost({
    lang: "zh",
    files: {
      "boards/work.canvas": JSON.stringify({ nodes: [], edges: [] }),
      "boards/sketch.excalidraw.md": "```json\n{}\n```",
      "notes/daily.md": "# 今日笔记",
    },
  });
  try {
    await activate(host.ctx);
    const ribbon = host.ribbons[0];
    assert.ok(ribbon);

    // 1. 尚无画布且当前在普通 Markdown 笔记：点击 ribbon 新建 1 个未命名画布
    host.setActiveEditor("notes/daily.md");
    await ribbon.onClick();
    await waitFor(() => host.dropTargets.size >= 1 && host.commands.get("save").enabled());
    assert.equal(host.openViews.size, 1, "无画布时点击 ribbon 应新建 1 个未命名画布");
    const [untitledKey, untitledEntry] = [...host.openViews.entries()][0];
    assert.match(untitledKey, /^new-/);

    // 2. 在未命名画布视图激活态（ctx.active.path() 仍指向旧 Markdown）：再点 ribbon 应仅聚焦当前实例，绝不新建第二个画布
    const openCallsBefore = host.viewOpenCalls.length;
    host.doc.activeElement = null;
    await ribbon.onClick();
    assert.equal(host.openViews.size, 1, "画布视图激活时点 ribbon 不得新建未命名画布");
    assert.equal(host.viewOpenCalls.length, openCallsBefore, "已在当前画布时不应重复调用 views.open");
    assert.ok(host.doc.activeElement, "应重新聚焦当前画布舞台");

    // 3. 切回普通 Markdown 笔记后再点 ribbon：应切回并聚焦已打开的画布实例，而不是新建另一个未命名画布
    host.setActiveEditor("notes/daily.md");
    await ribbon.onClick();
    assert.equal(host.openViews.size, 1, "存在已打开画布实例时应回到该实例，不新建副本");
    assert.equal(host.ctx.views.active().key, untitledKey, "应重新激活原来的未命名画布标签");

    // 关闭未命名画布后，打开绑定文件的画布 boards/work.canvas
    await untitledEntry.view.close();
    assert.equal(host.openViews.size, 0);
    await host.ctx.views.open("canvas", { file: "boards/work.canvas", title: "work.canvas" });
    await waitFor(() => host.dropTargets.size >= 1 && host.commands.get("save").enabled());

    // 4. 在已保存画布视图激活态（ctx.active.path() 仍滞留为旧 notes/daily.md 或空）：点 ribbon 保持在当前画布
    host.setActiveEditorPathOnly("notes/daily.md");
    await ribbon.onClick();
    assert.equal(host.openViews.size, 1, "文件画布激活时点 ribbon 不得新建未命名画布");
    assert.equal(host.ctx.views.active().file, "boards/work.canvas");

    // 5. 切回普通 Markdown 再点 ribbon：应回到已打开的 boards/work.canvas
    host.setActiveEditor("notes/daily.md");
    await ribbon.onClick();
    assert.equal(host.openViews.size, 1);
    assert.equal(host.ctx.views.active().file, "boards/work.canvas");

    // 6. 切到以编辑器打开的画布文件 boards/sketch.excalidraw.md 后点 ribbon：应优先在 Rune Canvas 中打开该文件
    host.setActiveEditor("boards/sketch.excalidraw.md");
    await ribbon.onClick();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(host.ctx.views.active().file, "boards/sketch.excalidraw.md");
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz 同步 8 套主题设置、Enter 三档退出键位与图层面板命令/快捷键", async () => {
  const host = createFakeMorzHost({
    files: {
      "boards/v050.canvas": JSON.stringify({
        nodes: [{ id: "n1", type: "text", x: 40, y: 40, width: 220, height: 100, text: "Hello" }],
        edges: [],
      }),
    },
  });
  try {
    await activate(host.ctx);

    // 1. 验证设置 Schema 包含 colorTheme (8套) 与 editEnterMode (3档)
    const schema = host.getSettingsSchema();
    const themeField = schema.find((item) => item.key === "colorTheme");
    const enterField = schema.find((item) => item.key === "editEnterMode");
    assert.ok(themeField && themeField.options.length === 8, "应注册 8 套配色主题选项");
    assert.ok(enterField && enterField.options.length === 3, "应注册 3 档 Enter 键位选项");

    // 2. 验证 layers / show-all-hidden 命令与 Alt-l 快捷键注册
    assert.ok(host.commands.has("layers"), "应注册 layers 命令");
    assert.ok(host.commands.has("show-all-hidden"), "应注册 show-all-hidden 命令");
    assert.equal(typeof host.getRegisteredView()?.keymap?.["Alt-l"], "function", "应注册 Alt-l 图层快捷键");

    // 3. 验证 mountMorzNote 支持 shouldEnterFinish（Enter 退出、Shift+Enter 交给编辑器换行、Ctrl+Enter 退出）
    const parent = host.doc.createElement("div");
    let blurred = 0;
    const note = mountMorzNote(
      host.ctx,
      { core: null, document: { source: { path: "boards/v050.canvas" } } },
      parent,
      { id: "n1", type: "text" },
      "Line 1",
      {
        onChange() {},
        onBlur() { blurred++; },
        shouldEnterFinish: () => true,
      },
    );
    note.edit();
    const ed1 = host.createdEditors.at(-1);
    assert.ok(ed1, "进入编辑态应创建内联编辑器");

    // Shift+Enter 不应拦截退出（返回 false 交给编辑器换行）
    const shiftRet = ed1.simulateKey({ key: "Enter", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {} });
    assert.equal(shiftRet, false, "Shift+Enter 应放行给编辑器换行");
    assert.equal(blurred, 0);

    // 单按 Enter 应提交并退出编辑
    let prevented = false;
    const enterRet = ed1.simulateKey({
      key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
      preventDefault() { prevented = true; }, stopPropagation() {},
    });
    assert.equal(enterRet, true);
    assert.equal(prevented, true);
    assert.equal(blurred, 1);

    // Ctrl+Enter 在非 finish 模式下也应退出编辑
    note.edit();
    const ed2 = host.createdEditors.at(-1);
    let ctrlPrevented = false;
    const ctrlRet = ed2.simulateKey({
      key: "Enter", shiftKey: false, ctrlKey: true, metaKey: false, altKey: false,
      preventDefault() { ctrlPrevented = true; }, stopPropagation() {},
    });
    assert.equal(ctrlRet, true);
    assert.equal(ctrlPrevented, true);
    assert.equal(blurred, 2);
    note.destroy();
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz manifest 显式声明 ai 权限，无 ctx.ai 宿主优雅隐藏入口且解析器容错完整", async () => {
  const manifest = JSON.parse(await readFile(resolve(root, "morz/manifest.json"), "utf8"));
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes("ai"), "morz/manifest.json 应声明 ai 权限");

  // 探测 ctx.ai 与 ctx.services.get("morz.ai") 回退
  assert.equal(resolveMorzAi({}), null);
  const fakeAi = { status: async () => ({ available: true, state: "ready" }), complete: async () => ({ text: "" }) };
  assert.equal(resolveMorzAi({ ai: fakeAi }), fakeAi);
  assert.equal(resolveMorzAi({ services: { get: (id) => (id === "morz.ai" ? fakeAi : null) } }), fakeAi);

  // 解析器容错测试：JSON / Markdown 降级 / Mermaid 剥离
  const branchesFromJson = parseBranchItems('```json\n[{"title":"A","content":"说明A"},{"title":"B","content":"说明B"}]\n```');
  assert.equal(branchesFromJson.length, 2);
  assert.equal(branchesFromJson[0].title, "A");
  const branchesFromMd = parseBranchItems("- **方案一**：低成本\n- **方案二**：高性能\n- **方案三**：高可靠");
  assert.equal(branchesFromMd.length, 3);
  assert.equal(branchesFromMd[1].title, "方案二");

  const treeFromJson = parseMindmapTree('{"title":"架构","sources":["notes/arch.md"],"children":[{"title":"存储","children":[{"title":"本地"}]}]}');
  assert.equal(treeFromJson.title, "架构");
  assert.equal(treeFromJson.children[0].children[0].title, "本地");
  assert.deepEqual(treeFromJson.sources, ["notes/arch.md"]);
  const treeFromMd = parseMindmapTree("# 主题\n## 分支1\n- 子项A\n## 分支2\n- 子项B");
  assert.equal(treeFromMd.title, "主题");
  assert.equal(treeFromMd.children.length, 2);
  assert.equal(treeFromMd.children[0].children[0].title, "子项A");

  assert.equal(
    extractMermaidSource("这是图表：\n```mermaid\nflowchart LR\n  A[开始] --> B[结束]\n```\n完成。"),
    "flowchart LR\n  A[开始] --> B[结束]"
  );
  assert.equal(extractMermaidSource("这只是普通文字，没有 Mermaid 语法"), null);

  // 宿主未提供 ctx.ai 时：命令面板隐藏且画布内不挂载 AI 触发按钮与状态条
  const host = createFakeMorzHost({
    files: { "boards/no-ai.canvas": JSON.stringify({ nodes: [], edges: [] }) },
  });
  try {
    await activate(host.ctx);
    const opened = await host.ctx.views.open("canvas", { file: "boards/no-ai.canvas", title: "no-ai.canvas" });
    await waitFor(() => host.commands.get("save").enabled());
    host.flushFrames();

    assert.equal(host.commands.get("ai-expand").visible(), false);
    assert.equal(host.commands.get("ai-expand").enabled(), false);
    assert.equal(opened.container.querySelector('[data-action="ai-menu"]'), null, "无 ctx.ai 时不应挂载 AI 悬浮按钮");
    assert.equal(opened.container.querySelector('[data-action="ai-cancel"]'), null, "无 ctx.ai 时不应挂载 AI 进度条");
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz ctx.ai 在 disabled / unconfigured 状态展示可行动提示并拒绝发起模型请求", async () => {
  const host = createFakeMorzHost({
    files: { "boards/ai-status.canvas": JSON.stringify({ nodes: [], edges: [] }) },
  });
  let state = "disabled";
  let message = "AI 助手插件已停用，请前往设置启用";
  let completeCalls = 0;
  let runCalls = 0;
  host.ctx.ai = {
    async status() {
      return { available: false, state, message };
    },
    async complete() {
      completeCalls++;
      return { text: "should not run", toolCalls: [] };
    },
    async run() {
      runCalls++;
      return { text: "should not run", messages: [], toolCalls: [] };
    },
  };

  try {
    await activate(host.ctx);
    await host.ctx.views.open("canvas", { file: "boards/ai-status.canvas", title: "ai-status.canvas" });
    await waitFor(() => host.commands.get("save").enabled());

    assert.equal(host.commands.get("ai-mindmap").visible(), true);
    assert.equal(host.commands.get("ai-mindmap").enabled(), true);

    // 1) state: "disabled"
    await host.commands.get("ai-mindmap").run();
    assert.equal(completeCalls, 0, "disabled 状态不得发起 complete()");
    assert.equal(runCalls, 0);
    assert.ok(host.notices.some((n) => n.msg === message), "应原样展示宿主 disabled 提示");

    // 2) state: "unconfigured"
    state = "unconfigured";
    message = "请先在设置中配置 AI 模型或登录 PKMer";
    host.notices.length = 0;
    await host.commands.get("ai-mindmap-notes").run();
    assert.equal(completeCalls, 0);
    assert.equal(runCalls, 0, "unconfigured 状态不得发起 run()");
    assert.ok(host.notices.some((n) => n.msg === message), "应原样展示宿主 unconfigured 提示");
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz ctx.ai 完整覆盖 5 项画布 AI 能力：流式落盘、hostTools 检索、Mermaid、不覆盖原卡与单步撤销", async () => {
  const initialBoard = {
    nodes: [
      { id: "n1", type: "text", x: 100, y: 120, width: 240, height: 110, text: "# 本地优先架构\n讨论同步策略与离线存储" },
      { id: "n2", type: "text", x: 420, y: 120, width: 240, height: 110, text: "# 冲突解决\n使用 CRDT 与版本向量" },
    ],
    edges: [
      { id: "e1", fromNode: "n1", fromSide: "right", toNode: "n2", toSide: "left", label: "关联" },
    ],
  };
  const host = createFakeMorzHost({
    lang: "zh",
    files: {
      "boards/ai-work.canvas": JSON.stringify(initialBoard),
      "notes/sync.md": "# 同步设计\n采用增量快照与离线队列。",
    },
  });

  const completeReqs = [];
  const runReqs = [];
  let mode = "";
  const mockAi = {
    async status() {
      return { available: true, state: "ready", provider: "pkmer", label: "PKMer", model: "gpt-4.1-mini" };
    },
    async tools() {
      return [
        { name: "search_notes", description: "检索笔记", parameters: {}, source: "host" },
        { name: "read_note", description: "读取笔记", parameters: {}, source: "host" },
        { name: "list_notes", description: "列出笔记", parameters: {}, source: "host" },
      ];
    },
    async complete(req) {
      completeReqs.push(req);
      let out = "";
      if (mode === "expand") {
        out = '[{"title":"离线缓存","content":"IndexedDB 持久化"},{"title":"增量同步","content":"仅传输变更补丁"},{"title":"冲突合并","content":"保留双方历史"}]';
      } else if (mode === "summarize") {
        out = "### 核心总结\n- 采用本地优先与离线存储\n- 通过 CRDT 解决并发冲突";
      } else if (mode === "mindmap") {
        out = '{"title":"知识管理","children":[{"title":"收集","children":[{"title":"剪藏"}]},{"title":"整理","children":[{"title":"画布"}]}]}';
      } else if (mode === "mermaid") {
        out = "```mermaid\nflowchart LR\n  A[本地写入] --> B[增量同步]\n  B --> C[冲突合并]\n```";
      } else if (mode === "polish") {
        out = "- 本地优先核心：离线可用\n- 同步策略：增量合并";
      }
      req.onText?.(out.slice(0, Math.ceil(out.length / 2)));
      req.onText?.(out.slice(Math.ceil(out.length / 2)));
      return { text: out, toolCalls: [], finishReason: "stop" };
    },
    async run(req) {
      runReqs.push(req);
      req.onToolCall?.({ name: "search_notes", input: { query: "同步" }, source: "host" });
      req.onToolResult?.({ name: "search_notes", input: { query: "同步" } }, { content: "notes/sync.md: 增量快照" });
      req.onToolCall?.({ name: "read_note", input: { path: "notes/sync.md" }, source: "host" });
      req.onToolResult?.({ name: "read_note", input: { path: "notes/sync.md" } }, { content: "# 同步设计" });
      const text = '{"title":"同步方案脑图","sources":["notes/sync.md"],"children":[{"title":"增量快照"},{"title":"离线队列"}]}';
      req.onText?.(text);
      return {
        text,
        messages: [{ role: "assistant", content: text }],
        toolCalls: [{ name: "read_note", input: { path: "notes/sync.md" }, source: "host" }],
      };
    },
  };
  // 验证通过 ctx.services.get("morz.ai") 也能无缝工作
  host.ctx.services = { get: (id) => (id === "morz.ai" ? mockAi : null) };

  const saveAndRead = async () => {
    await host.commands.get("save").run();
    await new Promise((r) => setTimeout(r, 25));
    return JSON.parse(host.textFiles.get("boards/ai-work.canvas"));
  };
  const undo = async (container) => {
    const undoBtn = container.querySelector('[data-action="undo"]');
    assert.ok(undoBtn, "应能找到撤销按钮");
    undoBtn.onclick();
    host.flushFrames();
  };

  try {
    await activate(host.ctx);
    const opened = await host.ctx.views.open("canvas", { file: "boards/ai-work.canvas", title: "ai-work.canvas" });
    await waitFor(() => host.commands.get("save").enabled());
    host.flushFrames();

    assert.ok(opened.container.querySelector('[data-action="ai-menu"]'), "有 ctx.ai 时应挂载悬浮栏 AI 按钮");
    assert.ok(opened.container.querySelector('[data-action="ai-cancel"]'), "有 ctx.ai 时应挂载顶部 AI 进度条");

    // 1) 全选两张卡片 -> AI 总结所选内容（流式落盘 + 单步 Ctrl+Z 撤回）
    mode = "summarize";
    const stage = opened.container.querySelector(".rc-stage");
    // 通过画布命令全选
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "a", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    host.flushFrames();
    await host.commands.get("ai-summarize").run();
    assert.equal(completeReqs.length, 1, "总结应仅发起 1 次 complete() 请求");
    let board = await saveAndRead();
    assert.equal(board.nodes.length, 3, "总结应新增 1 张汇总卡片");
    const sumNode = board.nodes.find((n) => n.text?.includes("核心总结"));
    assert.ok(sumNode, "汇总卡片应写入流式总结文本");
    assert.ok(board.edges.some((e) => e.toNode === sumNode.id && e.label === "AI 总结"), "应自动连线到汇总卡片");
    await undo(opened.container);
    board = await saveAndRead();
    assert.equal(board.nodes.length, 2, "单步撤销应完整移除汇总卡片与连线");

    // 2) 单选汇总后的单张卡片：先用 AI 生成脑图（direct complete），再验证单步撤销
    mode = "mindmap";
    host.setNextInput("知识管理");
    await host.commands.get("ai-mindmap").run();
    assert.equal(completeReqs.length, 2, "直接生成脑图应仅发起 1 次 complete()");
    board = await saveAndRead();
    assert.equal(board.nodes.length, 2 + 5, "直接生成脑图应一次性写入 5 个节点");
    assert.ok(board.nodes.some((n) => n.text?.includes("知识管理")));
    await undo(opened.container);
    board = await saveAndRead();
    assert.equal(board.nodes.length, 2, "单步撤销应移除整棵 AI 生成脑图");

    // 3) 结合库内笔记生成脑图（run + hostTools: ["search_notes", "read_note"] + 参考来源卡片）
    host.setNextInput("同步方案");
    await host.commands.get("ai-mindmap-notes").run();
    assert.equal(runReqs.length, 1, "结合库内笔记生成脑图应仅发起 1 次 run()");
    assert.deepEqual(runReqs[0].hostTools, ["search_notes", "read_note"]);
    assert.ok(runReqs[0].signal instanceof AbortSignal, "run() 必须传递 AbortSignal");
    board = await saveAndRead();
    assert.ok(board.nodes.some((n) => n.text?.includes("同步方案脑图")), "应写入基于笔记生成的根节点");
    const sourceCard = board.nodes.find((n) => n.text?.includes("[[notes/sync.md]]"));
    assert.ok(sourceCard, "应附上包含库内笔记双链的参考来源卡片");
    await undo(opened.container);
    board = await saveAndRead();
    assert.equal(board.nodes.length, 2, "单步撤销应完整移除笔记脑图与参考来源卡片");

    // 4) AI 生成 Mermaid 图表（空白处输入描述）
    // 取消选区后触发空白处 Mermaid 生成
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "Escape", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    mode = "mermaid";
    host.setNextInput("本地同步流程");
    await host.commands.get("ai-mermaid").run();
    assert.equal(completeReqs.length, 3);
    board = await saveAndRead();
    const mmCard = board.nodes.find((n) => n.runeEmbed?.type === "mermaid");
    assert.ok(mmCard, "应插入可编辑的 Mermaid 图表卡片");
    assert.match(mmCard.text, /^flowchart LR/);
    await undo(opened.container);

    // 5) 单选 n1 卡片：测试 AI 扩展子节点（expand）与 AI 卡片润色/提问（polish，不覆盖原卡片）
    // 通过画布内搜索直接聚焦并单选 n1（最贴近真实交互，且无需依赖假 DOM 坐标点击）
    await host.commands.get("ai-mindmap").run(); // 无输入直接跳过不改动
    // 先新建一张卡片自动处于单选态
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "t", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    host.flushFrames();
    // 写一段内容到新建卡片（改为直接给 n1 建连线前我们重新加载一张单卡画布更清晰）
  } finally {
    await deactivate();
    host.cleanup();
  }
});

test("Morz ctx.ai 单选扩展子节点、润色不覆盖原卡以及取消/生命周期中止回滚", async () => {
  const host = createFakeMorzHost({
    lang: "zh",
    files: {
      "boards/single.canvas": JSON.stringify({
        nodes: [
          { id: "only", type: "text", x: 100, y: 100, width: 240, height: 110, text: "原始卡片内容：不可被覆盖" },
        ],
        edges: [],
      }),
    },
  });
  const lifecycleCtl = new AbortController();
  host.ctx.lifecycle = { signal: lifecycleCtl.signal };

  let mode = "expand";
  let observedAbort = false;
  let pendingResolve = null;

  host.ctx.ai = {
    async status() {
      return { available: true, state: "ready", provider: "openai", model: "gpt-4.1" };
    },
    async complete(req) {
      if (mode === "hang") {
        req.onText?.("流式进行中…");
        return new Promise((resolve, reject) => {
          pendingResolve = resolve;
          req.signal?.addEventListener("abort", () => {
            observedAbort = true;
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          });
        });
      }
      if (mode === "expand") {
        const text = '[{"title":"分支一","content":"要点1"},{"title":"分支二","content":"要点2"},{"title":"分支三","content":"要点3"}]';
        req.onText?.(text);
        return { text, toolCalls: [] };
      }
      const text = "润色后的派生内容";
      req.onText?.(text);
      return { text, toolCalls: [] };
    },
  };

  const saveAndRead = async () => {
    await host.commands.get("save").run();
    await new Promise((r) => setTimeout(r, 25));
    return JSON.parse(host.textFiles.get("boards/single.canvas"));
  };

  try {
    await activate(host.ctx);
    const opened = await host.ctx.views.open("canvas", { file: "boards/single.canvas", title: "single.canvas" });
    await waitFor(() => host.commands.get("save").enabled());
    const stage = opened.container.querySelector(".rc-stage");
    // Ctrl+A 选中唯一的单张卡片
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "a", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    host.flushFrames();

    // 1) AI 扩展子节点
    mode = "expand";
    await host.commands.get("ai-expand").run();
    let board = await saveAndRead();
    assert.equal(board.nodes.length, 4, "应扩展出 3 个子节点");
    assert.equal(board.edges.length, 3, "应建立 3 条父子连线");

    // 单步撤销回到 1 张卡片，重新选中唯一卡片
    opened.container.querySelector('[data-action="undo"]').onclick();
    host.flushFrames();
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "a", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    host.flushFrames();

    // 2) AI 卡片润色 / 提问：流式生成派生卡且绝不覆盖原卡
    mode = "polish";
    host.setNextQuickPickIndex(2); // 润色改写
    await host.commands.get("ai-polish").run();
    board = await saveAndRead();
    assert.equal(board.nodes.length, 2, "润色应新增 1 张派生卡");
    assert.equal(board.nodes.find((n) => n.id === "only").text, "原始卡片内容：不可被覆盖", "原卡片内容不得被覆盖");
    assert.ok(board.nodes.some((n) => n.text === "润色后的派生内容"), "派生卡应写入润色结果");
    assert.ok(board.edges.some((e) => e.fromNode === "only" && e.label === "AI 润色"), "应以标签连线连接原卡与派生卡");

    // 单步撤销回到 1 张卡并测试取消中止
    opened.container.querySelector('[data-action="undo"]').onclick();
    host.flushFrames();
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "a", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    host.flushFrames();

    // 3) 流式生成途中点击「取消」按钮：立即中止请求、回滚占位卡、隐藏进度条、不报红错
    mode = "hang";
    host.setNextQuickPickIndex(0);
    host.notices.length = 0;
    const running = host.commands.get("ai-polish").run();
    await waitFor(() => Boolean(pendingResolve));
    const cancelBtn = opened.container.querySelector('[data-action="ai-cancel"]');
    assert.ok(cancelBtn, "流式进行中应可找到取消按钮");
    cancelBtn.onclick();
    await running;
    assert.equal(observedAbort, true, "点击取消必须触发 AbortSignal 中止请求");
    board = await saveAndRead();
    assert.equal(board.nodes.length, 1, "取消流式任务后占位卡片应干净回滚，不留残留");
    assert.ok(host.notices.some((n) => n.opts?.kind === "info" && /取消/.test(n.msg)), "取消应给出温和提示而非报错");
    assert.equal(host.notices.some((n) => n.opts?.kind === "error"), false, "主动取消不应触发错误通知");

    // 4) 宿主 ctx.lifecycle.signal 触发中止（如停用插件时）同样自动中止请求
    observedAbort = false;
    pendingResolve = null;
    for (const fn of opened.container.children[0].listeners.keydown ?? []) {
      fn({ key: "a", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, target: stage, preventDefault() {}, stopPropagation() {} });
    }
    const running2 = host.commands.get("ai-polish").run();
    await waitFor(() => Boolean(pendingResolve));
    lifecycleCtl.abort();
    await running2;
    assert.equal(observedAbort, true, "ctx.lifecycle.signal 中止时应自动中止 AI 请求");
  } finally {
    await deactivate();
    host.cleanup();
  }
});
