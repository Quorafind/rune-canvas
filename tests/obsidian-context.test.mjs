import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// 只替换宿主模块，文件类型识别和路径校验走真实的 vault.js。
class Row {
  setTitle(value) { this.title = value; return this; }
  setIcon(value) { this.icon = value; return this; }
  setSection(value) { this.section = value; return this; }
  setWarning(value) { this.warning = value; return this; }
  setDisabled(value) { this.disabled = value; return this; }
  setIsLabel(value) { this.isLabel = value; return this; }
  setSubmenu() { this.submenu = new Menu(); return this.submenu; }
  onClick(callback) { this.click = callback; return this; }
}
class Menu {
  rows = [];
  addItem(fn) { const row = new Row(); fn(row); this.rows.push(row); return this; }
  addSeparator() { this.rows.push(null); return this; }
  showAtMouseEvent(event) { this.event = event; return this; }
}
class TFile {
  constructor(path) {
    this.path = path;
    this.extension = path.split(".").at(-1);
  }
}
const stub = "data:text/javascript," + encodeURIComponent(`
  ${Row}
  export ${Menu}
  export ${TFile}
  export class ItemView {}
  export const notices = [];
  export class Notice { constructor(message) { notices.push(message); } }
  export const normalizePath = (name) => name;
  export const arrayBufferToBase64 = () => null, base64ToArrayBuffer = () => null;
`);
const obsidian = await import(stub);
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "obsidian") return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});
const { showCanvasMenu, populateMenu, revealFileInExplorer, installCanvasMenus } = await import("../obsidian/context-menu.js")
  .finally(() => loader.deregister());

function setup() {
  const handlers = new Map(), events = [], opens = [], inserts = [], files = new Map();
  const workspace = {
    on(name, callback) { handlers.set(name, callback); return name; },
    getActiveViewOfType(type) { return this.active instanceof type ? this.active : null; },
  };
  const app = {
    workspace, vault: { getFileByPath: (name) => files.get(name) },
    metadataCache: { getFileCache: (file) => file.cache },
  };
  const plugin = {
    app, registerEvent: (event) => events.push(event),
    async openTab(file) { opens.push(file.path); },
  };
  const create = (path) => {
    const file = new obsidian.TFile(path);
    files.set(path, file);
    return file;
  };
  const board = create("资料/关系.canvas");
  const canvas = { view: { file: board, getViewType: () => "canvas" } };
  const rune = Object.assign(new obsidian.ItemView(), {
    document: {}, getViewType: () => "rune-canvas", isReady: () => true,
    studio: { insertFiles: (data) => inserts.push(data) },
  });
  installCanvasMenus(plugin);
  const emit = (name, ...args) => handlers.get(name)?.(...args);
  return { app, plugin, workspace, events, emit, board, canvas, rune, create, files, opens, inserts };
}

test("右键事件原位显示原生菜单，仅保留项之间的分隔线", async () => {
  const calls = [];
  const event = { clientX: 85, clientY: 170, preventDefault() { this.prevented = true; } };
  const menu = showCanvasMenu({}, event, [
    null,
    { title: "编辑", icon: "pencil", run: () => calls.push("edit") },
    null, null,
    { title: "不可用", icon: "circle", disabled: true, run: () => assert.fail() },
    { title: "删除", icon: "trash-2", danger: true, run: async () => calls.push("delete") },
    null,
  ]);
  assert(menu instanceof obsidian.Menu);
  assert.equal(menu.event, event);
  assert(event.prevented);
  assert.deepEqual(menu.rows.map((item) => item?.title ?? null), ["编辑", null, "不可用", "删除"]);
  assert.equal(menu.rows[0].icon, "pencil");
  assert.equal(menu.rows[2].disabled, true);
  assert.equal(menu.rows[2].click, undefined);
  assert.equal(menu.rows[3].warning, true);
  assert.deepEqual(calls, []);
  await menu.rows[0].click();
  await menu.rows[3].click();
  assert.deepEqual(calls, ["edit", "delete"]);
  assert(!showCanvasMenu({}, {}, [null, null]).event);
});

test("原生菜单动作失败时提示错误，不产生未处理的异步拒绝", async () => {
  const menu = showCanvasMenu({}, { preventDefault() {} }, [
    { title: "同步", icon: "info", run() { throw new Error("同步错误"); } },
    { title: "异步", icon: "save", async run() { throw new Error("异步错误"); } },
  ]);
  await menu.rows[0].click();
  await menu.rows[1].click();
  assert.deepEqual(obsidian.notices.slice(-2), ["同步错误", "异步错误"]);
});

test("内置白板节点、选区和连线菜单作用于所属分栏，不覆盖原有操作", async () => {
  const { canvas, board, workspace, create, events, emit, opens } = setup();
  assert.deepEqual(events.sort(), [
    "canvas:edge-menu", "canvas:node-menu", "canvas:selection-menu", "file-menu", "leaf-menu",
  ]);
  const linked = create("另一张.canvas");
  workspace.active = { file: linked };
  for (const name of ["canvas:node-menu", "canvas:edge-menu", "canvas:selection-menu"]) {
    const menu = new obsidian.Menu();
    menu.addItem((row) => row.setTitle("内置操作"));
    emit(name, menu, name === "canvas:selection-menu" ? canvas : { canvas, file: linked });
    emit("file-menu", menu, linked, "canvas");
    assert.deepEqual(menu.rows.map((row) => row.title), ["内置操作", "用 Rune Canvas 打开"]);
    assert.equal(menu.event, undefined);
    await menu.rows[1].click();
    assert.equal(opens.at(-1), board.path);
  }
  const pending = new obsidian.Menu();
  emit("canvas:node-connection-drop-menu", pending, { canvas }, {});
  emit("canvas:node-menu", pending, {});
  emit("canvas:edge-menu", pending, null);
  assert.equal(pending.rows.length, 0);
});

test("文件、标签头和更多选项只出现一次入口，忽略非画布标签与文件夹", async () => {
  const { emit, canvas, board, create, rune, opens } = setup();
  for (const source of ["tab-header", "more-options"]) {
    const menu = new obsidian.Menu();
    emit("file-menu", menu, board, source, { view: canvas.view });
    emit("leaf-menu", menu, { view: canvas.view });
    assert.equal(menu.rows.length, 1);
  }
  const leafOnly = new obsidian.Menu();
  emit("leaf-menu", leafOnly, { view: canvas.view });
  assert.equal(leafOnly.rows.length, 1);
  const unrelated = new obsidian.Menu();
  emit("leaf-menu", unrelated, { view: rune });
  emit("file-menu", unrelated, board, "tab-header", { view: rune });
  emit("file-menu", unrelated, { path: "目录" }, "file-explorer-context-menu");
  emit("file-menu", unrelated, create("普通.md"), "file-explorer-context-menu");
  assert.equal(unrelated.rows.length, 0);
  const old = create("旧命名.md");
  old.cache = { frontmatter: { "excalidraw-plugin": "parsed" } };
  for (const file of [board, old, create("草图.excalidraw"), create("草图.excalidraw.md")]) {
    const menu = new obsidian.Menu();
    emit("file-menu", menu, file, "file-explorer-context-menu");
    await menu.rows[0].click();
    assert.equal(opens.at(-1), file.path);
  }
});

test("保留插入当前画布，切换文档或同名文件被替换时拒绝误操作", async () => {
  const { workspace, emit, create, rune, board, opens, inserts } = setup();
  workspace.active = rune;
  const note = create("附件/示例.pdf");
  const menu = new obsidian.Menu();
  emit("file-menu", menu, note, "file-explorer-context-menu");
  assert.equal(menu.rows[0].title, "插入当前画布");
  await menu.rows[0].click();
  assert.deepEqual(inserts, [[{ file: note.path }]]);
  rune.document = {};
  await menu.rows[0].click();
  assert.equal(inserts.length, 1);
  const stale = new obsidian.Menu();
  emit("file-menu", stale, board, "file-explorer-context-menu");
  assert.equal(stale.rows[0].title, "Rune Canvas");
  assert.deepEqual(stale.rows[0].submenu.rows.map((r) => r.title), ["用 Rune Canvas 打开", "作为子画布插入当前画布"]);
  create(board.path);
  await stale.rows[0].submenu.rows[0].click();
  assert.equal(opens.length, 0);
  assert.match(obsidian.notices.at(-1), /重新选择/);
});

test("原生菜单递归支持 setSubmenu，并在不支持 setSubmenu 的宿主上降级为分组标题加平铺项", async () => {
  const calls = [];
  const items = [
    {
      title: "插入",
      icon: "plus",
      submenu: [
        { title: "公式", icon: "sigma", run: () => calls.push("formula") },
        null,
        { title: "图表", icon: "workflow", run: () => calls.push("mermaid") },
      ],
    },
  ];
  const modern = showCanvasMenu({}, { preventDefault() {} }, items);
  assert.equal(modern.rows.length, 1);
  assert.equal(modern.rows[0].title, "插入");
  assert.deepEqual(modern.rows[0].submenu.rows.map((r) => r?.title ?? null), ["公式", null, "图表"]);
  await modern.rows[0].submenu.rows[0].click();
  assert.deepEqual(calls, ["formula"]);

  const legacyRows = [];
  const legacyMenu = {
    addItem(fn) {
      const row = {
        setTitle(v) { this.title = v; return this; },
        setIcon(v) { this.icon = v; return this; },
        setIsLabel(v) { this.isLabel = v; return this; },
        onClick(cb) { this.click = cb; return this; },
      };
      fn(row);
      legacyRows.push(row);
    },
    addSeparator() { legacyRows.push(null); },
  };
  populateMenu(legacyMenu, items);
  assert.equal(legacyRows[0].title, "插入");
  assert.equal(legacyRows[0].isLabel, true);
  assert.deepEqual(legacyRows.slice(1).map((r) => r?.title ?? null), ["公式", null, "图表"]);
  await legacyRows[3].click();
  assert.deepEqual(calls, ["formula", "mermaid"]);
});

test("revealFileInExplorer 优先定位已有文件列表，缺失时在左侧栏自动打开并高亮文件", async () => {
  const revealed = [];
  const target = new obsidian.TFile("文档/架构.canvas");
  const leaf = {
    view: { revealInFolder: (file) => revealed.push(["reveal", file.path]) },
    async setViewState(state) { revealed.push(["state", state.type]); },
  };
  const app = {
    workspace: {
      leaves: [leaf],
      getLeavesOfType: (type) => (type === "file-explorer" ? app.workspace.leaves : []),
      getLeftLeaf: () => leaf,
      async revealLeaf(l) { revealed.push(["leaf", l === leaf]); },
    },
  };
  await revealFileInExplorer(app, target);
  assert.deepEqual(revealed, [["leaf", true], ["reveal", target.path]]);

  revealed.length = 0;
  app.workspace.leaves = [];
  await revealFileInExplorer(app, target);
  assert.deepEqual(revealed, [["state", "file-explorer"], ["leaf", true], ["reveal", target.path]]);

  await assert.rejects(revealFileInExplorer(app, null), /尚未保存/);
});
