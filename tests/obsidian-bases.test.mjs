import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// 生产模块使用真实 Obsidian 导出。此处只替换宿主接口，不打开文件或启动 Obsidian。
const mock = "data:text/javascript," + encodeURIComponent([
  "export class TFile { constructor(path) { this.path = path; this.extension = path.split('.').pop(); } }",
  "export class Component { load() { this.loaded = true; } unload() { this.loaded = false; } }",
  "export const MarkdownRenderer = { render: (app, ...args) => app.render(...args) };",
  "export const normalizePath = s => s, arrayBufferToBase64 = null, base64ToArrayBuffer = null;",
].join("\n"));
const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "obsidian" ? { url: mock, shortCircuit: true } : next(id, ctx);
  },
});
const { TFile } = await import(mock);
const { mountBase, openBase } = await import("../obsidian/bases.js").finally(() => hooks.deregister());
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  const doc = {
    createElement() {
      return {
        ownerDocument: doc, children: [],
        append(child) { this.children.push(child); child.parent = this; },
        remove() { this.parent.children = this.parent.children.filter(item => item !== this); },
        replaceChildren(...children) { this.children = children; },
        querySelector(selector) {
          assert.equal(selector, ".internal-embed.bases-embed");
          return this.embed;
        },
      };
    },
  };
  const parent = doc.createElement();
  const node = { type: "file", file: "项目.base", subpath: "#本周任务" };
  const file = new TFile("资料/项目.base");
  const openFile = t.mock.fn(async () => {});
  const app = {
    vault: { getFileByPath: path => path === file.path ? file : null },
    metadataCache: { getFirstLinkpathDest: t.mock.fn(() => file) },
    workspace: { getLeaf: type => { assert.equal(type, "tab"); return { openFile }; } },
    render: t.mock.fn(async (source, el, path, component) => {
      assert.ok(component.loaded);
      el.embed = { getAttribute: attr => attr === "src" ? source.slice(3, -2) : null };
    }),
  };
  const view = {
    app,
    document: {
      source: { path: "画布/规划.canvas" },
      fileFor(ref) {
        if (ref !== node.file) throw new Error("库内未找到指定文件");
        return file;
      },
    },
    addChild(component) { component.load(); return component; },
    removeChild: t.mock.fn(component => component.unload()),
  };
  const error = () => {
    const message = parent.children[0].children[0];
    assert.equal(message.className, "rc-base-message");
    return message.textContent;
  };
  return { parent, node, file, app, view, openFile, error };
}

test("使用完整库内路径和独立组件嵌入，选择与坐标变化无须重挂，卸载幂等", async t => {
  const { parent, app, view, node, file, openFile } = setup(t);
  const mounted = mountBase(view, parent, node);
  assert.equal(typeof mounted.destroy, "function");
  await settle();
  assert.deepEqual(app.metadataCache.getFirstLinkpathDest.mock.calls[0].arguments,
    [file.path, view.document.source.path]);
  const [link, root, source, component] = app.render.mock.calls[0].arguments;
  assert.equal(link, "![[资料/项目.base#本周任务]]");
  assert.equal(source, view.document.source.path);
  assert.equal(root, parent.children[0]);
  assert.equal(root.className, "rc-base-render");
  assert.ok(root.embed);
  Object.assign(node, { x: 20, y: 40, selected: true });
  await openBase(view, node);
  assert.equal(app.render.mock.callCount(), 1);
  assert.deepEqual(openFile.mock.calls[0].arguments, [file, { active: true, eState: { subpath: "#本周任务" } }]);
  mounted.destroy();
  mounted.destroy();
  assert.equal(view.removeChild.mock.callCount(), 1);
  assert.equal(component.loaded, false);
  assert.equal(parent.children.length, 0);
});

test("未命名画布和空白 Bases 交给原生默认表格，无额外 YAML 写入", async t => {
  const { parent, app, view, node, file, openFile } = setup(t);
  view.document.source = null;
  delete node.subpath;
  file.stat = { size: 0 };
  const mounted = mountBase(view, parent, node);
  await settle();
  const [link, , source] = app.render.mock.calls[0].arguments;
  assert.equal(link, "![[资料/项目.base]]");
  assert.equal(source, "");
  await openBase(view, node);
  assert.deepEqual(openFile.mock.calls[0].arguments, [file, { active: true }]);
  mounted.destroy();
});

test("嵌入前拦截伪造视图、别名、Markdown 注入和不安全文件名", async t => {
  const { parent, node, file, app, view, openFile, error } = setup(t);
  const bad = ["视图", "#", "#  ", "#视图|别名", "#A]] ![[另一个.base", "#A\n![[另一个.base]]",
    "#A\rB", "#表格\\", "#<iframe>", "#A\u2028B", {}, 1];
  for (const subpath of bad) {
    const target = { ...node, subpath };
    const mounted = mountBase(view, parent, target);
    assert.match(error(), /视图|嵌入/);
    mounted.destroy();
    await assert.rejects(openBase(view, target));
  }
  for (const name of ["附件]]![[项目.base", ".obsidian/private.base", "../他库.base",
    "app://其他.base", "目录/伪造#视图.base", "双链|别名.base"]) {
    node.file = file.path = name;
    const mounted = mountBase(view, parent, node);
    assert.match(error(), /无法打开/);
    mounted.destroy();
    await assert.rejects(openBase(view, node));
  }
  assert.equal(app.render.mock.callCount(), 0);
  assert.equal(openFile.mock.callCount(), 0);
});

test("禁止外部文件、其他库的对象和错误解析到同名文件的链接", async t => {
  for (const invalidate of [
    ({ file }) => { file.getRealPath = () => "outside"; },
    ({ file }) => { file.vault = {}; },
    ({ file }) => { file.extension = "md"; },
    ({ app, file }) => { app.vault.getFileByPath = () => new TFile(file.path); },
    ({ app, file }) => { app.metadataCache.getFirstLinkpathDest = () => new TFile(file.path); },
    ({ app }) => { app.metadataCache.getFirstLinkpathDest = () => null; },
  ]) {
    const state = setup(t);
    const { parent, node, view, app, error, openFile } = state;
    invalidate(state);
    const mounted = mountBase(view, parent, node);
    assert.match(error(), /当前库|不一致/);
    await assert.rejects(openBase(view, node));
    assert.equal(app.render.mock.callCount(), 0);
    assert.equal(openFile.mock.callCount(), 0);
    mounted.destroy();
  }
});

test("核心插件未启用或宿主仅生成普通链接时，显示中文提示并清理组件", async t => {
  const { parent, node, app, view, error } = setup(t);
  app.embedRegistry = { isExtensionRegistered: () => false };
  const disabled = mountBase(view, parent, node);
  assert.match(error(), /启用 Bases/);
  assert.equal(app.render.mock.callCount(), 0);
  disabled.destroy();
  delete app.embedRegistry;
  app.render = async () => {};
  const fallback = mountBase(view, parent, node);
  await settle();
  assert.match(error(), /启用 Bases/);
  assert.equal(view.removeChild.mock.callCount(), 1);
  fallback.destroy();
  assert.equal(view.removeChild.mock.callCount(), 1);
});

test("卸载后迟到的加载异常不能覆盖新节点，加载中替换目标会释放旧实例", async t => {
  const { parent, node, file, view, app, error } = setup(t);
  const first = Promise.withResolvers();
  app.render.mock.mockImplementationOnce(() => first.promise);
  const previous = mountBase(view, parent, node);
  previous.destroy();
  const current = mountBase(view, parent, node);
  first.reject(new Error("旧视图加载失败"));
  await settle();
  assert.equal(parent.children.length, 1);
  assert.ok(parent.children[0].embed);
  current.destroy();
  const pending = mountBase(view, parent, node);
  app.vault.getFileByPath = () => new TFile(file.path);
  await settle();
  assert.match(error(), /移动或替换/);
  assert.equal(view.removeChild.mock.callCount(), 3);
  pending.destroy();
});
