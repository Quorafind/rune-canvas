import "./env.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const obsidianStub = "data:text/javascript," + encodeURIComponent(`
  export class TFile {
    constructor(path) {
      this.path = path;
      this.name = path.split("/").pop();
      this.extension = this.name.includes(".") ? this.name.split(".").pop() : "";
      this.basename = this.extension ? this.name.slice(0, -(this.extension.length + 1)) : this.name;
      this.stat = { ctime: 1000, mtime: 2000, size: 128 };
    }
  }
  export class Component {
    constructor() { this._children = []; }
    load() { this.loaded = true; }
    unload() { this.loaded = false; }
    addChild(c) { this._children.push(c); c.load?.(); return c; }
    removeChild(c) { this._children = this._children.filter(x => x !== c); c.unload?.(); }
  }
  export class ItemView extends Component {
    constructor(leaf) { super(); this.leaf = leaf; this.app = leaf?.app ?? {}; }
    registerDomEvent() {}
    registerEvent() {}
    addAction() {}
  }
  export class FileView extends ItemView { async setState() {} }
  export class Plugin extends Component {
    constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; }
  }
  export class Modal { constructor(app) { this.app = app; } }
  export class FuzzySuggestModal {}
  export class PluginSettingTab {
    constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = { empty() {} }; }
  }
  export class Setting {
    setName() { return this; }
    setDesc() { return this; }
    setHeading() { return this; }
    addToggle() { return this; }
    addDropdown() { return this; }
    addText() { return this; }
    addTextArea() { return this; }
    addButton() { return this; }
  }
  export class Scope { register() {} }
  export class Notice { constructor(msg) { this.message = msg; } }
  export class Menu {}
  export const MarkdownRenderer = { render: (app, ...args) => app.render(...args) };
  export const Platform = { isMobile: false };
  export const setIcon = () => {};
  export const normalizePath = (s) => String(s).replace(/\\\\/g, "/").replace(/\\/+/g, "/");
  export const arrayBufferToBase64 = (buf) => Buffer.from(buf).toString("base64");
  export const base64ToArrayBuffer = (b64) => Buffer.from(b64, "base64").buffer;
`);

const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "obsidian" ? { url: obsidianStub, shortCircuit: true } : next(id, ctx);
  },
});

const { TFile } = await import(obsidianStub);
const {
  serializeBaseEntry,
  extractBaseSnapshot,
  buildBaseSampleTemplate,
  mountBase,
} = await import("../obsidian/bases.js");
const {
  hasTemplaterSyntax,
  parseTemplaterFallback,
  renderBaseTemplate,
} = await import("../obsidian/templater.js");
const { default: RuneCanvasPlugin } = await import("../obsidian/main.js").finally(() => hooks.deregister());
const { createCore } = await import("../web/core.js");
const { mount } = await import("../web/studio.js");
const { canvasMenuItems } = await import("../web/ui/menu-items.js");

const settle = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

function makeDom({ queuedRaf = true } = {}) {
  const frames = new Map();
  let nextRaf = 1;
  const mkClassList = (owner) => {
    const set = new Set();
    const sync = () => { owner.className = [...set].join(" "); };
    return {
      setFromString(raw) {
        set.clear();
        for (const t of String(raw || "").split(/\s+/).filter(Boolean)) set.add(t);
      },
      add(...xs) { for (const x of xs) if (x) set.add(x); sync(); },
      remove(...xs) { for (const x of xs) set.delete(x); sync(); },
      toggle(x, on) {
        if (on === undefined) set.has(x) ? set.delete(x) : set.add(x);
        else if (on) set.add(x);
        else set.delete(x);
        sync();
      },
      contains(x) { return set.has(x); },
    };
  };
  function matchesSimple(el, sel) {
    if (!el || el.nodeType === 3) return false;
    return sel.split(",").map((s) => s.trim()).some((part) => {
      if (!part) return false;
      if (part === ".internal-embed.bases-embed") {
        return el.classList.contains("internal-embed") && el.classList.contains("bases-embed");
      }
      if (part === "a.internal-link") {
        return el.nodeName === "a" && el.classList.contains("internal-link");
      }
      if (part.startsWith("[data-key=")) {
        const expected = part.slice(10, -1).replace(/^["']|["']$/g, "");
        return el.dataset?.key === expected;
      }
      if (part === "[data-interactive]") return el.dataset?.interactive !== undefined;
      if (part.startsWith(".")) return el.classList.contains(part.slice(1));
      if (part.startsWith("#")) return el.id === part.slice(1);
      return el.nodeName === part.toLowerCase();
    });
  }
  const create = (name) => {
    let classNameVal = "";
    const el = {
      ownerDocument: null,
      nodeType: 1,
      nodeName: name.toLowerCase(),
      tagName: name.toUpperCase(),
      id: "",
      children: [],
      childNodes: [],
      attrs: {},
      dataset: {},
      style: {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      },
      listeners: new Map(),
      hidden: false,
      value: "",
      _text: "",
      tabIndex: 0,
      clientWidth: 1000,
      clientHeight: 700,
      offsetWidth: 260,
      offsetHeight: 320,
      get className() { return classNameVal; },
      set className(v) {
        classNameVal = String(v || "");
        this.classList.setFromString(classNameVal);
      },
      get textContent() {
        if (!this.childNodes.length) return this._text;
        return this.childNodes.map((c) => c.textContent ?? "").join("");
      },
      set textContent(v) {
        this.children = [];
        this.childNodes = [];
        this._text = String(v ?? "");
      },
      get lastChild() { return this.childNodes.at(-1) || null; },
      get firstElementChild() { return this.children[0] || null; },
      get nextElementSibling() {
        const list = this.parentNode?.children || [];
        return list[list.indexOf(this) + 1] || null;
      },
      get parentElement() { return this.parentNode || null; },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === "class") this.className = String(v);
        if (k === "id") this.id = String(v);
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return this.attrs[k] ?? null; },
      removeAttribute(k) { delete this.attrs[k]; },
      append(...items) {
        this._text = "";
        for (const item of items) {
          if (typeof item === "string") {
            const tn = doc.createTextNode(item);
            tn.parentNode = this;
            this.childNodes.push(tn);
            continue;
          }
          if (item.nodeName === "fragment") { this.append(...item.childNodes); continue; }
          item.parentNode = this;
          if (item.nodeType === 1) this.children.push(item);
          this.childNodes.push(item);
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, before) {
        if (item.parentNode === this) {
          this.children = this.children.filter((c) => c !== item);
          this.childNodes = this.childNodes.filter((c) => c !== item);
        }
        item.parentNode = this;
        const cIdx = before ? this.childNodes.indexOf(before) : -1;
        if (cIdx >= 0) this.childNodes.splice(cIdx, 0, item);
        else this.childNodes.push(item);
        if (item.nodeType === 1) {
          const eIdx = before ? this.children.indexOf(before) : -1;
          if (eIdx >= 0) this.children.splice(eIdx, 0, item);
          else this.children.push(item);
        }
        return item;
      },
      replaceChildren(...items) {
        this.children = [];
        this.childNodes = [];
        this._text = "";
        this.append(...items);
      },
      remove() {
        if (!this.parentNode) return;
        const p = this.parentNode;
        p.children = p.children.filter((c) => c !== this);
        p.childNodes = p.childNodes.filter((c) => c !== this);
        this.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
      dispatch(type, extra = {}) {
        const ev = {
          type,
          target: extra.target || this,
          button: 0,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          timeStamp: 100,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          ...extra,
        };
        let cur = this;
        const chain = [];
        while (cur) { chain.push(cur); cur = cur.parentNode; }
        for (const node of chain) {
          for (const fn of [...(node.listeners.get(type) || [])]) fn(ev);
        }
        return ev;
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSimple(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector(sel) {
        for (const child of this.children) {
          if (matchesSimple(child, sel)) return child;
          const found = child.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      },
      contains(other) {
        let cur = other;
        while (cur) { if (cur === this) return true; cur = cur.parentNode; }
        return false;
      },
      getBoundingClientRect() { return { left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700 }; },
      focus() { doc.activeElement = this; },
      blur() {
        if (doc.activeElement === this) doc.activeElement = doc.body;
        for (const fn of [...(this.listeners.get("blur") || [])]) fn({ type: "blur", target: this });
      },
    };
    el.classList = mkClassList(el);
    el.ownerDocument = doc;
    return el;
  };
  const winListeners = new Map();
  const win = {
    AbortController,
    performance: { now: () => 100 },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) {
      if (!queuedRaf) { fn(16); return 1; }
      const id = nextRaf++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    async flush() {
      for (let round = 0; round < 6; round++) {
        while (frames.size) {
          const list = [...frames.values()];
          frames.clear();
          for (const fn of list) fn(16);
        }
        await settle(3);
      }
    },
    setTimeout,
    clearTimeout,
    getSelection: () => ({
      rangeCount: 0,
      isCollapsed: true,
      setBaseAndExtent() {},
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
  };
  var doc = {
    defaultView: win,
    body: null,
    activeElement: null,
    hidden: false,
    createElement: create,
    createElementNS: (_, name) => create(name),
    createDocumentFragment: () => create("fragment"),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text), length: String(text).length }),
    createTreeWalker: () => ({ nextNode: () => null }),
    createRange: () => ({
      selectNodeContents() {},
      setEnd() {},
      toString: () => "",
      cloneRange() { return this; },
      collapse() {},
      getBoundingClientRect: () => ({ top: 0, bottom: 16, height: 16 }),
    }),
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body = create("body");
  doc.activeElement = doc.body;
  return { doc, win };
}

function visibleNoteText(noteEl) {
  return (noteEl?.children || [])
    .map((lineEl) => {
      if (!lineEl.childNodes?.length) return lineEl.textContent || "";
      return lineEl.childNodes
        .map((n) => {
          if (n.nodeType === 3) return n.textContent;
          if (n.classList?.contains("rc-md-mark")) {
            return lineEl.classList?.contains("rc-md-source") ? n.textContent : "";
          }
          if (n.classList?.contains("rc-md-alt")) return n.dataset?.value ?? "";
          return n.textContent ?? "";
        })
        .join("");
    })
    .join("\n");
}

test("Bases 快照序列化、实时 notifyView 钩子与表格行点击切换选中行", async () => {
  const fileA = new TFile("Projects/Alpha.md");
  const fileB = new TFile("Projects/Beta.md");
  const baseFile = new TFile("Test/Tasks.base");

  class MockStringValue {
    constructor(data) { this.icon = "lucide-text"; this.data = data; }
    toString() { return String(this.data); }
    isTruthy() { return Boolean(this.data); }
    renderTo() {}
  }
  class MockNullValue {
    constructor() { this.icon = "lucide-ban"; }
    toString() { return "null"; }
    isTruthy() { return false; }
    renderTo() {}
  }

  const entries = [
    {
      file: fileA,
      frontmatter: { stars: 5, status: "active" },
      formulaResults: new Map([["formula.score", { value: 95 }]]),
      getValue: (k) => (k === "note.owner" ? new MockStringValue("Alice") : new MockNullValue()),
    },
    {
      file: fileB,
      frontmatter: { status: "todo" },
      formulaResults: { "formula.score": 72 },
      getValue: (k) => (k === "note.owner" ? new MockStringValue("Bob") : new MockNullValue()),
    },
  ];

  const row0 = serializeBaseEntry(entries[0], ["file.name", "note.stars", "note.owner", "formula.score"]);
  assert.equal(row0.name, "Alpha");
  assert.equal(row0.stars, 5);
  assert.equal(row0.owner, "Alice");
  assert.equal(row0.formula.score, 95);
  assert.equal(row0.link, "[[Projects/Alpha|Alpha]]");

  const row1 = serializeBaseEntry(entries[1], ["file.name", "note.stars", "note.owner"]);
  assert.equal(row1.stars, null, "Obsidian NullValue 必须解包为 null 而非含 icon 的对象，确保模板 ?? 空值兜底生效");
  assert.equal(row1.owner, "Bob");

  const { doc } = makeDom();
  const parent = doc.createElement("div");
  const ctrl = {
    viewName: "高星任务",
    initialScan: false,
    query: {
      getViewConfig: () => ({ getOrder: () => ["file.name", "property.stars", "formula.score"] }),
    },
    view: { data: { data: entries } },
    notifyCalls: 0,
    notifyView() { this.notifyCalls++; },
  };
  const origNotify = ctrl.notifyView;

  let rowBLink = null;
  const snapshots = [];
  const app = {
    vault: { getFileByPath: (p) => (p === baseFile.path ? baseFile : p === fileB.path ? fileB : null) },
    metadataCache: {
      getFirstLinkpathDest: (linkpath) => {
        if (linkpath === baseFile.path) return baseFile;
        if (linkpath === "Projects/Beta") return fileB;
        return null;
      },
    },
    render: async (markdown, el, _sourcePath, comp) => {
      const embed = doc.createElement("div");
      embed.className = "internal-embed bases-embed";
      embed.setAttribute("src", markdown.slice(3, -2));

      const headerRow = doc.createElement("div");
      headerRow.className = "bases-tr";
      headerRow.setAttribute("data-ignore-swipe", "true");

      const trA = doc.createElement("div");
      trA.className = "bases-tr";
      const linkA = doc.createElement("a");
      linkA.className = "internal-link";
      linkA.setAttribute("data-href", "Projects/Alpha");
      linkA.textContent = "Alpha";
      trA.append(linkA);

      const trB = doc.createElement("div");
      trB.className = "bases-tr";
      rowBLink = doc.createElement("a");
      rowBLink.className = "internal-link";
      rowBLink.setAttribute("data-href", "Projects/Beta");
      rowBLink.textContent = "Beta";
      trB.append(rowBLink);

      embed.append(headerRow, trA, trB);
      el.append(embed);
      comp._children = [{ controller: ctrl }];
    },
  };
  const view = {
    app,
    document: {
      source: { path: "Test/Board.canvas" },
      fileFor: () => baseFile,
    },
    addChild(c) { c.load(); return c; },
    removeChild(c) { c.unload(); },
  };

  const handle = mountBase(view, parent, { id: "b1", type: "file", file: "Test/Tasks.base" }, {
    onData: (snap) => snapshots.push(snap),
  });
  await settle();

  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].count, 2);
  assert.equal(snapshots[0].row.name, "Alpha");
  assert.equal(snapshots[0].row.stars, 5);

  // 模拟点击第二行切换当前选中记录
  rowBLink.dispatch("pointerdown");
  await settle();
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[1].rowIndex, 1);
  assert.equal(snapshots[1].row.name, "Beta");
  assert.equal(snapshots[1].row.stars, null);

  // 模拟 Bases 筛选变化触发 notifyView
  ctrl.view.data.data = [entries[1]];
  ctrl.notifyView();
  await settle();
  assert.equal(ctrl.notifyCalls, 1);
  assert.equal(snapshots.length, 3);
  assert.equal(snapshots[2].count, 1);
  assert.equal(snapshots[2].row.name, "Beta");

  const sample = buildBaseSampleTemplate(snapshots[0]);
  assert.match(sample, /base\.file\.basename/);
  assert.match(sample, /stars/);

  // 销毁后应无侵入还原原始 notifyView
  handle.destroy();
  assert.equal(ctrl.notifyView, origNotify);
});

test("Templater 解析器：优先调用库内 templater-obsidian 官方解析器，未安装时无缝回退内置解析器", async () => {
  const snap = extractBaseSnapshot(
    {
      viewName: "表格",
      query: { getViewConfig: () => ({ getOrder: () => ["file.name", "stars"] }) },
      view: {
        data: {
          data: [
            { file: new TFile("Notes/One.md"), frontmatter: { stars: 9 } },
            { file: new TFile("Notes/Two.md"), frontmatter: { stars: 4 } },
          ],
        },
      },
    },
    { file: new TFile("Test/Demo.base"), path: "Test/Demo.base" }
  );

  assert.equal(hasTemplaterSyntax("普通文本"), false);
  assert.equal(hasTemplaterSyntax("共 <% base.count %> 条"), true);

  // 1) 已启用 templater-obsidian：应走官方 parse_commands 并注入 tp.base / row / rows
  const officialCalls = [];
  const appWithTp = {
    vault: { getMarkdownFiles: () => [new TFile("Notes/One.md")] },
    plugins: {
      getPlugin(id) {
        if (id !== "templater-obsidian") return null;
        return {
          templater: {
            create_running_config: (tpl, target, mode) => ({ tpl, target, mode }),
            functions_generator: {
              generate_object: async () => ({
                date: { now: () => "2026-12-24" },
              }),
            },
            parser: {
              parse_commands: async (tplText, tpObj) => {
                officialCalls.push({ tplText, tpObj });
                return parseTemplaterFallback(tplText, { tp: tpObj });
              },
            },
          },
        };
      },
    },
  };

  const tpl = "日期:<% tp.date.now() %> | 库:<% base.file.basename %>(<% rows.length %>) | 首条:<% row.name %>=<% tp.row.stars %>";
  const outOfficial = await renderBaseTemplate(appWithTp, tpl, [snap]);
  assert.equal(officialCalls.length, 1);
  assert.equal(outOfficial, "日期:2026-12-24 | 库:Demo(2) | 首条:One=9");

  // 验证用户在模板内声明同名局部变量 const row 不会与注入变量冲突
  const shadowTpl = "<%* const row = rows[1]; %><% row.name %>:<% row.stars %>";
  assert.equal(await renderBaseTemplate(appWithTp, shadowTpl, [snap]), "Two:4");
  assert.equal(await renderBaseTemplate({}, shadowTpl, [snap]), "Two:4");

  // 2) 未安装 templater-obsidian：自动回退内置同构解析器，支持 <%* %> 循环与 -%> 空白控制
  const loopTpl = [
    "### <%+ base.file.basename %>",
    "<%* for (const item of rows) { -%>",
    "- <% item.name %>: <% item.stars %>",
    "<%* } -%>",
  ].join("\n");
  const outFallback = await renderBaseTemplate({}, loopTpl, [snap]);
  assert.equal(outFallback, "### Demo\n- One: 9\n- Two: 4\n");
});

test("画布 Base 连线驱动动态卡片：双态渲染、编辑还原模板、行数据联动、右键固化与 Ctrl+Z 撤销", async () => {
  const { doc, win } = makeDom({ queuedRaf: true });
  const root = doc.createElement("div");
  doc.body.append(root);

  const core = await createCore();
  const baseSnapshots = new Map([
    [
      "base-1",
      extractBaseSnapshot(
        {
          viewName: "默认",
          query: { getViewConfig: () => ({ getOrder: () => ["file.name", "stars"] }) },
          view: {
            data: {
              data: [
                { file: new TFile("Tasks/TaskA.md"), frontmatter: { stars: 10 } },
                { file: new TFile("Tasks/TaskB.md"), frontmatter: { stars: 20 } },
              ],
            },
          },
        },
        { file: new TFile("Test/Tasks.base"), path: "Test/Tasks.base" }
      ),
    ],
  ]);

  let studio;
  try {
    const host = {
      title: "动态测试",
      format: "canvas",
      mountBase(region) {
        const el = doc.createElement("div");
        el.textContent = "Base Table";
        region.append(el);
        return { destroy() {} };
      },
      hasDynamicSyntax: (text) => hasTemplaterSyntax(text),
      sampleDynamicTemplate: (ids) => buildBaseSampleTemplate(baseSnapshots.get(ids[0])),
      renderDynamicCard: (_node, raw, ids) =>
        renderBaseTemplate({}, raw, ids.map((id) => baseSnapshots.get(id)).filter(Boolean)),
      save: async () => ({ title: "动态测试", format: "canvas" }),
    };

    studio = mount(root, host, core);
    const rawTemplate = "总数:<% base.count %> | 当前:<% row.name %>(<% row.stars %>)";
    studio.load(
      {
        nodes: [
          { id: "base-1", type: "file", file: "Test/Tasks.base", x: 0, y: 0, width: 420, height: 260 },
          { id: "card-1", type: "text", text: rawTemplate, x: 500, y: 0, width: 320, height: 180 },
        ],
        edges: [
          { id: "e-1", fromNode: "base-1", fromSide: "right", toNode: "card-1", toSide: "left" },
        ],
      },
      "动态测试",
      "canvas"
    );
    await win.flush();

    const cardEl = root.querySelector('[data-key="card-1"]');
    const noteEl = cardEl.querySelector(".rc-note");
    assert.ok(cardEl.classList.contains("rc-dynamic-card"), "已连接 Base 的模板卡片应标记 rc-dynamic-card");
    assert.equal(visibleNoteText(noteEl), "总数:2 | 当前:TaskA(10)");
    // 序列化底层数据必须保留原始 Templater 模板源码，不被动态渲染结果污染
    assert.equal(studio.serialize().nodes.find((n) => n.id === "card-1").text, rawTemplate);

    // 模拟在 Base 表格中点击切换到第 2 行，卡片应实时联动更新
    const snap1 = baseSnapshots.get("base-1");
    baseSnapshots.set("base-1", { ...snap1, rowIndex: 1, row: snap1.rows[1] });
    studio.notifyBaseData("base-1");
    await win.flush();
    assert.equal(visibleNoteText(noteEl), "总数:2 | 当前:TaskB(20)");

    // 双击/进入编辑态：必须立即还原为原始 <% ... %> 模板源码供用户原地编辑
    const ctx = studio.captureContext();
    ctx.s.selected.clear();
    ctx.s.selected.add("card-1");
    await studio.action("edit");
    await win.flush();
    assert.equal(visibleNoteText(noteEl), rawTemplate);

    // 退出编辑态：恢复动态预览渲染
    studio.flushEdit();
    await win.flush();
    assert.equal(visibleNoteText(noteEl), "总数:2 | 当前:TaskB(20)");

    // 右键菜单验证：包含「动态数据 (Base)」分组与固化/填入示例项
    const menuList = canvasMenuItems(
      {
        target: ctx.s.nodes.find((n) => n.id === "card-1"),
        count: 1,
        selectedNodes: 1,
        canEdit: true,
        vault: true,
        dynamicCard: { connected: true, active: true },
      },
      () => {}
    );
    const dynGroup = menuList.find((item) => item?.title === "动态数据 (Base)");
    assert.ok(dynGroup, "连接 Base 的卡片右键菜单应包含动态数据子菜单");
    assert.ok(dynGroup.submenu.some((item) => item?.title === "固化当前动态结果为静态文本"));
    assert.ok(dynGroup.submenu.some((item) => item?.title === "填入 Base 动态模板示例"));

    // 执行「固化当前动态结果为静态文本」：源文本变为静态结果，退出动态模式，且支持 Ctrl+Z 撤销回动态模板
    ctx.s.selected.clear();
    ctx.s.selected.add("card-1");
    await studio.action("dynamic-freeze");
    await win.flush();
    assert.equal(studio.serialize().nodes.find((n) => n.id === "card-1").text, "总数:2 | 当前:TaskB(20)");
    assert.equal(cardEl.classList.contains("rc-dynamic-card"), false);

    // Ctrl+Z 撤销固化：恢复动态模板源码与动态卡片状态
    await studio.action("undo");
    await win.flush();
    assert.equal(studio.serialize().nodes.find((n) => n.id === "card-1").text, rawTemplate);
    assert.equal(cardEl.classList.contains("rc-dynamic-card"), true);
    assert.equal(visibleNoteText(noteEl), "总数:2 | 当前:TaskB(20)");
  } finally {
    studio?.destroy();
    core.dispose();
  }
});

test("默认用 Rune Canvas 打开 .canvas 文件：自动接管与切回原生白板免死循环豁免", async () => {
  const canvasA = new TFile("Boards/A.canvas");
  const canvasB = new TFile("Boards/B.canvas");
  const files = new Map([
    [canvasA.path, canvasA],
    [canvasB.path, canvasB],
  ]);

  let currentType = "canvas";
  let currentState = { file: canvasA.path };
  const leaf = {
    view: {
      getViewType: () => currentType,
      get file() { return files.get(currentState?.file) ?? null; },
    },
    getViewState: () => ({ type: currentType, state: currentState }),
    async setViewState(next) {
      currentType = next.type;
      currentState = next.state;
    },
  };

  const app = {
    vault: {
      getFileByPath: (p) => files.get(p) ?? null,
    },
    workspace: {
      activeLeaf: leaf,
      getLeavesOfType: (type) => (currentType === type ? [leaf] : []),
    },
  };

  const plugin = new RuneCanvasPlugin(app, { id: "rune-canvas" });
  plugin.savedData = {};
  plugin.saveData = async () => {};
  plugin.preferences = { openCanvasByDefault: false };
  plugin.nativeCanvasBypass = new WeakMap();
  plugin.redirectingLeaves = new WeakSet();
  plugin.openRequests = new WeakMap();

  // 1) 默认关闭时不接管原生 canvas 标签页
  assert.equal(await plugin.maybeInterceptNativeCanvasLeaf(leaf), false);
  assert.equal(currentType, "canvas");

  // 2) 开启开关且打开新 .canvas 标签页时自动切换为 rune-canvas
  plugin.preferences.openCanvasByDefault = true;
  assert.equal(await plugin.maybeInterceptNativeCanvasLeaf(leaf), true);
  assert.equal(currentType, "rune-canvas");
  assert.equal(currentState.path, "Boards/A.canvas");

  // 3) 用户主动选择「用 Obsidian 原生白板打开」时设置 leaf 豁免，不会再次触发拦截死循环
  plugin.nativeCanvasBypass.set(leaf, "Boards/A.canvas");
  currentType = "canvas";
  currentState = { file: "Boards/A.canvas" };
  assert.equal(await plugin.maybeInterceptNativeCanvasLeaf(leaf), false);
  assert.equal(currentType, "canvas");

  // 4) 同一标签页导航到另一张 B.canvas 时，旧豁免自动失效并正常接管为 rune-canvas
  currentState = { file: "Boards/B.canvas" };
  assert.equal(await plugin.maybeInterceptNativeCanvasLeaf(leaf), true);
  assert.equal(currentType, "rune-canvas");
  assert.equal(currentState.path, "Boards/B.canvas");
});
