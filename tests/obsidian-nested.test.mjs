import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const stub = "data:text/javascript," + encodeURIComponent([
  "export class TFile { constructor(path, data, vault) { this.path = path; this.name = path.split('/').pop(); this.extension = this.name.split('.').pop(); this.data = data; this.vault = vault; } }",
  "export class Component {}",
  "export class ItemView {}",
  "export class Menu {}",
  "export class Notice {}",
  "export const MarkdownRenderer = { render: (app, ...args) => app.render(...args) };",
  "export const normalizePath = s => s, arrayBufferToBase64 = null, base64ToArrayBuffer = null;",
].join("\n"));
const loader = registerHooks({
  resolve(id, context, next) {
    return id === "obsidian" ? { url: stub, shortCircuit: true } : next(id, context);
  },
});
const { TFile } = await import(stub);
const { VaultDocument, cleanImageName } = await import("../obsidian/vault.js");
const { nestedHost } = await import("../obsidian/nested.js");
const reference = (file) => ({ type: "file", file });
const aborted = { name: "AbortError" };

async function setup() {
  const files = new Map(), writes = [], opened = [], children = new Set();
  const vault = {
    getFileByPath: (path) => files.get(path),
    getResourcePath: (file) => "app://local/" + file.path,
    read: async (file) => file.data,
    readBinary: async (file) => file.data,
    async process(file, update) {
      this.beforeCommit?.(file);
      file.data = update(file.data);
      writes.push(file.path);
      return file.data;
    },
    async createBinary(path, data) {
      assert(!files.has(path));
      writes.push(path);
      return add(path, data);
    },
  };
  function add(path, data = "{}") {
    const file = new TFile(path, data, vault);
    files.set(path, file);
    return file;
  }
  const app = {
    vault,
    fileManager: {
      async getAvailablePathForAttachment(name, source) {
        return source.slice(0, source.lastIndexOf("/") + 1) + name;
      },
    },
    metadataCache: { getFirstLinkpathDest: (path) => files.get(path), getFileCache: () => null },
    workspace: { getLeaf: () => ({ openFile: async (file, options) => opened.push([file.path, options]) }) },
    async render(link, el, source) {
      opened.push([link, source]);
      el.embed = { getAttribute: () => link.slice(3, -2) };
    },
  };
  const core = {
    parseCanvas: (value) => typeof value === "string" ? JSON.parse(value) : value,
    removeSvgProxy: (input) => input,
    embeddedImages: () => ({}),
    stringifyCanvas: JSON.stringify,
    makeSvg: (canvas) => ({ canvas, svg: null }),
  };
  const view = {
    app, core, plugin: { drafts: [], preferences: { saveMode: "idle", gap: 42 } },
    document: new VaultDocument(app, core),
    addChild(component) { children.add(component); return component; },
    removeChild(component) { assert(children.delete(component)); },
  };
  const root = add("根.canvas", '{"nodes":[{"id":"parent"}]}');
  const child = add("资料/子.canvas", '{"nodes":[{"id":"child"}]}');
  await view.document.read(root);
  const parent = {
    contextMenu: () => "menu",
    pickPdf: async () => "资料/手册.pdf",
    pickVaultFile: async (base) => base ? "资料/项目.base" : "资料/说明.md",
    save: () => assert.fail("父级保存不应触发"),
    onChange: () => assert.fail("编辑子画布不能触发父级保存"),
    onManualSave: () => assert.fail("不能重置父级自动保存"),
    readText: () => assert.fail("必须使用子文档的目录"),
  };
  const open = nestedHost(view, parent);
  return { app, view, parent, files, writes, root, child, add, open, opened, children };
}

test("图片附件命名去掉 Obsidian 的 .canvas 叠加后缀，保留普通多段图片名", async () => {
  const cases = [
    ["Pasted image 20261222.canvas.png", "Pasted image 20261222.png"],
    ["图.canvas.excalidraw.md.webp", "图.webp"],
    ["图.excalidraw.canvas.png", "图.png"],
    ["图.canvas.draw.json.jpg", "图.jpg"],
    ["photo.canvas.png", "photo.png"],
    ["我的.canvas 备份.png", "我的.canvas 备份.png"],
    ["扫描件.tiff", "扫描件.tiff"],
    ["笔记.canvas.md", "笔记.canvas.md"],
  ];
  for (const [input, output] of cases) assert.equal(cleanImageName(input), output, input);
});

test("块引用与标题引用从真实笔记范围读取，双链粘贴只接受库内 Markdown 笔记", async () => {
  const { cleanImageName: naming } = await import("../obsidian/vault.js");
  assert.equal(naming, cleanImageName);
  const files = new Map();
  const add = (path, data, cache = null) => {
    const file = new TFile(path, data, vault);
    file.cache = cache;
    files.set(path, file);
    return file;
  };
  const offsets = (text, needle) => {
    const start = text.indexOf(needle);
    return { start: { offset: start }, end: { offset: start + needle.length } };
  };
  const blockRaw = "本地优先 ^设计";
  const noteRaw = "# 架构\n## 存储\n" + blockRaw + "\n## 渲染\nWebGPU\n```\n# 不是标题\n```";
  const blocks = { 设计: { position: offsets(noteRaw, blockRaw) } };
  const headings = [
    { heading: "架构", level: 1, position: offsets(noteRaw, "# 架构") },
    { heading: "存储", level: 2, position: offsets(noteRaw, "## 存储") },
    { heading: "渲染", level: 2, position: offsets(noteRaw, "## 渲染") },
  ];
  const vault = {
    getFileByPath: (path) => files.get(path) ?? null,
    getAbstractFileByPath: (path) => files.get(path) ?? null,
    read: async (file) => file.data,
    async create(path, data) {
      assert(!files.has(path));
      return add(path, data);
    },
  };
  const note = add("笔记/架构.md", noteRaw, { blocks, headings });
  const host = add("笔记/宿主.canvas", '{"nodes":[]}');
  add("画布/设计.canvas", "{}");
  files.get("画布/设计.canvas").extension = "canvas";
  const app = {
    vault,
    fileManager: { getAvailablePathForAttachment: async (name, source) => source.slice(0, source.lastIndexOf("/") + 1) + name },
    metadataCache: {
      getFirstLinkpathDest: (path) => files.get(path) ?? files.get(path + ".md") ??
        [...files.values()].find((file) => file.path.split("/").pop() === path || file.path.split("/").pop() === path + ".md") ?? null,
      getFileCache: (file) => file.cache ?? null,
    },
  };
  const core = { parseCanvas: (v) => v, removeSvgProxy: (v) => v, embeddedImages: () => ({}), stringifyCanvas: JSON.stringify };
  const doc = new VaultDocument(app, core);
  await doc.read(host);

  assert.equal(await doc.readText(note.path, "#^设计"), "本地优先");
  assert.equal(await doc.readText(note.path, "#存储"), "## 存储\n本地优先 ^设计\n");
  await assert.rejects(doc.readText(note.path, "#缺失"), /未找到笔记标题/);

  assert.deepEqual(doc.noteReference("![[架构#^设计]]"), { file: note.path, subpath: "#^设计" });
  assert.deepEqual(doc.noteReference("[[笔记/架构]]"), { file: note.path });
  assert.equal(doc.noteReference("[[画布/设计.canvas]]"), null, "画布不能作为块引用卡片");
  assert.equal(doc.noteReference("[[不存在]]"), null);

  const created = await doc.createSharedNote("# 需求\n第二行");
  assert.equal(created.path, "笔记/需求.md");
  assert.equal(created.data, "# 需求\n第二行");
  const unnamed = await doc.createSharedNote("\n\n");
  assert.equal(unnamed.path, "笔记/共享卡片.md");
});
test("反链汇总排除画板自身、区分笔记与画板并按库内路径排序", async () => {
  const { collectBacklinks } = await import("../obsidian/backlinks.js");
  const resolved = {
    "笔记/A.md": { "画板/看板.canvas": 1, "笔记/B.md": 2 },
    "笔记/B.md": { "笔记/A.md": 1 },
    "画板/看板.canvas": { "笔记/A.md": 1 },
    "画板/其他.canvas": { "画板/看板.canvas": 1 },
  };
  const card = collectBacklinks(resolved, "笔记/A.md", "画板/看板.canvas");
  assert.deepEqual(card.incoming.map(item => item.path), ["笔记/B.md"], "指向卡片的笔记反链");
  assert.deepEqual(card.outgoing.map(item => [item.path, item.kind]), [
    ["笔记/B.md", "note"],
  ], "卡片指向当前画板自身的链接不重复列出");
  const board = collectBacklinks(resolved, "画板/看板.canvas", "画板/看板.canvas");
  assert.deepEqual(board.incoming, [
    { path: "笔记/A.md", title: "A", kind: "note" },
    { path: "画板/其他.canvas", title: "其他", kind: "canvas" },
  ], "画板反链同时包含链接该画板的笔记与画板");
  assert.deepEqual(board.outgoing.map(item => item.path), ["笔记/A.md"]);
  assert.deepEqual(collectBacklinks(null, "笔记/A.md"), { incoming: [], outgoing: [] });
  assert.deepEqual(collectBacklinks(resolved, ""), { incoming: [], outgoing: [] });
});

test("子画布独立读取、编辑与显式保存，父文档及其自动保存均保持原样", async () => {
  const { view, writes, root, child, add, open } = await setup();
  const original = root.data;
  const note = add("资料/说明.md", "原文");
  add("资料/视频.mp4", "video");
  const pdf = add("资料/手册.pdf", new TextEncoder().encode("%PDF-1.7").buffer);
  const { board, host, identity, title, format, dispose } = await open(reference(child.path));
  assert.equal(identity, child.path);
  assert.equal(title, "子.canvas");
  assert.equal(format, "canvas");
  assert.equal(host.preferences.saveMode, "manual");
  assert.equal(host.preferences.gap, 42);
  assert.equal(view.plugin.preferences.saveMode, "idle");
  assert.equal(host.onChange, undefined);
  assert.equal(host.onManualSave, undefined);
  assert.equal(host.contextMenu(), "menu");
  assert.equal(host.saveWithNotes, true);
  assert.equal(await host.resolve("./视频.mp4"), "app://local/资料/视频.mp4");
  assert.equal(await host.readText("./说明.md"), "原文");
  assert.equal(view.document.notes.size, 0);
  assert.equal(await host.pickPdf(), pdf.path);
  assert.equal(await host.pickVaultFile(false), note.path);
  assert.equal(host.pdfPath("./手册.pdf"), pdf.path);
  assert.equal(await host.readBinary("./手册.pdf"), pdf.data);
  board.nodes[0].id = "修改";
  const drafts = { "./说明.md": "新的子笔记" };
  assert.equal(await host.save(board, "canvas", false, drafts, true), false);
  assert.deepEqual(writes, []);
  assert.deepEqual(await host.save(board, "canvas", false, drafts), { title, format });
  assert.deepEqual(writes, [note.path, child.path]);
  assert.equal(note.data, drafts["./说明.md"]);
  assert.deepEqual(JSON.parse(child.data), board);
  assert.equal(root.data, original);
  const result = await host.importFiles([new File(["audio"], "录音.weba")]);
  assert.deepEqual(result, [{ file: "资料/录音.weba" }]);
  dispose();
  await assert.rejects(host.save(board), aborted);
});

test("预先创建的主宿主始终从最新文档定位，旧分支不能写入新文档", async () => {
  const { view, open, child, add, writes } = await setup();
  const stale = await open(reference(child.path));
  view.document = new VaultDocument(view.app, view.core);
  await view.document.read(add("更新/根.canvas"));
  add("更新/子.canvas");
  const current = await open(reference("./子.canvas"));
  assert.equal(current.identity, "更新/子.canvas");
  await assert.rejects(stale.host.save(stale.board), aborted);
  assert.deepEqual(writes, []);
});

test("拒绝循环引用及超过 5 层的递归，允许同一子文件在不同分支独立打开", async () => {
  const { open, root, child, add } = await setup();
  await assert.rejects(open(reference(root.path)), /循环/);
  const first = await open(reference(child.path));
  const sibling = await open(reference(child.path));
  assert.notEqual(first.host, sibling.host);
  assert.notEqual(first.board, sibling.board);
  await assert.rejects(first.host.openNested(reference("./子.canvas")), /循环/);
  await assert.rejects(first.host.openNested(reference(root.path)), /循环/);
  let level = first;
  for (let i = 2; i <= 5; i++) level = await level.host.openNested(reference(add(i + ".canvas").path));
  await assert.rejects(level.host.openNested(reference(add("6.canvas").path)), /5 层/);
  first.dispose();
  await assert.rejects(level.host.save({}), aborted);
  await sibling.host.save({ nodes: [] });
});

test("仅接受当前库真实 .canvas，拒绝目录越界、伪造身份、跨库和替换", async () => {
  const { app, view, open, child, add, files } = await setup();
  for (const path of ["../根.canvas", "C:/tmp/a.canvas", ".obsidian/private.canvas", "file:///a.canvas",
    "https://example.invalid/b.canvas", "missing.canvas", add("a.md").path, add("a.excalidraw").path]) {
    await assert.rejects(open(reference(path)));
  }
  await assert.rejects(open({ type: "link", file: child.path }));
  for (const fake of [{ ...child }, new TFile(child.path, "{}", {}), new TFile(child.path, "{}", view.app.vault)]) {
    const parent = { fileFor: () => fake };
    await assert.rejects(nestedHost(view, {}, parent)(reference(child.path)));
  }
  const sub = await open(reference(child.path));
  files.set(child.path, new TFile(child.path, "{}", app.vault));
  await assert.rejects(sub.host.save({}), /替换/);
  assert.equal(files.get(child.path).data, "{}");
});

test("另存、改格式、替换当前文件及外部编辑冲突都不落盘", async () => {
  const { open, child, writes, app } = await setup();
  const { host, board } = await open(reference(child.path));
  for (const action of [host.new, host.open, host.openDroppedFiles]) await assert.rejects(action(), /主画布/);
  await assert.rejects(host.save(board, "canvas", true), /原文件/);
  await assert.rejects(host.save(board, "excalidraw", false), /原文件/);
  const original = child.data;
  child.data = "外部版本";
  await assert.rejects(host.save(board), /已被修改/);
  child.data = original;
  app.vault.beforeCommit = (file) => { file.data = "提交前发生变化"; };
  await assert.rejects(host.save(board), /已被修改/);
  assert.equal(child.data, "提交前发生变化");
  assert.deepEqual(writes, []);
});

test("中止读取后立即退出，挂起选择器与子级读取不能覆盖当前画布", async () => {
  const { open, app, parent, child } = await setup();
  const stop = new AbortController(), gate = Promise.withResolvers();
  const read = app.vault.read;
  app.vault.read = () => gate.promise;
  const pending = open(reference(child.path), stop.signal);
  stop.abort();
  await assert.rejects(pending, aborted);
  await assert.rejects(open(reference(child.path), stop.signal), aborted);
  gate.resolve("{}");
  app.vault.read = read;
  const choice = Promise.withResolvers();
  parent.pickPdf = () => choice.promise;
  const sub = await open(reference(child.path));
  const selection = sub.host.pickPdf();
  sub.dispose();
  await assert.rejects(selection, aborted);
  choice.resolve("用户选择.pdf");
});

test("显式保存互斥，另一分支持有旧快照时拒绝覆盖新版本", async () => {
  const { open, app, child } = await setup();
  const { host } = await open(reference(child.path));
  const other = await open(reference(child.path));
  const original = app.vault.read;
  const gate = Promise.withResolvers();
  app.vault.read = () => gate.promise;
  const operation = host.save({ nodes: [] });
  await assert.rejects(host.save({}), /正在保存/);
  gate.resolve(child.data);
  await operation;
  app.vault.read = original;
  await assert.rejects(other.host.save(other.board), /已被修改/);
  assert.deepEqual(JSON.parse(child.data), { nodes: [] });
});

test("关闭后仍能移交一份独立草稿，保留子画布和关联笔记的原文基线", async () => {
  const { open, view, child, writes, add } = await setup();
  const note = add("资料/草稿.md", "磁盘正文");
  const controller = new AbortController();
  const sub = await open(reference(child.path), controller.signal);
  await sub.host.readText("./草稿.md");
  const notes = new Map([["./草稿.md", "编辑中"]]);
  controller.abort();
  sub.dispose(sub.board, notes);
  sub.dispose(sub.board, notes);
  assert.equal(sub.recover(sub.board, notes), false);
  notes.clear();
  sub.board.nodes.length = 0;
  assert.equal(view.plugin.drafts.length, 1);
  const [draft] = view.plugin.drafts;
  assert.equal(draft.board.nodes.length, 1);
  assert.equal(draft.notes["./草稿.md"], "编辑中");
  assert.equal(draft.document.source.file, child);
  assert.deepEqual(writes, []);
  await draft.document.save(draft.board, "canvas", null, draft.notes);
  assert.equal(note.data, "编辑中");
});

test("Bases 从子画布所在目录解析，取消时解除挂载且只回收一次", async () => {
  const { child, open, add, opened, children } = await setup();
  const base = add("资料/项目.base");
  const parent = { ownerDocument: { createElement: () => ({
    remove() {}, querySelector() { return this.embed; },
  }) }, append() {} };
  const sub = await open(reference(child.path));
  const node = { ...reference("./项目.base"), subpath: "#本周" };
  const mounted = sub.host.mountBase(parent, node);
  await sub.host.openBase(node);
  assert.deepEqual(opened, [
    ["![[资料/项目.base#本周]]", child.path],
    [base.path, { active: true, eState: { subpath: "#本周" } }],
  ]);
  assert.equal(children.size, 1);
  sub.dispose();
  mounted.destroy();
  assert.equal(children.size, 0);
  await assert.rejects(sub.host.openBase(node), aborted);
});
