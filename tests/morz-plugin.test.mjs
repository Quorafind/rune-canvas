import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { activate, deactivate } from "../morz/main.js";
import { renderDiagram } from "../morz/diagrams.js";
import { getPdfLibrary, openPdfDocument } from "../morz/pdf-loader.js";
import { mountMorzNote } from "../morz/native-note.js";
import { MorzVaultDocument } from "../morz/vault.js";
import { setMorzContext } from "../morz/context.js";
import { createCore } from "../web/core.js";

const root = fileURLToPath(new URL("../", import.meta.url));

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
  const { document: doc, window: win, cleanup: cleanupDom } = createFakeDom();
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
  const embeds = [];
  const createdEditors = [];
  const revealed = [];
  const copied = [];
  const i18nCalls = [];

  let registeredView = null;
  const openViews = new Map();
  let activeViewKey = null;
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
    manifest: { id: "rune-canvas", version: "0.4.0", sdk: 1 },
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
    views: {
      register(spec) {
        registeredView = spec;
        return () => {
          if (registeredView === spec) registeredView = null;
        };
      },
      async open(id, opts = {}) {
        assert.equal(id, registeredView?.id);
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
      active() {
        if (!activeViewKey || !openViews.has(activeViewKey)) return null;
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
    embeds,
    createdEditors,
    revealed,
    copied,
    i18nCalls,
    openViews,
    activeTimers,
    vaultListeners,
    themeListeners,
    settingsListeners,
    getRegisteredView: () => registeredView,
    getSettingsSchema: () => settingsSchema,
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
    await new Promise((r) => setTimeout(r, 80));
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

    // 测试文件重命名事件同步标题
    host.emitVault("rename", { oldPath: "boards/plan.canvas", newPath: "boards/renamed.canvas" });
    assert.equal(opened.view.title, "renamed.canvas");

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
