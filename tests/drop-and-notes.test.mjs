// node --test tests/drop-and-notes.test.mjs
import "./env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createCore } from "../web/core.js";
import { mount } from "../web/studio.js";
import { canvasMenuItems } from "../web/ui/menu-items.js";
import { curve } from "../web/ui/geometry.js";
import { buildEdgeGeometry, edgeStyleOf } from "../web/ui/edge-path.js";
import { HOST_VIEW_SHORTCUTS } from "../web/input/keymap.js";

const core = await createCore();

const obsidianStub = "data:text/javascript," + encodeURIComponent(`
  export class TFile {
    constructor(path) {
      this.path = path;
      this.name = path.split("/").pop() || path;
      const dot = this.name.lastIndexOf(".");
      this.extension = dot >= 0 ? this.name.slice(dot + 1) : "";
      this.stat = { mtime: 1, size: 10 };
    }
  }
  export const normalizePath = (p) => String(p || "").replaceAll("\\\\", "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, "");
  export const arrayBufferToBase64 = () => "";
  export const base64ToArrayBuffer = () => new ArrayBuffer(0);
`);

const { TFile } = await import(obsidianStub);
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "obsidian") return { url: obsidianStub, shortCircuit: true };
    return next(specifier, context);
  },
});
const { VaultDocument } = await import("../obsidian/vault.js");
const {
  buildFolderDropMenu,
  buildMultiFileDropMenu,
  categorizeFiles,
  collectFolderFiles,
} = await import("../obsidian/drop-menu.js");
loader.deregister();

function makeMockVault(initialFiles = [], initialFolders = []) {
  const files = new Map();
  const folders = new Map();
  const createdFolders = [];
  const createdNotes = [];

  for (const fPath of initialFolders) {
    folders.set(fPath, { path: fPath, name: fPath.split("/").pop(), children: [] });
  }
  for (const file of initialFiles) {
    files.set(file.path, file);
  }

  const vault = {
    getFileByPath: (p) => files.get(p) ?? null,
    getFolderByPath: (p) => folders.get(p) ?? null,
    getAbstractFileByPath: (p) => files.get(p) ?? folders.get(p) ?? null,
    async createFolder(p) {
      const folder = { path: p, name: p.split("/").pop(), children: [] };
      folders.set(p, folder);
      createdFolders.push(p);
      return folder;
    },
    async create(p, content) {
      const f = new TFile(p);
      files.set(p, f);
      createdNotes.push({ path: p, content });
      return f;
    },
  };
  return { vault, files, folders, createdFolders, createdNotes };
}

function makeMiniDom() {
  const mkClassList = () => {
    const set = new Set();
    return {
      add(...xs) { for (const x of xs) set.add(x); },
      remove(...xs) { for (const x of xs) set.delete(x); },
      toggle(x, on) { if (on === undefined) set.has(x) ? set.delete(x) : set.add(x); else if (on) set.add(x); else set.delete(x); },
      contains(x) { return set.has(x); },
    };
  };
  const create = (name) => {
    const el = {
      ownerDocument: doc,
      nodeName: name,
      tagName: name.toUpperCase(),
      children: [],
      childNodes: [],
      attrs: {},
      dataset: {},
      style: {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      },
      classList: mkClassList(),
      listeners: new Map(),
      hidden: false,
      value: "",
      textContent: "",
      tabIndex: 0,
      clientWidth: 1200,
      clientHeight: 800,
      offsetWidth: 260,
      offsetHeight: 320,
      get firstElementChild() { return this.children[0] || null; },
      get parentElement() { return this.parentNode || null; },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === "class") this.className = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      hasAttribute(k) { return Object.hasOwn(this.attrs, k); },
      removeAttribute(k) { delete this.attrs[k]; },
      append(...items) {
        for (const item of items) {
          if (typeof item === "string") { this.textContent += item; continue; }
          if (item.nodeName === "fragment") { this.append(...item.children); continue; }
          item.parentNode = this;
          this.children.push(item);
          this.childNodes.push(item);
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, before) {
        item.parentNode = this;
        const idx = before ? this.children.indexOf(before) : -1;
        if (idx >= 0) {
          this.children.splice(idx, 0, item);
          this.childNodes.splice(idx, 0, item);
        } else {
          this.children.push(item);
          this.childNodes.push(item);
        }
        return item;
      },
      replaceChildren(...items) { this.children = []; this.childNodes = []; this.append(...items); },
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
      closest() { return null; },
      contains(other) {
        let cur = other;
        while (cur) { if (cur === this) return true; cur = cur.parentNode; }
        return false;
      },
      getBoundingClientRect() {
        if (this.dataset?.action === "menu") {
          return { left: 24, top: 18, right: 180, bottom: 54, width: 156, height: 36 };
        }
        return { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
      },
      focus() { doc.activeElement = this; },
      blur() { if (doc.activeElement === this) doc.activeElement = doc.body; },
      querySelector() { return null; },
    };
    return el;
  };
  const frames = new Map();
  let nextRaf = 1;
  const win = {
    AbortController,
    performance: { now: () => 100 },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    flush() {
      for (let i = 0; i < 8 && frames.size; i++) {
        const list = [...frames.values()];
        frames.clear();
        for (const fn of list) fn(16);
      }
    },
    setTimeout,
    clearTimeout,
    getSelection: () => ({ rangeCount: 0, setBaseAndExtent() {} }),
    addEventListener() {},
    removeEventListener() {},
  };
  const doc = {
    defaultView: win,
    body: null,
    activeElement: null,
    hidden: false,
    createElement: create,
    createElementNS: (_, name) => create(name),
    createDocumentFragment: () => create("fragment"),
    createTextNode: (text) => ({ nodeType: 3, textContent: text, length: text.length }),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body = create("body");
  doc.activeElement = doc.body;
  return { doc, win };
}

test("VaultDocument 新建笔记支持 4 种目录策略、{canvas} 变量与自动递归建目录", async () => {
  const { vault, createdFolders, createdNotes } = makeMockVault([], ["Inbox", "Projects"]);
  const app = {
    vault,
    fileManager: {
      getNewFileParent: () => ({ path: "Inbox" }),
    },
    metadataCache: { getFileCache: () => null },
  };
  const doc = new VaultDocument(app, core, "canvas");
  doc.source = { path: "Projects/架构规划.canvas", file: new TFile("Projects/架构规划.canvas"), raw: "{}" };

  // 1) 跟随 Obsidian 默认位置
  const f1 = await doc.createVaultNote({ title: "灵感一", text: "# 灵感一", preferences: { newNoteLocation: "obsidian-default" } });
  assert.equal(f1.path, "Inbox/灵感一.md");

  // 2) 当前画布所在文件夹
  const f2 = await doc.createVaultNote({ title: "方案记录", text: "正文", preferences: { newNoteLocation: "canvas-folder" } });
  assert.equal(f2.path, "Projects/方案记录.md");

  // 3) 当前画布下的子文件夹（支持 {canvas} 占位符并自动创建目录）
  const f3 = await doc.createVaultNote({
    title: "节点拆解",
    text: "",
    preferences: { newNoteLocation: "canvas-subfolder", newNoteSubfolder: "{canvas}/cards" },
  });
  assert.equal(f3.path, "Projects/架构规划/cards/节点拆解.md");
  assert.deepEqual(createdFolders.slice(0, 2), ["Projects/架构规划", "Projects/架构规划/cards"]);

  // 4) 指定固定文件夹（不存在时自动创建多级目录，同名自动编号）
  const f4a = await doc.createSharedNote("# 共享想法\n内容", {
    newNoteLocation: "custom-folder",
    newNoteFolder: "Knowledge/CanvasNotes",
  });
  const f4b = await doc.createSharedNote("# 共享想法\n另一条", {
    newNoteLocation: "custom-folder",
    newNoteFolder: "Knowledge/CanvasNotes",
  });
  assert.equal(f4a.path, "Knowledge/CanvasNotes/共享想法.md");
  assert.equal(f4b.path, "Knowledge/CanvasNotes/共享想法 1.md");

  // 5) 弹窗显式指定同名文件时抛出冲突保护错误
  await assert.rejects(
    () => doc.createVaultNote({ requestedPath: "Projects/方案记录.md", preferences: {} }),
    /已存在/,
  );
  assert.equal(createdNotes.length, 5);
});

test("Obsidian 文件夹拖入菜单与多文件过滤菜单：直属/子目录分层 + 同类型免打扰", () => {
  const n1 = new TFile("Research/a.md");
  const n2 = new TFile("Research/b.md");
  const img1 = new TFile("Research/cover.png");
  const pdf1 = new TFile("Research/paper.pdf");
  const subNote = new TFile("Research/Sub/deep.md");
  const subImg = new TFile("Research/Sub/diag.webp");
  const selfCanvas = new TFile("Research/board.canvas");
  const hiddenNote = new TFile("Research/.obsidian/secret.md");

  const subFolder = { path: "Research/Sub", name: "Sub", children: [subNote, subImg] };
  const hiddenFolder = { path: "Research/.obsidian", name: ".obsidian", children: [hiddenNote] };
  const rootFolder = {
    path: "Research",
    name: "Research",
    children: [n1, n2, img1, pdf1, selfCanvas, subFolder, hiddenFolder],
  };

  const allFiles = [n1, n2, img1, pdf1, subNote, subImg, selfCanvas, hiddenNote];
  const { vault } = makeMockVault(allFiles, ["Research", "Research/Sub"]);
  const app = { vault, metadataCache: { getFileCache: () => null } };

  const directFiles = collectFolderFiles([rootFolder], app, { recursive: false, excludeFile: selfCanvas });
  const recursiveFiles = collectFolderFiles([rootFolder], app, { recursive: true, excludeFile: selfCanvas });
  assert.deepEqual(directFiles.map((f) => f.path), ["Research/a.md", "Research/b.md", "Research/cover.png", "Research/paper.pdf"]);
  assert.equal(recursiveFiles.length, 6, "应包含子目录有效文件且过滤 .obsidian 隐藏目录与当前画布自身");

  let picked = null;
  const folderMenu = buildFolderDropMenu(
    {
      folders: [rootFolder],
      direct: categorizeFiles(directFiles, app),
      recursive: categorizeFiles(recursiveFiles, app),
      defaultGroupMode: "folder",
    },
    (files, opts) => { picked = { files: files.map((f) => f.path), opts }; },
  );
  assert.equal(folderMenu.empty, false);
  const titles = folderMenu.items.filter(Boolean).map((i) => i.title);
  assert.deepEqual(titles, [
    "插入所有笔记 (2)",
    "插入所有图片 (1)",
    "插入其他媒体与文档 (1)",
    "插入全部内容 (4)",
    "插入全部但不建分组 (4)",
    "包含子文件夹 (6)",
  ]);
  const subEntry = folderMenu.items.find((i) => i?.title === "包含子文件夹 (6)");
  assert.equal(subEntry.submenu.length, 4);
  subEntry.submenu[0].run();
  assert.deepEqual(picked, {
    files: ["Research/a.md", "Research/b.md", "Research/Sub/deep.md"],
    opts: { groupLabel: "Research" },
  });

  // 多文件：全为同类型（2 篇笔记）→ 免打扰返回 null 直接插入
  assert.equal(buildMultiFileDropMenu(categorizeFiles([n1, n2], app), () => {}), null);
  // 多文件：混合类型（笔记 + 图片）→ 返回过滤菜单
  const mixedMenu = buildMultiFileDropMenu(categorizeFiles([n1, img1], app), (files) => {
    picked = files.map((f) => f.path);
  });
  assert.ok(Array.isArray(mixedMenu));
  assert.deepEqual(mixedMenu.filter(Boolean).map((i) => i.title), [
    "插入所有笔记 (1)",
    "插入所有图片 (1)",
    "插入全部文件 (2)",
  ]);
  mixedMenu[1].run();
  assert.deepEqual(picked, ["Research/cover.png"]);
});

test("左上角文档菜单经 Obsidian host.contextMenu 锚定弹出且具备清晰多级子菜单分层", () => {
  const { doc } = makeMiniDom();
  const root = doc.createElement("div");
  const openedMenus = [];
  const studio = mount(root, {
    title: "架构.canvas",
    format: "canvas",
    pickVaultFile: async () => null,
    createVaultNote: async () => ({ path: "Notes/新笔记.md", text: "" }),
    revealFile: async () => {},
    openSettings: () => {},
    getExternalViews: () => [{ title: "用 Obsidian 原生白板打开", icon: "layout-grid", run: () => {} }],
    contextMenu: (ev, items, onClose) => {
      openedMenus.push({ ev, items, onClose });
      return { hide() { onClose?.(); } };
    },
  }, core);

  // 旧版扁平 .rc-menu DOM 面板应已彻底移除
  const all = (el) => [el, ...(el.children || []).flatMap(all)];
  assert.equal(all(root).some((el) => String(el.className || "").includes("rc-menu")), false);

  const trigger = all(root).find((el) => el.dataset?.action === "menu");
  trigger.onclick();

  assert.equal(openedMenus.length, 1);
  const { ev, items } = openedMenus[0];
  assert.equal(ev.clientX, 24);
  assert.equal(ev.clientY, 58, "菜单应锚定在左上角触发按钮正下方");

  const fileSub = items.find((i) => i?.title === "文件");
  const insertSub = items.find((i) => i?.title === "插入");
  const exportSub = items.find((i) => i?.title === "导出与另存为");
  const viewSub = items.find((i) => i?.title === "视图与面板");
  const toolsSub = items.find((i) => i?.title === "画布工具");
  const externalSub = fileSub?.submenu?.find((i) => i?.title === "使用其他视图打开");
  const embedSub = insertSub?.submenu?.find((i) => i?.title === "嵌入对象");
  const mindmapSub = viewSub?.submenu?.find((i) => i?.title === "脑图模式");
  const batchSub = toolsSub?.submenu?.find((i) => i?.title === "卡片批处理");
  assert.ok(Array.isArray(fileSub?.submenu));
  assert.ok(Array.isArray(insertSub?.submenu));
  assert.ok(insertSub.submenu.some((i) => i?.title === "新建 Markdown 笔记…"));
  assert.ok(Array.isArray(embedSub?.submenu));
  assert.ok(Array.isArray(exportSub?.submenu));
  assert.ok(exportSub.submenu.some((i) => i?.title?.includes("JSON Canvas")));
  assert.ok(exportSub.submenu.some((i) => i?.title?.includes("Excalidraw MD")));
  assert.ok(Array.isArray(viewSub?.submenu));
  assert.ok(Array.isArray(mindmapSub?.submenu));
  assert.ok(Array.isArray(toolsSub?.submenu));
  assert.ok(Array.isArray(batchSub?.submenu));
  assert.ok(Array.isArray(externalSub?.submenu));

  studio.destroy();
});

test("批量拖入含双链笔记自动选中、防穿卡双链连接、自动建组，且支持单次 Ctrl+Z 撤销与新建/转换笔记", async () => {
  const { doc } = makeMiniDom();
  const root = doc.createElement("div");
  const createdNotes = [];
  const studio = mount(root, {
    title: "工作台.canvas",
    format: "canvas",
    preferences: {
      dropArrangeMode: "grid",
      dropGroupMode: "folder",
      dropAutoLink: true,
    },
    getResolvedLinks: () => ({
      "Folder/A.md": ["Folder/B.md", "Folder/C.md"],
      "Folder/B.md": ["Folder/C.md"],
    }),
    readText: async () => "",
    createVaultNote: async () => ({ path: "Folder/新建笔记.md", text: "" }),
    createCardNote: async (text) => {
      createdNotes.push(text);
      return { path: "Folder/转换笔记.md" };
    },
  }, core);

  await studio.insertFiles(
    [{ file: "Folder/A.md" }, { file: "Folder/B.md" }, { file: "Folder/C.md" }],
    300,
    240,
    undefined,
    { sourceKind: "folder", groupLabel: "Folder" },
  );

  const board = studio.serialize();
  assert.equal(board.nodes.length, 4, "应包含 1 个底层自动分组框 + 3 张笔记卡片");
  assert.equal(board.nodes[0].type, "group");
  assert.equal(board.nodes[0].label, "Folder");
  assert.equal(board.edges.length, 3, "A->B, B->C, A->C 应全部自动连线");

  // 单次撤销应一次性撤回全部 3 张卡、3 条双链边与自动分组框
  await studio.action("undo");
  const afterUndo = studio.serialize();
  assert.equal((afterUndo.nodes || []).length, 0);
  assert.equal((afterUndo.edges || []).length, 0);

  // 测试「新建 Markdown 笔记」动作
  await studio.action("markdown-note");
  const withMd = studio.serialize();
  assert.equal(withMd.nodes.length, 1);
  assert.equal(withMd.nodes[0].type, "file");
  assert.equal(withMd.nodes[0].file, "Folder/新建笔记.md");

  // 测试普通文本卡「转为 Markdown 笔记」动作
  await studio.action("note");
  await studio.action("text-to-note");
  const afterConvert = studio.serialize();
  assert.equal(afterConvert.nodes.length, 2);
  assert.equal(afterConvert.nodes[1].type, "file");
  assert.equal(afterConvert.nodes[1].file, "Folder/转换笔记.md");
  assert.equal(createdNotes.length, 1);

  studio.destroy();
});

test("studio.saveAll 与 finishRecording 支持未录音直接保存、无录音直通返回", async () => {
  const { doc } = makeMiniDom();
  const root = doc.createElement("div");
  const savedBoards = [];
  const studio = mount(root, {
    title: "测试.canvas",
    format: "canvas",
    save: async (board, format) => {
      savedBoards.push({ count: (board.nodes || []).length, format });
      return { title: "测试.canvas", format };
    },
  }, core);

  assert.equal(await studio.finishRecording("save"), true);
  assert.equal(await studio.finishRecording("discard"), true);

  await studio.action("note");
  assert.equal(studio.isDirty(), true);
  const ok = await studio.saveAll();
  assert.equal(ok, true);
  assert.equal(studio.isDirty(), false);
  assert.deepEqual(savedBoards, [{ count: 1, format: "canvas" }]);

  studio.destroy();
});

test("选中分组删除默认一并删除嵌套/折叠组内卡片、笔迹与边，并支持设置切换与文案显示", async () => {
  const { doc, win } = makeMiniDom();
  const root = doc.createElement("div");
  const studio = mount(root, { title: "分组删除.canvas", format: "canvas" }, core);
  const all = (el) => [el, ...(el.children || []).flatMap(all)];

  const sampleBoard = {
    nodes: [
      { id: "g-outer", type: "group", x: 0, y: 0, width: 600, height: 420, label: "外层组" },
      { id: "g-inner", type: "group", x: 20, y: 40, width: 300, height: 220, label: "内层组" },
      { id: "n-inner", type: "text", x: 40, y: 80, width: 140, height: 80, text: "内层卡片" },
      { id: "n-direct", type: "text", x: 350, y: 80, width: 160, height: 80, text: "直属卡片" },
      { id: "n-outside", type: "text", x: 760, y: 80, width: 160, height: 80, text: "外部卡片" },
    ],
    edges: [
      { id: "e-in", fromNode: "n-inner", toNode: "n-direct" },
      { id: "e-out", fromNode: "n-direct", toNode: "n-outside" },
    ],
    runeInk: [
      { id: "s-in", brush: "pen", color: "#223432", width: 4, opacity: 1, samples: [[60, 300, 0.5], [160, 340, 0.5]] },
      { id: "s-out", brush: "pen", color: "#223432", width: 4, opacity: 1, samples: [[800, 300, 0.5], [900, 340, 0.5]] },
    ],
  };

  // 1) 右键菜单与悬浮栏删除按钮清晰显示当前删除模式
  const menuDefault = canvasMenuItems({
    count: 1, groups: 1, target: sampleBoard.nodes[0], deleteGroupContents: true,
  }, () => {});
  assert.equal(menuDefault.at(-1).title, "删除分组及组内内容");

  const menuFrameOnly = canvasMenuItems({
    count: 1, groups: 1, target: sampleBoard.nodes[0], deleteGroupContents: false,
  }, () => {});
  assert.equal(menuFrameOnly.at(-1).title, "仅删除分组框（保留内容）");

  // 2) 默认（deleteGroupContents: true）：删除外层组时连同内层组、全部组内卡片、组内笔迹与关联边一并删除
  studio.load(sampleBoard, "分组删除.canvas", "canvas");
  win.flush();
  const ctx = studio.captureContext();
  ctx.s.selected.add("g-outer");
  studio.updatePreferences({ deleteGroupContents: true });
  win.flush();
  const delBtn = all(root).find((el) => el.dataset?.action === "delete");
  assert.equal(delBtn.title, "删除分组及组内内容 · Delete");

  await studio.action("delete");
  const afterDefault = studio.serialize();
  assert.deepEqual(afterDefault.nodes.map((n) => n.id), ["n-outside"]);
  assert.deepEqual(afterDefault.edges, []);
  assert.deepEqual(afterDefault.runeInk.map((st) => st.id), ["s-out"]);

  // 单次撤销完整恢复分组、内部卡片、笔迹与连线
  await studio.action("undo");
  assert.equal(studio.serialize().nodes.length, 5);
  assert.equal(studio.serialize().edges.length, 2);
  assert.equal(studio.serialize().runeInk.length, 2);

  // 3) 折叠态分组被删除时同样连同折叠隐藏的组内卡片一起删除
  ctx.s.selected.clear();
  ctx.s.selected.add("g-outer");
  await studio.action("fold-group");
  assert.equal(ctx.s.collapsed.has("g-outer"), true);
  ctx.s.selected.clear();
  ctx.s.selected.add("g-outer");
  await studio.action("delete");
  assert.deepEqual(studio.serialize().nodes.map((n) => n.id), ["n-outside"]);

  // 4) 关闭设置（deleteGroupContents: false）：删除分组仅移除分组外框，完整保留组内卡片与笔迹
  await studio.action("undo");
  await studio.action("undo");
  studio.updatePreferences({ deleteGroupContents: false });
  ctx.s.selected.clear();
  ctx.s.selected.add("g-outer");
  studio.updatePreferences({ deleteGroupContents: false });
  win.flush();
  assert.equal(delBtn.title, "仅删除分组框（保留内容） · Delete");

  await studio.action("delete");
  const afterFrameOnly = studio.serialize();
  assert.deepEqual(afterFrameOnly.nodes.map((n) => n.id), ["g-inner", "n-inner", "n-direct", "n-outside"]);
  assert.equal(afterFrameOnly.edges.length, 2);
  assert.equal(afterFrameOnly.runeInk.length, 2);

  studio.destroy();
});

test("排列布局新增优化布局：消除跨卡穿线、重排端口并支持单步撤销", async () => {
  const { doc, win } = makeMiniDom();
  const root = doc.createElement("div");
  const studio = mount(root, { title: "优化布局.canvas", format: "canvas" }, core);

  const segmentHitsRect = (a, b, r) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let t0 = 0;
    let t1 = 1;
    for (const [p, q] of [
      [-dx, a.x - r.x],
      [dx, r.x + r.width - a.x],
      [-dy, a.y - r.y],
      [dy, r.y + r.height - a.y],
    ]) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) return false;
      } else {
        const t = q / p;
        if (p < 0) {
          if (t > t1) return false;
          if (t > t0) t0 = t;
        } else {
          if (t < t0) return false;
          if (t < t1) t1 = t;
        }
      }
    }
    return t0 <= t1;
  };

  const sampleFrontEdge = (board, edge) => {
    const from = board.nodes.find((n) => n.id === edge.fromNode);
    const to = board.nodes.find((n) => n.id === edge.toNode);
    const c = curve(from, to, edge.fromSide, edge.toSide);
    if (edgeStyleOf(edge).shape === "elbow") {
      const d = buildEdgeGeometry(c, edge).d;
      const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push({ x: nums[i], y: nums[i + 1] });
      }
      return pts;
    }
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const u = 1 - t;
      pts.push({
        x: u * u * u * c.p.x + 3 * u * u * t * c.c.x + 3 * u * t * t * c.d.x + t * t * t * c.q.x,
        y: u * u * u * c.p.y + 3 * u * u * t * c.c.y + 3 * u * t * t * c.d.y + t * t * t * c.q.y,
      });
    }
    return pts;
  };

  const edgeHitsNode = (board, edge, node) => {
    const pts = sampleFrontEdge(board, edge);
    const rect = { x: node.x - 4, y: node.y - 4, width: node.width + 8, height: node.height + 8 };
    for (let i = 0; i < pts.length - 1; i++) {
      if (segmentHitsRect(pts[i], pts[i + 1], rect)) return true;
    }
    return false;
  };

  // 右键菜单编组与排列中包含优化布局入口
  const multiMenu = canvasMenuItems({ count: 3, groups: 0 }, () => {});
  const arrangeSub = multiMenu.find((m) => m?.title === "编组与排列")?.submenu || [];
  assert.ok(arrangeSub.some((m) => m?.title === "优化布局（避障与重排连线）"));

  // 复现用户截图同款横向 3 卡 + 跨中卡连线场景
  const initialBoard = {
    nodes: [
      { id: "n3", type: "text", x: 0, y: 0, width: 300, height: 90, text: "3" },
      { id: "n2", type: "text", x: 330, y: 0, width: 300, height: 90, text: "2" },
      { id: "ntask", type: "text", x: 660, y: 0, width: 360, height: 280, text: "Task In Canvas" },
    ],
    edges: [
      { id: "e1", fromNode: "n3", fromSide: "bottom", toNode: "n2", toSide: "bottom" },
      { id: "e2", fromNode: "n2", fromSide: "right", toNode: "ntask", toSide: "left" },
      { id: "e3", fromNode: "n3", fromSide: "right", toNode: "ntask", toSide: "left" },
    ],
  };

  assert.equal(edgeHitsNode(initialBoard, initialBoard.edges[2], initialBoard.nodes[1]), true);

  studio.load(initialBoard, "优化布局.canvas", "canvas");
  win.flush();
  const ctx = studio.captureContext();
  ctx.s.selected.add("n3");
  ctx.s.selected.add("n2");
  ctx.s.selected.add("ntask");

  await studio.action("arrange", {
    mode: "optimize",
    gap: 24,
    padding: 24,
    columns: 0,
    fit: true,
    order: "visual",
  });

  const after = studio.serialize();
  const midNode = after.nodes.find((n) => n.id === "n2");
  const crossEdge = after.edges.find((e) => e.id === "e3");
  assert.equal(
    edgeHitsNode(after, crossEdge, midNode),
    false,
    "优化布局后跨节点连线 e3 不应再穿过中间卡片 n2",
  );
  // 全部三条边对非端点卡片零碰撞
  for (const edge of after.edges) {
    for (const node of after.nodes) {
      if (node.id === edge.fromNode || node.id === edge.toNode) continue;
      assert.equal(edgeHitsNode(after, edge, node), false, `连线 ${edge.id} 不应穿过 ${node.id}`);
    }
  }

  // 单次撤销完整还原所有节点坐标与原连线端口
  await studio.action("undo");
  const restored = studio.serialize();
  assert.deepEqual(
    restored.nodes.map((n) => [n.id, n.x, n.y]),
    initialBoard.nodes.map((n) => [n.id, n.x, n.y]),
  );
  assert.deepEqual(
    restored.edges.map((e) => [e.id, e.fromSide, e.toSide]),
    initialBoard.edges.map((e) => [e.id, e.fromSide, e.toSide]),
  );

  studio.destroy();
});

test("选中卡片单击正文直接进入编辑、拖动不误入；悬浮栏分组分隔、操作指南 6 分组与 Scope 防抢占", async () => {
  // 1) HOST_VIEW_SHORTCUTS 包含 Ctrl+G（group-selection）等非单字母核心组合键
  assert.ok(HOST_VIEW_SHORTCUTS.some((e) => e.action === "group-selection" && e.key === "g" && e.modifiers.includes("Mod")));
  assert.ok(HOST_VIEW_SHORTCUTS.some((e) => e.action === "duplicate" && e.key === "d" && e.modifiers.includes("Mod")));
  assert.ok(HOST_VIEW_SHORTCUTS.some((e) => e.action === "select-all" && e.key === "a" && e.modifiers.includes("Mod")));
  assert.ok(HOST_VIEW_SHORTCUTS.some((e) => e.action === "undo" && e.key === "z" && e.modifiers.includes("Mod")));

  const { doc, win } = makeMiniDom();
  const root = doc.createElement("div");
  const studio = mount(root, { title: "交互与分组.canvas", format: "canvas" }, core);
  const all = (el) => [el, ...(el.children || []).flatMap(all)];

  studio.load({
    nodes: [
      { id: "c1", type: "text", x: 100, y: 100, width: 280, height: 140, text: "第一行\n第二行" },
      { id: "c2", type: "text", x: 460, y: 100, width: 280, height: 140, text: "另一张卡片" },
    ],
    edges: [],
  }, "交互与分组.canvas", "canvas");
  win.flush();

  const ctx = studio.captureContext();
  const stage = ctx.view.stage;
  const fireStage = (type, worldX, worldY, extra = {}) => {
    const pt = ctx.s.camera.screen({ x: worldX, y: worldY });
    const ev = {
      type,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      clientX: pt.x,
      clientY: pt.y,
      timeStamp: extra.timeStamp ?? 100,
      target: extra.target || stage,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    };
    for (const fn of stage.listeners?.get(type) || []) fn(ev);
  };

  // 2) 首次单击未选中卡片仅选中，不进入编辑
  fireStage("pointerdown", 200, 160, { timeStamp: 100 });
  fireStage("pointerup", 200, 160, { timeStamp: 120 });
  win.flush();
  assert.deepEqual([...ctx.s.selected], ["c1"]);
  assert.equal(ctx.s.active, null);

  // 3) 已唯一选中卡片上按住拖动 -> 正常平移，不进入编辑态
  fireStage("pointerdown", 200, 160, { timeStamp: 200 });
  fireStage("pointermove", 240, 180, { timeStamp: 220 });
  fireStage("pointerup", 240, 180, { timeStamp: 240 });
  win.flush();
  assert.equal(ctx.s.active, null);
  assert.ok(ctx.s.nodes.find((n) => n.id === "c1").x > 100);

  // 4) 已唯一选中卡片上再次单击正文（不拖动，且无需双击）-> 直接进入编辑态
  const c1After = ctx.s.nodes.find((n) => n.id === "c1");
  fireStage("pointerdown", c1After.x + 80, c1After.y + 60, { timeStamp: 1200 });
  fireStage("pointerup", c1After.x + 80, c1After.y + 60, { timeStamp: 1230 });
  win.flush();
  assert.equal(ctx.s.active, "c1", "已唯一选中卡片单击正文应直接进入编辑态");

  // 5) 选中悬浮栏包含分组上方小横条与功能区竖线，操作指南包含 6 大分组
  const hasCls = (el, name) => String(el.className || "").split(/\s+/).includes(name);
  const choice = all(root).find((el) => hasCls(el, "rc-choice"));
  assert.ok(choice);
  const groups = all(choice).filter((el) => hasCls(el, "rc-choice-group"));
  assert.equal(groups.length, 3, "悬浮栏应包含卡片尺寸、复制流转、层级显示 3 个分组");
  const subs = all(choice).filter((el) => hasCls(el, "rc-choice-sub"));
  assert.equal(subs.length, 3);
  const helpGroups = all(root).filter((el) => hasCls(el, "rc-help-group"));
  assert.equal(helpGroups.length, 6, "画布操作与快捷键指南应分为 6 个清晰分组");

  studio.destroy();
});
