// bun obsidian/smoke.mjs。仅模拟 Obsidian 和界面，不模拟 Rust / WASM 格式转换。
import assert from "node:assert/strict";
import { mock } from "bun:test";
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;

class TFile {
  constructor(path, data) {
    this.path = path;
    this.data = data;
    this.name = path.split("/").pop();
    this.extension = this.name.split(".").pop();
    this.stat = { size: data.byteLength ?? data.length };
  }
}

class MemoryVault {
  files = new Map();
  writes = 0;
  on(name, callback) { this[name] = callback; }
  getName() { return "Test"; }
  add(path, data) {
    assert(!this.files.has(path), "不允许覆盖 " + path);
    const file = new TFile(path, data);
    this.files.set(path, file);
    return file;
  }
  getFiles() { return [...this.files.values()]; }
  getFileByPath(path) { return this.files.get(path) ?? null; }
  getFolderByPath(path) { return ["docs", "assets"].includes(path) ? { path } : null; }
  getAbstractFileByPath(path) { return this.getFileByPath(path) ?? this.getFolderByPath(path); }
  getResourcePath(file) { return "app://local/" + file.path; }
  async read(file) {
    return typeof file.data === "string" ? file.data : new TextDecoder().decode(file.data);
  }
  async readBinary(file) { return file.data; }
  async process(file, update) {
    this.beforeCommit?.(file);
    file.data = update(file.data);
    this.writes++;
    return file.data;
  }
  async create(path, data) { this.writes++; return this.add(path, data); }
  async createBinary(path, data) { return this.create(path, data); }
}

class Element {
  children = [];
  listeners = {};
  empty() { this.children = []; }
  createEl(tag, options = {}) {
    const el = new Element();
    el.tag = tag;
    el.text = options.text;
    el.parent = this;
    el.offsetWidth = 140;
    el.offsetHeight = 35;
    this.children.push(el);
    return el;
  }
  createDiv() { return this.createEl("div"); }
  remove() { this.parent.children = this.parent.children.filter((el) => el !== this); }
  contains(target) { return this === target || this.children.some((el) => el.contains(target)); }
  find(tag) {
    for (const c of this.children) {
      if (c.tag === tag) return c;
      const found = c.find(tag);
      if (found) return found;
    }
    return null;
  }
  getBoundingClientRect() { return { left: 20, top: 50, width: 650, height: 740 }; }
  setAttribute() {}
  addClass() {}
  setCssStyles(styles) { this.style = { ...this.style, ...styles }; }
  setText() {}
  setSelectionRange() {}
  focus() {}
}

let modal;
class Modal {
  titleEl = new Element();
  contentEl = new Element();
  open() { modal = this; }
  close() { this.onClose(); }
  onClose() {}
}
class Picker extends Modal {
  setPlaceholder() {}
  open() {
    this.close();
    this.onChooseItem(this.getItems()[0]);
  }
}
class Plugin {
  commands = new Map();
  async loadData() { return this.data ?? { otherKey: 12 }; }
  async saveData(data) { this.data=structuredClone(data); }
  addSettingTab(tab) { this.tab=tab; }
  constructor(app) { this.app = app; }
  registerView(type, factory) { this.app.workspace.factory = factory; }
  registerExtensions() { assert.fail("不能接管内置 Canvas"); }
  registerEvent() {}
  addRibbonIcon(icon, text, callback) { this.ribbon = callback; }
  addCommand(command) { this.commands.set(command.id, command); }
}
class ItemView {
  constructor(leaf) {
    this.app = leaf.app;
    this.leaf = leaf;
    this.contentEl = new Element();
  }
  addAction() {}
  registerEvent() {}
  registerDomEvent(root, event, callback) { root.listeners[event] = callback; }
  async setState() {}
}
const messages = [];
const addedIcons = new Map();
async function until(predicate) {
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    if (performance.now() > deadline) assert.fail("等待宿主事件超时");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

mock.module("obsidian", () => ({
  addIcon: (id, svg) => { addedIcons.set(id, svg); },
  PluginSettingTab:class { constructor(app, plugin){this.app=app;this.plugin=plugin;} },
  Setting:class {},
  Plugin, TFile, ItemView, FileView: ItemView, FuzzySuggestModal: Picker, Modal,
  Menu:class {}, Component:class {},MarkdownRenderer:{},
  Notice: class { constructor(text) { messages.push(text); } },
  Scope: class {
    bindings = new Map();
    register(modifiers, key, callback) { this.bindings.set([...modifiers, key].join("+"), callback); }
  },
  normalizePath: (path) => path.replaceAll("\\", "/"),
  arrayBufferToBase64: (bytes) => Buffer.from(bytes).toString("base64"),
  base64ToArrayBuffer: (data) => Uint8Array.from(Buffer.from(data, "base64")).buffer,
  loadMermaid: async () => (await import("mermaid")).default,
  loadMathJax: async () => {},
  renderMath: (source) => {
    const el = new Element();
    el.tag = "mjx-container";
    el.text = source;
    return el;
  },
  finishRenderMath: async () => {},
  loadPdfJs: async () => import("pdfjs-dist/legacy/build/pdf.mjs"),
}));
mock.module("../web/studio.js", () => ({
  mount: (root, host) => ({
    host, root,
    load(board, title, format, notes = {}, dirty = false) {
      Object.assign(this, { board, title, format, notes, dirty });
    },
    insertFiles(files, x, y) { this.inserted = files; this.at = [x, y]; },
    serialize() { return this.board; },
    drafts() { return this.notes; },
    isDirty() { return this.dirty; },
    isRecording() { return !!this.recording; },
    destroy() { this.destroyed = true; },
    action(id) { this.lastAction = id; },
  }),
}));
const { default: RuneCanvas } = await import("./main.js");
const { DRAWING_MD, boardFormat, canInsert, safePath, newPath, vaultLink } = await import("./vault.js");
const vault = new MemoryVault();
const workspace = {
  leaves: [],
  on(name, callback) { this[name] = callback; },
  getActiveFile() { return this.file; },
  getActiveViewOfType(type) { return this.active instanceof type ? this.active : null; },
  getLeavesOfType(type) { return this.leaves.filter((leaf) => leaf.view?.getViewType() === type && !leaf.view.closed); },
  getLeaf(mode) {
    assert.equal(mode, "tab");
    const leaf = {
      app,
      setPinned(value) { this.pinned = value; },
      async setViewState({ type, state }) {
        if (type === "excalidraw") {
          this.view = { getViewType: () => type, getState: () => state };
          return;
        }
        this.view = workspace.factory(this);
        await this.view.onOpen();
        await this.view.setState(state, {});
      },
      getViewState() { return { state: this.view.getState() }; },
    };
    this.leaves.push(leaf);
    return leaf;
  },
  async revealLeaf(leaf) { this.active = leaf.view; },
  setActiveLeaf(leaf) { this.active = leaf.view; },
  requestSaveLayout() {},
};
const app = {
  vault, workspace,
  metadataCache: {
    getFileCache(file) {
      return typeof file.data === "string" && file.data.includes("excalidraw-plugin:")
        ? { frontmatter: { "excalidraw-plugin": "parsed" } } : null;
    },
    getFirstLinkpathDest(path) {
      return vault.getFileByPath(path) ?? vault.getFiles().find((file) => file.name === path) ?? null;
    },
  },
  fileManager: {
    getNewFileParent: () => ({ path: "docs" }),
    async getAvailablePathForAttachment(name) {
      let path = "assets/" + name;
      for (let n = 1; vault.getFileByPath(path); n++) path = "assets/" + n + "-" + name;
      return path;
    },
  },
};
const photo = "assets/图.png";
const imageUri = "data:image/png;base64,AAEC";
const source = {
  nodes: [
    { id: "photo", type: "file", x: 0, y: 0, width: 120, height: 80, file: photo },
    { id: "md", type: "file", x: 180, y: 0, width: 250, height: 200, file: "docs/笔记.md" },
  ],
  runeInk: [{
    id: "s", brush: "pen", color: "#22675e", opacity: 1, width: 4,
    samples: [{ x: 1, y: 4, time: 0 }, { x: 45, y: 6, time: 0.2 }],
  }],
};
const active = vault.add("docs/灵感.canvas", "\uFEFF" + JSON.stringify(source));
const note = vault.add("docs/笔记.md", "\uFEFF原文");
vault.add(photo, new Uint8Array([0, 1, 2]).buffer);
workspace.file = active;
const plugin = new RuneCanvas(app);
await plugin.onload();
assert(addedIcons.has("rune-canvas"), "应向 Obsidian 注册专属 rune-canvas 图标");
assert(plugin.tab);
assert.equal(plugin.preferences.saveMode,"idle");
assert.equal(plugin.preferences.saveDelay,2);
await plugin.updatePreferences({gridSize:31,smartGuides:false,saveMode:"idle",saveDelay:4});
assert.equal(plugin.data.otherKey,12);
assert.equal(plugin.data.preferences.gridSize,31);
await plugin.updatePreferences({gridSize:20,smartGuides:true,saveMode:"manual",saveDelay:5});
assert(plugin.commands.get("open-active").checkCallback(true));
assert(!plugin.commands.get("save").checkCallback(true));
assert.equal(typeof workspace["file-menu"], "function");
await plugin.ribbon();
const view = workspace.active;
const { studio } = view;
const { host, board } = studio;
assert.equal(studio.title, "灵感.canvas");
assert.deepEqual(plugin.getActivity(), {
  path: active.path, format: "canvas", dirty: false, recording: false, busy: false, nodes: 2, edges: 0, strokes: 1,
});
assert(Object.isFrozen(view.getActivity()));
assert.equal(view.scope.bindings.get("Mod+s")({ stopPropagation() {} }), false);
await Promise.resolve();
assert.equal(studio.lastAction, "save");
assert.equal(view.scope.bindings.get("Mod+Shift+s")({ stopPropagation() {} }), false);
await Promise.resolve();
assert.equal(studio.lastAction, "save-as");
assert(plugin.commands.get("record").checkCallback(false));
await Promise.resolve();
assert.equal(studio.lastAction, "record");
assert.equal(await plugin.openTab(active), view);
assert.equal(vault.writes, 0);
assert.equal(await host.resolve(photo), "app://local/" + photo);
assert.equal(await host.readText(note.path), "原文");
assert.equal(await host.pin(true), true);
assert.equal(view.leaf.pinned, true);
assert.deepEqual(messages, []);
assert.equal((await host.open()).title, "灵感.canvas");
await host.readText(note.path);

for (const path of ["../secret", "/private", ".obsidian/config", "dir/../secret", "\\\\host\\share", "C:\\note", "data:secret"]) {
  assert.throws(() => safePath(path));
}
assert.equal(vaultLink(app, "../assets/图.png", active.path), vault.getFileByPath(photo));
assert.equal(vaultLink(app, "../../assets/图.png", active.path), null);
assert.equal(vaultLink(app, "https://host/图.png", active.path), null);
assert.equal(vaultLink(app, "file:///图.png", active.path), null);
assert.equal(newPath(vault, "docs/Test.excalidraw.md", DRAWING_MD), "docs/Test.excalidraw.md");
assert.equal(newPath(vault, "docs/Test.excalidraw.md", "canvas"), "docs/Test.canvas");
assert.throws(() => newPath(vault, "docs/灵感.canvas", "canvas"), /已存在/);
assert.throws(() => newPath(vault, "missing/未命名", "canvas"), /已有的文件夹/);
await assert.rejects(host.readText(photo), /Markdown/);
await assert.rejects(host.writeText(photo, "不允许修改图片"));
await assert.rejects(host.resolve("../private.png"));
assert.equal(vault.writes, 0);

studio.root.listeners.drop({
  dataTransfer: { files: [], getData: () => "![[assets/图.png]]" },
  preventDefault() {}, stopImmediatePropagation() {},
});
assert.deepEqual(studio.inserted, [{ file: photo }]);
async function verifySplitPaneDrop() {
  const surface = { listeners: {} };
  const root = new Element();
  let underPointer = root;
  root.ownerDocument = { defaultView: surface, elementFromPoint: () => underPointer };
  const leaf = { app };
  const target = leaf.view = workspace.factory(leaf);
  target.contentEl.createDiv = () => root;
  await target.onOpen();
  await target.setState({}, {});
  const image = vault.getFileByPath(photo);
  const originalResource = vault.getResourcePath;
  vault.getResourcePath = (file) => "app://dynamic/D:/Notes/Test/" + file.path + "?345";
  app.dragManager = { draggable: { type: "link", file: image } };
  let address = "app://obsidian.md/" + encodeURI(photo);
  function dispatch(name, inside = true, trusted = true) {
    const transfer = {
      files: [], types: ["text/plain", "text/uri-list", "text/html", "obsidian/drag-id"],
      getData: (type) => type === "text/html" ? '<img alt="docs/笔记.md">' : address,
      dropEffect: "none",
    };
    const event = {
      type: name, isTrusted: trusted, clientX: 292, clientY: 705,
      dataTransfer: transfer, defaultPrevented: false, stopped: false,
      composedPath: () => inside ? [root, surface] : [surface],
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.stopped = true; },
    };
    surface.listeners[name](event);
    return event;
  }
  try {
    for (const key of ["dragenter", "dragover"]) {
      const handled = dispatch(key);
      assert(handled.defaultPrevented && handled.stopped);
      assert.equal(handled.dataTransfer.dropEffect, "copy");
      assert(!dispatch(key, false).defaultPrevented);
      assert.equal(target.studio.inserted, undefined);
    }
    assert(!dispatch("drop", false).defaultPrevented);
    assert.equal(target.studio.inserted, undefined);
    dispatch("drop");
    assert.deepEqual(target.studio.inserted, [{ file: photo }]);
    target.studio.inserted = undefined;
    const clip = vault.add("assets/lake.mp4", new Uint8Array([0, 1]).buffer);
    app.dragManager.draggable = { type: "link", file: clip };
    function fastRelease({ paused, escaped, dropped, trusted = true } = {}) {
      dispatch("dragstart");
      dispatch("dragenter", true, trusted);
      if (paused) dispatch("dragover");
      if (escaped) surface.listeners.keydown({ key: "Escape" });
      if (dropped) dispatch("drop");
      dispatch("dragend");
      return root.children[0];
    }
    assert(!fastRelease({ paused: true }));
    assert(!fastRelease({ escaped: true }));
    assert(!fastRelease({ trusted: false }));
    underPointer = null;
    assert(!fastRelease());
    underPointer = root;
    assert.equal(target.studio.inserted, undefined);
    const rejected = fastRelease();
    assert.equal(rejected.children[0].text, "插入 lake.mp4");
    assert.equal(rejected.style.left, "284px");
    assert.equal(rejected.style.top, "667px");
    assert.equal(target.studio.inserted, undefined);
    rejected.children[1].onclick();
    assert.equal(root.children.length, 0);
    rejected.children[0].onclick();
    assert.equal(target.studio.inserted, undefined);
    const stale = fastRelease();
    workspace["active-leaf-change"]({ app });
    stale.children[0].onclick();
    assert.equal(target.studio.inserted, undefined);
    const switched = fastRelease();
    await target.switchDocument();
    switched.children[0].onclick();
    assert.equal(target.studio.inserted, undefined);
    const confirmed = fastRelease();
    confirmed.children[0].onclick();
    assert.deepEqual(target.studio.inserted, [{ file: clip.path }]);
    assert.deepEqual(target.studio.at, [292, 705]);
    assert.equal(root.children.length, 0);
    target.studio.inserted = undefined;
    address = "app://obsidian.md/" + clip.path;
    assert(!fastRelease({ dropped: true }));
    assert.deepEqual(target.studio.inserted, [{ file: clip.path }]);
    address = "app://obsidian.md/" + encodeURI(photo);
    app.dragManager.draggable = { type: "link", file: image };
    target.studio.inserted = undefined;
    address = "app://dynamic/D:/Notes/Other/" + encodeURI(photo);
    dispatch("drop");
    assert.equal(target.studio.inserted, undefined);
    address = "https://example.invalid/" + encodeURI(photo);
    dispatch("drop");
    assert.equal(target.studio.inserted, undefined);
    address = "";
    app.dragManager.draggable = { type: "files", files: [image, note] };
    dispatch("drop");
    assert.deepEqual(target.studio.inserted, [{ file: photo }, { file: note.path }]);
    app.dragManager.draggable = null;
    address = "app://dynamic/D:/Notes/Test/" + encodeURI(photo) + "?012";
    dispatch("drop");
    assert.deepEqual(target.studio.inserted, [{ file: photo }]);
  } finally {
    await target.onClose();
    vault.getResourcePath = originalResource;
    delete app.dragManager;
    workspace.active = view;
  }
}
await verifySplitPaneDrop();
studio.root.listeners.drop({
  dataTransfer: { files: [], getData: (type) => type === "text/uri-list"
    ? "obsidian://open?vault=Test&file=" + encodeURIComponent(note.path) : "" },
  preventDefault() {}, stopImmediatePropagation() {},
});
assert.deepEqual(studio.inserted, [{ file: note.path }]);
studio.root.listeners.drop({
  dataTransfer: { files: [], getData: () => "obsidian://open?vault=Elsewhere&file=" + encodeURIComponent(photo) },
  preventDefault() { assert.fail("不能读取其他库"); },
});
const recording = new File(["audio"], "录音-20261219-120000-001.webm", { type: "audio/webm" });
const createBinary = vault.createBinary;
vault.createBinary = async () => { throw new Error("模拟磁盘写入失败"); };
await assert.rejects(host.importFiles([recording]), /模拟磁盘写入失败/);
vault.createBinary = createBinary;
const [audio, video] = await host.importFiles([recording, new File(["video"], "片段.mp4")]);
assert.equal(audio.file, "assets/" + recording.name);
assert.equal(await host.resolve(video.file), "app://local/assets/片段.mp4");

// 两个空白页面的最小 PDF，仅用于验证宿主传递的字节、文件身份和页码。
function pdfBytes() {
  const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", page, page];
  let result = "%PDF-1.4\n";
  const offsets = objects.map((item, i) => {
    const start = result.length;
    result += `${i + 1} 0 obj\n${item}\nendobj\n`;
    return String(start).padStart(10, "0") + " 00000 n \n";
  });
  const xref = result.length;
  result += "xref\n0 5\n0000000000 65535 f \n" + offsets.join("");
  result += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(result).buffer;
}
const pdf = vault.add("assets/手册.pdf", pdfBytes());
const pdfLink = "![[手册.pdf#page=2&rect=10,20,340,480|100%]]";
assert.equal(await host.pickPdf(), pdf.path);
assert.equal(host.pdfPath(pdfLink), pdf.path);
assert.equal(host.pdfPath("../assets/手册.pdf"), pdf.path);
assert.deepEqual(await host.readBinary(pdfLink), pdf.data);
assert.deepEqual(await host.readBinary("../assets/手册.pdf"), pdf.data);
for (const ref of [photo, note.path, "https://invalid.example/test.pdf", "file:///D:/test.pdf",
  "D:\\temp\\doc.pdf", "../../assets/手册.pdf", ".obsidian/private.pdf", "[[../.obsidian/private.pdf]]"]) {
  assert.throws(() => host.pdfPath(ref));
  await assert.rejects(host.readBinary(ref));
}
const getTarget = app.metadataCache.getFirstLinkpathDest;
app.metadataCache.getFirstLinkpathDest = () => new TFile(pdf.path, pdfBytes());
await assert.rejects(host.readBinary(pdfLink));
app.metadataCache.getFirstLinkpathDest = getTarget;
await assert.rejects(host.importFiles([new File(["bad"], "错误.pdf")]), /文件头/);
const [pdfCopy] = await host.importFiles([new File([pdf.data], pdf.name, { type: "application/pdf" })]);
assert.notEqual(pdfCopy.file, pdf.path);
assert.deepEqual(await host.readBinary(pdfCopy.file), pdf.data);
studio.root.listeners.drop({
  dataTransfer: { files: [], getData: (type) => type === "text/plain" ? pdfLink + "\n" + pdfLink : "" },
  preventDefault() {}, stopImmediatePropagation() {},
});
assert.deepEqual(studio.inserted, [{ file: pdf.path, page: 2, rect: [10, 20, 340, 480] }]);
for (const command of ["formula", "mermaid", "pdf"]) {
  assert(plugin.commands.get(command).checkCallback(false));
  await Promise.resolve();
  assert.equal(studio.lastAction, command);
}

const cancel = host.save(board, "canvas", true, { [note.path]: "不提交" });
modal.close();
assert.equal(await cancel, false);
assert.equal(note.data, "\uFEFF原文");
const writes = vault.writes;
note.data = "其他编辑器修改";
await assert.rejects(host.save(board, "canvas", false, { [note.path]: "新内容" }), /已被修改/);
assert.equal(vault.writes, writes);
note.data = "\uFEFF原文";
await host.save(board, "canvas", false, { [note.path]: "新内容" });
assert.equal(note.data, "\uFEFF新内容");
assert(active.data.startsWith("\uFEFF"));
const proxy = JSON.parse(active.data.slice(1)).nodes.find((node) => node.runeInkProxy);
assert((await vault.read(vault.getFileByPath(proxy.file))).startsWith("<svg"));
await host.save(board, "canvas", false);
assert.equal(vault.getFiles().filter((file) => file.extension === "svg").length, 1);

const original = active.data;
vault.beforeCommit = (file) => { file.data = "并发写入"; };
await assert.rejects(host.save(board, "canvas", false), /已被修改/);
assert.equal(active.data, "并发写入");
vault.beforeCommit = null;
active.data = original;

async function saveAs(host, board, path, format) {
  const pending = host.save(board, format, true);
  const form = modal.contentEl.children.find((item) => item.tag === "form");
  form.children.find((item) => item.tag === "input").value = path;
  form.onsubmit({ preventDefault() {} });
  assert.equal((await pending).format, format);
  return vault.getFileByPath(path);
}
const scene = await saveAs(host, board, "docs/副本.excalidraw", "excalidraw");
const drawing = JSON.parse(scene.data);
assert.equal(drawing.type, "excalidraw");
assert(Object.values(drawing.files).some((file) => file.dataURL === imageUri));
assert.equal(active.data, original);

const other = await plugin.openTab();
const loaded = await other.switchDocument(scene);
assert.equal(await other.studio.host.resolve(photo), imageUri);
const copy = await saveAs(other.studio.host, loaded.board, "docs/第二份.canvas", "canvas");
const saved = JSON.parse(copy.data);
const extracted = saved.nodes.find((node) => node.id === "photo").file;
assert.notEqual(extracted, photo);
assert.equal(Buffer.from(vault.getFileByPath(extracted).data).toString("base64"), "AAEC");
assert(saved.nodes.some((node) => node.runeInkProxy));
assert.equal(saved.runeInk.length, 1);
assert(!copy.data.includes(imageUri));

// 1) 关闭 saveOnClose 时，关闭未保存画布仍保留恢复草稿且不自动写盘
await plugin.updatePreferences({ saveOnClose: false });
const beforeClose = vault.writes;
studio.dirty = true;
studio.notes = { [note.path]: "未提交的笔记" };
await view.onClose();
assert(studio.destroyed);
assert(plugin.commands.get("recover").checkCallback(true));
await plugin.recover();
assert.deepEqual(workspace.active.studio.notes, studio.notes);
assert(workspace.active.studio.isDirty());
assert.equal(vault.writes, beforeClose);
assert.equal(note.data, "\uFEFF新内容");

// 2) 开启 saveOnClose（默认）时，关闭已修改的已保存画布自动落盘且不推入恢复草稿
await plugin.updatePreferences({ saveOnClose: true });
const autoCloseFile = vault.add("docs/关闭自动保存.canvas", JSON.stringify({ nodes: [], edges: [] }));
const autoCloseView = await plugin.openTab(autoCloseFile);
autoCloseView.studio.board = { nodes: [{ id: "n1", type: "text", x: 0, y: 0, width: 200, height: 120, text: "已保存" }], edges: [] };
autoCloseView.studio.dirty = true;
const draftsBeforeAutoClose = plugin.drafts.length;
const writesBeforeAutoClose = vault.writes;
await autoCloseView.onClose();
assert.equal(vault.writes, writesBeforeAutoClose + 1);
assert.equal(plugin.drafts.length, draftsBeforeAutoClose);
assert.equal(JSON.parse(autoCloseFile.data).nodes[0].text, "已保存");

const local = vault.add("docs/相对引用.canvas", JSON.stringify({
  nodes: [{ ...source.nodes[1], file: "./笔记.md" }],
}));
const localView = await plugin.openTab(local);
const localStudio = localView.studio;
assert.equal(await localStudio.host.readText("./笔记.md"), "新内容");
const moved = await saveAs(localStudio.host, localStudio.board, "assets/移动.canvas", "canvas");
assert.equal(JSON.parse(moved.data).nodes[0].file, note.path);
assert.equal(await localStudio.host.readText("./笔记.md"), "新内容");
await localStudio.host.save(localStudio.board, "canvas", false);
assert.equal(JSON.parse(moved.data).nodes[0].file, note.path);

const pdfNode = {
  id: "Guide002", type: "file", x: 0, y: 0, width: 330, height: 460, file: pdf.path,
  subpath: "#page=2&rect=10,20,340,480",
  runeEmbed: { type: "pdf", page: 2, rect: [10, 20, 340, 480], file: pdf.path },
};
const portablePdf = vault.add("docs/内嵌手册.canvas", JSON.stringify({
  nodes: [pdfNode],
  runeBrowser: { version: 1, files: { [pdf.path]: "data:application/pdf;base64," + Buffer.from(pdf.data).toString("base64") } },
}));
const pdfView = await plugin.openTab(portablePdf);
assert.deepEqual(await pdfView.studio.host.readBinary(pdf.path), pdf.data);
await pdfView.studio.host.save(pdfView.studio.board, "canvas", false);
const extractedPdf = JSON.parse(portablePdf.data).nodes[0];
assert.notEqual(extractedPdf.file, pdf.path);
assert.equal(extractedPdf.runeEmbed.file, extractedPdf.file);
assert.equal(extractedPdf.subpath, pdfNode.subpath);
assert.deepEqual(vault.getFileByPath(extractedPdf.file).data, pdf.data);

// 来自浏览器的画布可携带与本地笔记同名的文件。必须隔离，避免直接覆盖本地笔记。
const virtualNote = "data:text/markdown;base64," + Buffer.from("Web 原文").toString("base64");
const virtualVideo = "data:video/mp4;base64,AAEC";
for (const extension of ["canvas", "excalidraw"]) {
  const content = structuredClone(source);
  content.nodes.push({ id: "movie", type: "file", file: "assets/片段.mp4", x: 0, y: 60, width: 65, height: 55 });
  const files = { [note.path]: virtualNote, "assets/片段.mp4": virtualVideo };
  if (extension === "canvas") files[photo] = imageUri;
  const payload = extension === "canvas" ? content : other.core.toExcalidraw(content, { [photo]: imageUri });
  payload.runeBrowser = { version: 1, files };
  const input = vault.add("docs/Web." + extension, JSON.stringify(payload));
  const start = vault.writes;
  const opened = await plugin.openTab(input);
  const { board, host } = opened.studio;
  assert(!board.runeBrowser);
  assert.equal(await host.readText(note.path), "Web 原文");
  assert.equal(await host.resolve("assets/片段.mp4"), virtualVideo);
  assert.equal(await host.resolve(photo), imageUri);
  await assert.rejects(host.writeText(note.path, "不允许"));
  assert.equal(vault.writes, start);
  await host.save(board, extension, false, { [note.path]: "Web 修改" });
  assert.equal(note.data, "\uFEFF新内容");
  assert.equal(await host.readText(note.path), "Web 修改");
  assert(!JSON.parse(input.data).runeBrowser);
  const reopened = await opened.switchDocument(input);
  const md = reopened.board.nodes.find((node) => node.id === "md");
  const video = reopened.board.nodes.find((node) => node.id === "movie");
  assert.notEqual(md.file, note.path);
  assert.equal(await host.readText(md.file), "Web 修改");
  assert.notEqual(video.file, "assets/片段.mp4");
  assert.equal(Buffer.from(vault.getFileByPath(video.file).data).toString("base64"), "AAEC");
}

async function verifyDrawingMarkdown() {
  const id = "a".repeat(40);
  const scene = {
    type: "excalidraw", version: 2, source: "https://excalidraw.com",
    elements: [
      { id: "Text0001", type: "text", x: 25, y: 60, width: 144, height: 34, text: "原文字",
        originalText: "原文字", fontSize: 20, fontFamily: 1, customData: { keep: "用户字段" } },
      { id: "File0002", type: "image", x: 300, y: 40, width: 130, height: 72,
        fileId: id, scale: [1, 1], status: "saved" },
    ],
    appState: { viewBackgroundColor: "#ffffff" }, files: {}, extension: { retained: 12 },
  };
  const md = [
    "---", "excalidraw-plugin: parsed", "tags: [excalidraw]", "project: 甲", "---",
    "", "保留 [[正文]] 和注释", "", "# Excalidraw Data", "", "## Text Elements",
    "", "原文字 ^Text0001", "", "## Embedded Files", "", `${id}: [[图.png|100%]]`, "",
    "%%", "## Drawing", "```json", JSON.stringify(scene), "```", "%%", "", "尾部正文", "",
  ].join("\r\n");
  const file = vault.add("docs/原版.excalidraw.md", "\uFEFF" + md);
  const plain = vault.add("docs/旧命名.md", md);
  assert.equal(boardFormat(file, app), DRAWING_MD);
  assert.equal(boardFormat(plain, app), DRAWING_MD);
  assert.equal(boardFormat(note, app), null);
  assert.equal(canInsert(file, app), false);
  assert.equal(canInsert(plain, app), false);

  // 复现桌面端 DeferredView。revealLeaf 先完成，文件读取和 setState 稍后才结束。
  const delayed = vault.add("docs/异步打开.excalidraw.md", md);
  const { getLeaf, revealLeaf } = workspace;
  const originalRead = vault.read;
  let pendingState, delayedView, mounted, releaseRead, reads = 0, returned = false;
  const gate = new Promise((resolve) => { releaseRead = resolve; });
  workspace.getLeaf = function (mode) {
    const leaf = getLeaf.call(this, mode);
    leaf.setViewState = async ({ state }) => { pendingState = state; };
    return leaf;
  };
  workspace.revealLeaf = async function (leaf) {
    delayedView = leaf.view = workspace.factory(leaf);
    mounted = delayedView.onOpen();
    await revealLeaf.call(this, leaf);
  };
  vault.read = async function (selected) {
    if (selected === delayed) {
      reads++;
      await gate;
    }
    return originalRead.call(this, selected);
  };
  try {
    const ready = plugin.openTab(delayed).then((view) => { returned = true; return view; });
    await until(() => reads > 0);
    assert(!returned && delayedView.contentEl.inert);
    assert.equal(plugin.getActivity(), null);
    assert.equal(plugin.commands.get("save").checkCallback(true), false);
    await assert.rejects(delayedView.studio.host.save({}, "canvas", false), /未完成加载/);
    await assert.rejects(delayedView.studio.host.importFiles([recording]), /加载完成/);
    const lateState = delayedView.setState(pendingState, {});
    releaseRead();
    const loaded = await ready;
    assert.equal(loaded.getActivity().path, delayed.path);
    assert.equal(loaded.getActivity().format, DRAWING_MD);
    assert.equal(loaded.getActivity().nodes, 2);
    assert.equal(loaded.contentEl.inert, false);
    await Promise.all([mounted, lateState]);
    assert.equal(reads, 1);
    loaded.studio.board.nodes[0].x = 212;
    loaded.studio.dirty = true;
    await loaded.setState(pendingState, {});
    assert.equal(loaded.studio.board.nodes[0].x, 212);
    assert.equal(reads, 1);
    loaded.studio.dirty = false;
  } finally {
    releaseRead();
    workspace.getLeaf = getLeaf;
    workspace.revealLeaf = revealLeaf;
    vault.read = originalRead;
  }

  let menuAction;
  const menu = { addItem(callback) { callback({
    setTitle() { return this; }, setIcon() { return this; }, onClick(handler) { menuAction = handler; },
  }); } };
  workspace["file-menu"](menu, file);
  assert.equal(typeof menuAction, "function");
  const count = vault.writes;
  await menuAction();
  const mdView = workspace.active;
  const { host, board } = mdView.studio;
  assert.equal(plugin.getActivity().format, DRAWING_MD, messages.join("\n"));
  assert.equal(plugin.getActivity().nodes, 2);
  assert.equal(await host.resolve("图.png"), "app://local/" + photo);
  assert.equal(vault.writes, count);
  await assert.rejects(host.readText(plain.path), /单独打开/);
  board.nodes.find((node) => node.id === "Text0001").text = "修改后的文字";
  await host.save(board, DRAWING_MD, false);
  assert(file.data.startsWith("\uFEFF---\r\n"));
  for (const text of ["project: 甲", "保留 [[正文]] 和注释", "尾部正文", "修改后的文字 ^Text0001",
    "```json", "[[图.png|100%]]"]) assert(file.data.includes(text), text);
  const decoded = JSON.parse(mdView.core.excalidrawMarkdownJson(file.data));
  assert.equal(decoded.extension.retained, 12);
  assert.equal(decoded.elements.find((el) => el.id === "Text0001").customData.keep, "用户字段");

  const resolve = app.metadataCache.getFirstLinkpathDest;
  app.metadataCache.getFirstLinkpathDest = () => note;
  await assert.rejects(host.save(board, DRAWING_MD, false), /目标已变化/);
  app.metadataCache.getFirstLinkpathDest = resolve;

  await assert.rejects(mdView.openInExcalidraw(), /启用/);
  globalThis.ExcalidrawAutomate = { isExcalidrawFile: (value) => value === file };
  try {
    const findModalBtn = (label) => {
      const walk = (el) => {
        if (el.tag === "button" && el.text === label) return el;
        for (const c of el.children || []) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(modal.contentEl);
    };
    // 1) 正在录音时弹出确认弹窗：点“取消”留在当前画布，点“放弃录音并打开”自动结束录音并继续
    mdView.studio.recording = true;
    modal = null;
    const cancelTask = mdView.openInExcalidraw();
    await until(() => Boolean(modal));
    assert.match(modal.contentEl.children[0].text, /录音/);
    findModalBtn("取消").onclick();
    await cancelTask;
    assert.equal(mdView.studio.recording, true);
    assert.notEqual(workspace.active.getViewType(), "excalidraw");

    // 点击“放弃录音并打开”自动结束录音、保存修改并直接打开 Excalidraw
    mdView.studio.dirty = true;
    board.nodes.find((node) => node.id === "Text0001").text = "自动保存后切换";
    modal = null;
    const confirmTask = mdView.openInExcalidraw();
    await until(() => Boolean(modal));
    findModalBtn("放弃录音并打开").onclick();
    await confirmTask;
    assert.equal(mdView.studio.recording, false);
    assert.equal(mdView.studio.dirty, false);
    assert(file.data.includes("自动保存后切换"));
    assert.equal(workspace.active.getViewType(), "excalidraw");
    assert.equal(workspace.active.getState().file, file.path);
    assert.equal(plugin.getActivity(), null);

    // 2) 未在录音且存在未保存改动时：不弹任何弹窗，直接自动保存并打开
    workspace.active = mdView;
    modal = null;
    mdView.studio.dirty = true;
    board.nodes.find((node) => node.id === "Text0001").text = "无录音直开保存";
    await mdView.openInExcalidraw();
    assert.equal(modal, null);
    assert.equal(mdView.studio.dirty, false);
    assert(file.data.includes("无录音直开保存"));
    assert.equal(workspace.active.getViewType(), "excalidraw");
    assert.equal(plugin.getActivity(), null);
  } finally {
    delete globalThis.ExcalidrawAutomate;
  }
  file.data = md.replaceAll("原文字", "从原版返回");
  vault.modify(file);
  await until(() => mdView.studio.board.nodes.find((node) => node.id === "Text0001").text === "从原版返回");
  await plugin.openTab(file);
  assert.equal(mdView.studio.board.nodes.find((node) => node.id === "Text0001").text, "从原版返回");
  mdView.studio.dirty = true;
  file.data = md;
  await assert.rejects(mdView.refresh(true), /本地更改/);
  await assert.rejects(host.save(mdView.studio.board, DRAWING_MD, false), /已被修改/);
  assert.equal(mdView.studio.board.nodes.find((node) => node.id === "Text0001").text, "从原版返回");
  mdView.studio.dirty = false;
  await mdView.refresh(true);
  const moved = await saveAs(host, mdView.studio.board, "assets/改名.excalidraw.md", DRAWING_MD);
  assert(moved.data.includes("[[assets/图.png|100%]]"));
  assert.equal(file.data, md);
  mdView.studio.root.listeners.drop({
    dataTransfer: { files: [], getData: () => "[[docs/旧命名.md]]" },
    preventDefault() {}, stopImmediatePropagation() {},
  });
  await until(() => plugin.getActivity()?.path === plain.path);
  const legacyView = workspace.active;
  assert.equal(legacyView.getActivity().format, DRAWING_MD);
  assert.equal(legacyView.getActivity().nodes, 2);

  await plugin.commands.get("new-excalidraw-md").callback();
  const fresh = workspace.active;
  assert.equal(fresh.getActivity().format, DRAWING_MD);
  assert.equal(fresh.getActivity().path, null);
  const created = await saveAs(fresh.studio.host, source, "docs/新建.excalidraw.md", DRAWING_MD);
  assert(created.data.includes("excalidraw-plugin: parsed"));
  assert(created.data.includes("```compressed-json"));
  assert(created.data.includes("[[" + photo));
  const reopened = await fresh.switchDocument(created);
  assert.equal(reopened.format, DRAWING_MD);
  assert.equal(reopened.board.runeInk.length, 1);

  // 原版 embeddable 不依赖 Rune 元数据，短链接按当前库的实际路径解析。
  vault.add("assets/现场.m4a", new Uint8Array([2]).buffer);
  const media = { nodes: ["lake.mp4", "现场.m4a"].map((file, i) => ({
    id: "Media00" + i, type: "file", x: 20, y: 300 * i, width: 360, height: 210, file,
  })) };
  const mediaMd = fresh.core.toExcalidrawMarkdown(media, {}, false);
  const drawingText = fresh.core.excalidrawMarkdownJson(mediaMd);
  const native = JSON.parse(drawingText);
  delete native.runeCanvas;
  for (const item of native.elements) {
    assert.equal(item.type, "embeddable");
    assert.match(item.link, /^\[\[.+\]\]$/);
    if (item.customData) delete item.customData.runeCanvas;
  }
  const mediaFile = vault.add("docs/音视频.excalidraw.md", mediaMd.replace(drawingText, JSON.stringify(native)));
  const clips = await plugin.openTab(mediaFile);
  for (const node of clips.studio.board.nodes) {
    assert.equal(node.type, "file");
    assert.equal(node.height, 210);
    assert.equal(await clips.studio.host.resolve(node.file), "app://local/assets/" + node.file);
  }
  assert.equal(clips.getActivity().nodes, 2);
  const mediaMoved = await saveAs(clips.studio.host, clips.studio.board, "assets/音视频.excalidraw.md", DRAWING_MD);
  const exported = JSON.parse(fresh.core.excalidrawMarkdownJson(mediaMoved.data));
  assert.deepEqual(exported.elements.map((item) => item.link), ["[[assets/lake.mp4]]", "[[assets/现场.m4a]]"]);

  const wrapped = { ...source, runeBrowser: { version: 1, files: { [note.path]: virtualNote } } };
  const browser = vault.add("docs/浏览器.excalidraw.md", fresh.core.toExcalidrawMarkdown(wrapped));
  const loaded = await plugin.openTab(browser);
  assert.equal(await loaded.studio.host.readText(note.path), "Web 原文");
  assert(!loaded.studio.board.runeBrowser);
  await loaded.studio.host.save(loaded.studio.board, DRAWING_MD, false, { [note.path]: "独立附件" });
  assert.equal(note.data, "\uFEFF新内容");
  const converted = await saveAs(loaded.studio.host, loaded.studio.board, "docs/转换.canvas", "canvas");
  assert(JSON.parse(converted.data).nodes.length >= 2);
}

async function verifySpecialEmbeds() {
  const eq = "d".repeat(40), graph = "e".repeat(40), page = "f".repeat(40);
  const formula = String.raw`\frac{a}{b} + x^2`;
  const diagram = "sequenceDiagram\n  Alice->>Bob: 你好";
  const file = vault.add("docs/多类型嵌入.excalidraw.md", [
    "---", "excalidraw-plugin: parsed", "project: QA", "---", "嵌入对象示例",
    "# Excalidraw Data", "## Text Elements", "", "## Embedded Files",
    eq + ": $$" + formula + "$$", "",
    page + ': [[手册.pdf#page=2&rect=10,20,340,480|100%]] {"red":"blue"}', "",
    "%%", "## Drawing", "```json", JSON.stringify({
      type: "excalidraw", version: 2, source: "obsidian", files: {}, appState: {},
      elements: [eq, graph, page].map((fileId, i) => ({
        id: "Embed00" + i, type: "image", fileId, x: 330 * i, y: 0, width: 310, height: 230,
        version: 3, status: "saved", scale: [1, 1],
        customData: i === 1 ? { mermaidText: diagram, vendor: true } : { vendor: true },
      })),
    }), "```", "%%", "保留附注", "",
  ].join("\n"));
  const view = await plugin.openTab(file);
  const { host, board } = view.studio;
  const [latex, mermaid, pdfPage] = board.nodes;
  assert.deepEqual(latex.runeEmbed, { type: "latex", source: formula });
  assert.deepEqual(mermaid.runeEmbed, { type: "mermaid", source: diagram });
  assert.deepEqual(pdfPage.runeEmbed, { type: "pdf", file: "手册.pdf", page: 2, rect: [10, 20, 340, 480] });
  assert.equal(host.pdfPath(pdfPage.file), pdf.path);
  assert.deepEqual(await host.readBinary(pdfPage.file), pdf.data);
  latex.runeEmbed.source = latex.text = "x + y = 1";
  mermaid.runeEmbed.source = mermaid.text = "flowchart LR\n A --> B";
  pdfPage.runeEmbed.page = 1;
  pdfPage.subpath = "#page=1&rect=10,20,340,480";
  await host.save(board, DRAWING_MD, false);
  assert(file.data.includes(eq + ": $$x + y = 1$$"));
  assert(file.data.includes('[[手册.pdf#page=1&rect=10,20,340,480|100%]] {"red":"blue"}'));
  assert(file.data.includes("保留附注"));
  const drawing = JSON.parse(view.core.excalidrawMarkdownJson(file.data));
  assert.equal(drawing.elements[1].customData.mermaidText, mermaid.text);
  assert(drawing.elements.every((node) => node.type === "image" && node.customData.vendor));
  const alternate = await saveAs(host, board, "assets/嵌入另存.excalidraw.md", DRAWING_MD);
  assert(alternate.data.includes('[[assets/手册.pdf#page=1&rect=10,20,340,480|100%]] {"red":"blue"}'));
  const reloaded = await view.switchDocument(alternate);
  assert.equal(reloaded.board.nodes[2].runeEmbed.file, pdf.path);
  assert.equal(reloaded.board.nodes[2].runeEmbed.page, 1);
  const canvas = await saveAs(host, reloaded.board, "assets/保留嵌入.canvas", "canvas");
  const kinds = JSON.parse(canvas.data).nodes.map((node) => node.runeEmbed?.type);
  assert.deepEqual(kinds, ["latex", "mermaid", "pdf"]);
}

try {
  await verifyDrawingMarkdown();
  await verifySpecialEmbeds();
  // Obsidian 新文件有时会先经历零字节阶段，宿主随后再填入空数组。
  const blankFile=vault.add("docs/初始空白.canvas","")
  const blank=await plugin.openTab(blankFile)
  assert.equal(blank.isReady(),true)
  assert.equal(blank.contentEl.inert,false)
  assert.equal(blank.studio.board.nodes.length,0)
  assert.equal(blankFile.data,"")
  const invalidFile=vault.add("docs/损坏.canvas","{")
  await assert.rejects(plugin.openTab(invalidFile))
  const failed=workspace.active
  assert(failed.problem)
  assert.equal(failed.contentEl.inert,false)
  assert.equal(failed.root.hidden,true)
  assert.equal(invalidFile.data,"{")
  invalidFile.data='{"nodes":[],"edges":[]}'
  vault.modify(invalidFile)
  await until(()=>failed.isReady())
  assert.equal(failed.root.hidden,false)
  assert.equal(failed.contentEl.inert,false)
  const table=vault.add("docs/列表.base","views: []")
  assert(canInsert(table,app))
  assert(canInsert(blankFile,app))
  const dropped=(target,text)=>{
    const payload={types:["text/plain"],getData:k=>k==="text/plain"?text:""}
    target.studio.root.listeners.drop?.({type:"drop",dataTransfer:payload,clientX:33,clientY:50,preventDefault(){},stopImmediatePropagation(){}})
  }
  dropped(blank,'![[docs/列表.base#样例]]')
  assert.deepEqual(blank.studio.inserted,[{file:table.path,subpath:"#样例"}])
  dropped(blank,'![[docs/损坏.canvas]]')
  assert.deepEqual(blank.studio.inserted,[{file:invalidFile.path}])

  // 验证 Obsidian 无 iframe 原生 Live Preview 挂载与草稿托管
  const { mountNativeNote, resolveWidgetEditorClass, hasCodeMirrorScaleSupport } = await import("./native-note.js");
  class FakeDom {
    children = [];
    dataset = {};
    listeners = new Map();
    classes = new Set();
    classList = {
      add: (...c) => c.forEach((n) => this.classes.add(n)),
      remove: (...c) => c.forEach((n) => this.classes.delete(n)),
      contains: (n) => this.classes.has(n),
    };
    constructor(doc) { this.ownerDocument = doc; }
    set className(v) { this.classes = new Set(v.split(/\s+/).filter(Boolean)); }
    append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
    removeAttribute(k) { if (k.startsWith("data-")) delete this.dataset[k.slice(5)]; }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
      opts?.signal?.addEventListener?.("abort", () => this.listeners.get(type)?.delete(fn), { once: true });
    }
    dispatch(type, extra = {}) {
      const ev = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
  }
  let suggestionOpen = false;
  const fakeDoc = {
    defaultView: { AbortController },
    createElement: () => new FakeDom(fakeDoc),
    querySelector: (sel) => (sel === ".suggestion-container" && suggestionOpen ? {} : null),
  };
  globalThis.document = fakeDoc;
  let measures = 0, diskSaved = false, createdIframes = 0;
  class FakeWidgetEditorView {
    constructor(a, el, file) {
      this.app = a; this.containerEl = el; this.file = file;
      this.useIframe = false; this.editable = false; this.text = "";
      this._loaded = true;
      this.previewMode = { set: (t) => { this.previewText = t; } };
      this.requestSave = Object.assign(() => {}, { cancel() {} });
    }
    set(t) { this.text = t; this.previewMode.set(t); }
    save(t) { this.text = t; }
    showEditor() {
      if (this.useIframe) createdIframes++;
      const cmDom = new FakeDom(fakeDoc);
      this.editMode = {
        cm: {
          scaleX: 0.75, scaleY: 0.75, dom: cmDom,
          state: { doc: { toString: () => this._cmDoc ?? this.text } },
          requestMeasure: () => { measures++; },
        },
        focus() {},
      };
    }
    showPreview() { this.editMode = null; }
    onunload() {}
  }
  class FakeMarkdownEmbed extends FakeWidgetEditorView {
    save() { diskSaved = true; }
    loadFile() {}
  }
  const fakeApp = {
    embedRegistry: { embedByExtension: { md: ({ app: a, containerEl }, file) => new FakeMarkdownEmbed(a, containerEl, file) } },
    workspace: { activeEditor: null, unsetActiveEditor(e) { if (this.activeEditor === e) this.activeEditor = null; } },
    keymap: { pushScope() {}, popScope() {} },
  };
  assert.equal(resolveWidgetEditorClass(fakeApp), FakeWidgetEditorView);
  const children = new Set();
  const fakeView = {
    app: fakeApp,
    document: { source: { path: "docs/主画布.canvas" }, fileFor: (p) => vault.getFileByPath(p) },
    addChild(c) { children.add(c); return c; },
    removeChild(c) { children.delete(c); c.onunload?.(); },
  };
  const parentEl = new FakeDom(fakeDoc);
  const changes = [];
  let blurred = 0;
  const nativeNote = mountNativeNote(fakeView, parentEl, { id: "md1", type: "file", file: note.path }, "初始草稿", {
    onChange: (v) => changes.push(v),
    onBlur: () => { blurred++; },
  });
  assert(nativeNote, "应成功挂载原生 Live Preview 编辑器");
  const widget = [...children][0];
  assert.equal(widget.useIframe, false, "必须关闭 iframe");
  assert.equal(widget.path, note.path);
  nativeNote.edit({ clientX: 50, clientY: 60 });
  assert.equal(createdIframes, 0, "进入编辑态绝不可创建 iframe");
  assert.equal(hasCodeMirrorScaleSupport(widget.editMode.cm), true);
  assert.equal(parentEl.children[0].dataset.cmScaled, "true");
  nativeNote.onZoom(0.5);
  assert(measures >= 1, "缩放变化应触发 CM6 requestMeasure");
  widget._cmDoc = "修改后草稿";
  widget.editMode.cm.dom.dispatch("input");
  await Promise.resolve();
  assert.deepEqual(changes, ["修改后草稿"]);
  assert.equal(diskSaved, false, "草稿托管模式不可直接写盘");
  // 补全弹窗打开时 Esc 不退出编辑；关闭后 Esc 退出并同步阅读态
  suggestionOpen = true;
  widget.editMode.cm.dom.dispatch("keydown", { key: "Escape" });
  assert.equal(blurred, 0);
  suggestionOpen = false;
  widget.editMode.cm.dom.dispatch("keydown", { key: "Escape" });
  assert.equal(blurred, 1);
  assert.equal(fakeApp.workspace.activeEditor, null);
  assert.equal(widget.previewText, "修改后草稿");
  nativeNote.setText("撤销回滚");
  assert.equal(widget.previewText, "撤销回滚");
  nativeNote.destroy();
  assert.equal(children.size, 0);
  // 验证新修复的 Obsidian 保存可靠性场景：重命名跟踪、隐藏附件目录 .assets、零字节 .excalidraw.md、冲突覆盖/跳过笔记、断链图片容错。
  const renamedFile = vault.add("docs/重命名前.canvas", JSON.stringify({ nodes: [], edges: [] }));
  const renameView = await plugin.openTab(renamedFile);
  const oldPath = renamedFile.path;
  vault.files.delete(oldPath);
  renamedFile.path = "docs/重命名后.canvas";
  renamedFile.name = "重命名后.canvas";
  vault.files.set(renamedFile.path, renamedFile);
  vault.rename(renamedFile, oldPath);
  renameView.studio.board = { nodes: [{ id: "r1", type: "text", x: 0, y: 0, width: 120, height: 80, text: "改名后保存" }], edges: [] };
  await renameView.studio.host.save(renameView.studio.board, "canvas", false);
  assert.equal(JSON.parse(renamedFile.data).nodes[0].text, "改名后保存");

  // 外部冲突下通过 forceOverwrite 覆盖成功。
  renamedFile.data = JSON.stringify({ nodes: [], edges: [] });
  await assert.rejects(renameView.studio.host.save(renameView.studio.board, "canvas", false), /已被修改/);
  await renameView.studio.host.save(renameView.studio.board, "canvas", false, {}, false, { forceOverwrite: true });
  assert.equal(JSON.parse(renamedFile.data).nodes[0].text, "改名后保存");

  // Obsidian 默认附件目录为 .assets 等用户自定义隐藏目录时，含笔迹画布可正常保存；.obsidian 仍被禁止。
  const prevAttachment = app.fileManager.getAvailablePathForAttachment;
  app.fileManager.getAvailablePathForAttachment = async (name) => ".assets/" + name;
  try {
    renameView.studio.board = {
      nodes: [],
      runeInk: [{ id: "ink1", brush: "pen", color: "#22675e", opacity: 1, width: 3, samples: [{ x: 0, y: 0, time: 0 }, { x: 30, y: 10, time: 0.1 }] }],
    };
    await renameView.studio.host.save(renameView.studio.board, "canvas", false);
    assert(JSON.parse(renamedFile.data).nodes.some((n) => n.runeInkProxy && n.file.startsWith(".assets/")));
  } finally {
    app.fileManager.getAvailablePathForAttachment = prevAttachment;
  }

  // 零字节 .excalidraw.md 可正常打开和保存。
  const emptyExMd = vault.add("docs/空白绘图.excalidraw.md", "");
  const emptyExView = await plugin.openTab(emptyExMd);
  assert.equal(emptyExView.isReady(), true);
  assert.equal(emptyExView.studio.board.nodes.length, 0);
  await emptyExView.studio.host.save(emptyExView.studio.board, DRAWING_MD, false);
  assert(emptyExMd.data.includes("excalidraw-plugin: parsed"));

  // 新建未命名画布首次保存及另存为后，Obsidian 标签页标题与视图顶栏标题必须实时刷新（不再停留在 未命名.canvas）
  const untitledView = await plugin.openTab();
  let headerUpdates = 0;
  let tabHeaderTitle = untitledView.getDisplayText();
  let viewHeaderTitle = untitledView.getDisplayText();
  untitledView.titleEl = { setText(t) { viewHeaderTitle = t; } };
  untitledView.leaf.tabHeaderInnerTitleEl = { setText(t) { tabHeaderTitle = t; } };
  untitledView.leaf.updateHeader = () => {
    headerUpdates++;
    tabHeaderTitle = untitledView.getDisplayText();
  };
  assert.equal(tabHeaderTitle, "未命名.canvas");
  // 模拟另存为对话框提交路径 "docs/AI在MAW内赋能的方案.canvas"
  const origOpen = Modal.prototype.open;
  Modal.prototype.open = function () {
    const form = this.contentEl.find("form");
    const input = this.contentEl.find("input");
    if (form && input) {
      input.value = "docs/AI在MAW内赋能的方案.canvas";
      form.onsubmit({ preventDefault() {} });
    } else {
      origOpen.call(this);
    }
  };
  try {
    await untitledView.save({ nodes: [], edges: [] }, "canvas", false, {});
  } finally {
    Modal.prototype.open = origOpen;
  }
  assert(headerUpdates >= 1, "保存未命名画布后必须调用 leaf.updateHeader()");
  assert.equal(tabHeaderTitle, "AI在MAW内赋能的方案.canvas", "保存后标签栏标题应立即更新为新文件名");
  assert.equal(viewHeaderTitle, "AI在MAW内赋能的方案.canvas", "保存后视图顶部标题应同步更新");

  // .excalidraw 导出遇到库内缺失的断链图片时不崩溃，返回 warnings。
  const brokenEx = vault.add("docs/断链.excalidraw", JSON.stringify({ type: "excalidraw", version: 2, elements: [], files: {} }));
  const brokenView = await plugin.openTab(brokenEx);
  const resWithWarn = await brokenView.studio.host.save({
    nodes: [{ id: "miss1", type: "file", x: 0, y: 0, width: 100, height: 80, file: "assets/已删除.png" }],
    edges: [],
  }, "excalidraw", false);
  assert(resWithWarn.warnings?.length >= 1, "断链图片导出应返回可读警告而不中止保存");

  // 缺失 embedRegistry 时优雅回退返回 null
  assert.equal(mountNativeNote({ app: {} }, parentEl, { id: "x", type: "text" }, "", {}), null);
  delete globalThis.document;
} finally {
  for (const leaf of workspace.getLeavesOfType("rune-canvas")) await leaf.view.onClose();
}
if (process.argv.includes("--bundle")) {
  const BundledPlugin = require("../dist/obsidian/rune-canvas/main.js");
  assert(BundledPlugin.prototype instanceof Plugin, "打包后应直接导出 Plugin 构造器");
  const bundled = new BundledPlugin(app);
  await bundled.onload();
  assert.deepEqual([...bundled.commands.keys()], [...plugin.commands.keys()]);
}
console.log("Obsidian 冒烟测试通过，覆盖真实 WASM、Excalidraw Markdown、LaTeX、Mermaid、PDF、冲突、附件与草稿。");
