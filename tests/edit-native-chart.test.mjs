import "./env.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// 只替换对话框。生产接口不暴露测试回调，原版视图、选区、文件及保存全部在内存中模拟。
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/obsidian/edit-native-chart.js") && specifier === "../web/embedded-editor.js") {
      const source = "export const editEmbed=(root,...args)=>root.ownerDocument.edit(root,...args)";
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { editNativeChart } = await import("../obsidian/edit-native-chart.js").finally(() => hooks.deregister());

const text = "flowchart TD\n A-->B";
const changed = "sequenceDiagram\n Alice->>Bob: 你好";
function setup(t) {
  const selected = {
    type: "image", id: "chart", fileId: "abc", version: 12, versionNonce: 4567, updated: 188,
    x: 5, y: 18, width: 170, height: 255, angle: 0.25, index: "a1", scale: [1, 1],
    customData: { mermaidText: text, keep: { flag: 1 } }, frameId: "existing", boundElements: [],
  };
  const items = [selected, { type: "rectangle", id: "other", x: 50 }];
  const calls = [];
  const controller = new AbortController();
  const file = { path: "QA/图.excalidraw.md", content: "原文" };
  const vault = {
    getFileByPath: (path) => path === file.path ? file : null,
    read: async (current) => current.content,
  };
  const doc = {
    createElement() { return { ownerDocument: this, style: {}, remove() { doc.layer = null; } }; },
    body: { append(layer) { doc.layer = layer; } },
    async edit(root, spec, host, signal) {
      assert.equal(root, this.layer);
      assert.match(root.className, /\brc-studio\b/);
      assert.equal(root.style.position, "fixed");
      assert.deepEqual(spec, { type: "mermaid", source: text });
      assert.equal(signal, controller.signal);
      return { type: "mermaid", source: changed };
    },
  };
  const view = {
    file, leaf: {}, app: { vault }, containerEl: { ownerDocument: doc, isConnected: true },
    getViewType: () => "excalidraw",
    async save() { calls.push("save"); file.content = JSON.stringify(items); },
  };
  view.leaf.view = view;
  const api = {
    selection: { chart: true },
    getSceneElements: () => items,
    getAppState() { return { selectedElementIds: this.selection }; },
  };
  const ea = {
    getExcalidrawAPI: () => api,
    copyViewElementsToEAforEditing(elements, copyImages) {
      assert.deepEqual(elements, [selected]);
      assert.equal(copyImages, false);
      calls.push("copy");
      this.copy = { ...structuredClone(selected), version: 13, versionNonce: 7654, updated: 333 };
    },
    getElement(id) { return this.copy?.id === id ? this.copy : null; },
    async addElementsToView(...args) {
      calls.push("apply");
      assert.deepEqual(args, [false, false, false, false]);
      items[0] = this.copy;
      return true;
    },
    destroy() { calls.push("destroy"); },
  };
  const previous = globalThis.ExcalidrawAutomate;
  globalThis.ExcalidrawAutomate = { getAPI: (target) => { assert.equal(target, view); return ea; } };
  t.after(() => {
    if (previous) globalThis.ExcalidrawAutomate = previous;
    else delete globalThis.ExcalidrawAutomate;
  });
  return { doc, view, api, vault, ea, file, controller, calls, items, selected,
    run: () => editNativeChart(view, controller.signal) };
}

test("原版编辑只替换 Mermaid 源码，保留原始图元、其他用户改动和版本机制", async (t) => {
  const { doc, calls, run, items, selected, file } = setup(t);
  const before = structuredClone(selected);
  const edit = doc.edit;
  doc.edit = function (...args) {
    items[1].x = 99;
    return edit.apply(this, args);
  };
  assert.equal(await run(), true);
  assert.deepEqual(calls, ["copy", "apply", "save", "destroy"]);
  assert.deepEqual(selected, before);
  assert.deepEqual(items[0], { ...before, version: 13, versionNonce: 7654, updated: 333,
    customData: { ...before.customData, mermaidText: changed } });
  assert.equal(items[1].x, 99);
  assert.deepEqual(JSON.parse(file.content), items);
  assert.equal(doc.layer, null);
});

test("取消、未修改、已中止时不提交，关闭后释放原版 API", async (t) => {
  const { doc, run, calls, controller, vault } = setup(t);
  doc.edit = async () => null;
  assert.equal(await run(), false);
  doc.edit = async (_, spec) => spec;
  assert.equal(await run(), false);
  doc.edit = async () => {
    vault.read = async () => { controller.abort(); return "原文"; };
    return { type: "mermaid", source: changed };
  };
  assert.equal(await run(), false);
  assert.equal(await run(), false);
  assert.deepEqual(calls, ["destroy", "destroy", "destroy"]);
  assert.equal(doc.layer, null);
});

test("空选区、多选、非图表、锁定及共享资源不进入编辑器", async (t) => {
  const { api, run, calls, selected, items } = setup(t);
  for (const selection of [{}, { chart: true, other: true }, { other: true }]) {
    api.selection = selection;
    await assert.rejects(run(), /单独选中/);
  }
  api.selection = { chart: true };
  selected.locked = true;
  await assert.rejects(run(), /解锁/);
  selected.locked = false;
  items.push({ ...selected, id: "copy" });
  await assert.rejects(run(), /共用/);
  assert(calls.every((key) => key === "destroy"));
});

for (const [mode, modify] of [
  ["外部改写", ({ file }) => { file.content = "外部操作"; }],
  ["切换视图", ({ view }) => { view.leaf.view = null; }],
  ["文件同名替换", ({ vault, file }) => { vault.getFileByPath = () => ({ ...file }); }],
  ["原图被移动", ({ selected }) => { selected.x += 10; }],
  ["旧源码被更新", ({ selected }) => { selected.customData.mermaidText = "外部内容"; }],
  ["清除选区", ({ api }) => { api.selection = {}; }],
]) {
  test("异步等待期间" + mode + "，拒绝覆盖", async (t) => {
    const context = setup(t);
    context.doc.edit = async () => {
      modify(context);
      return { type: "mermaid", source: changed };
    };
    await assert.rejects(context.run());
    assert.deepEqual(context.calls, ["destroy"]);
    assert.equal(context.doc.layer, null);
  });
}

test("原版未能应用时不继续保存，错误向调用者传递", async (t) => {
  const { ea, run, calls, doc } = setup(t);
  ea.addElementsToView = async () => false;
  await assert.rejects(run(), /未能应用/);
  assert.deepEqual(calls, ["copy", "destroy"]);
  assert.equal(doc.layer, null);
});

test("原版静默跳过保存时提示核对，不强制二次覆盖", async (t) => {
  const { view, run, calls } = setup(t);
  view.save = async () => { calls.push("busy"); };
  await assert.rejects(run(), /尚未确认/);
  assert.deepEqual(calls, ["copy", "apply", "busy", "destroy"]);
});

test("读取选区期间文件版本变化不挂载弹窗", async (t) => {
  const { file, vault, doc, run, calls } = setup(t);
  file.stat = { mtime: 10 };
  vault.read = async () => { file.stat.mtime++; return file.content; };
  await assert.rejects(run(), /读取时发生变化/);
  assert.equal(doc.layer, undefined);
  assert.deepEqual(calls, ["destroy"]);
});
