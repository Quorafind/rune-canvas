import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { defaults } from "../web/preferences.js";
import { mount } from "../web/studio.js";
import { createCore } from "../web/core.js";

class MockElement {
  constructor(doc, tag = "div") {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.textContent = "";
    this.value = "";
    this.className = "";
    const classes = new Set();
    this.classList = {
      add: (...xs) => xs.forEach((x) => classes.add(x)),
      remove: (...xs) => xs.forEach((x) => classes.delete(x)),
      toggle: (x, on) => {
        if (on === undefined) classes.has(x) ? classes.delete(x) : classes.add(x);
        else if (on) classes.add(x);
        else classes.delete(x);
      },
      contains: (x) => classes.has(x),
    };
    this.rows = [];
  }
  appendChild(node) {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  empty() {
    this.children.length = 0;
    this.rows.length = 0;
  }
  setText(text) {
    this.textContent = String(text);
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return this.attrs[k];
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  findAll(pred, out = []) {
    if (pred(this)) out.push(this);
    for (const child of this.children) child.findAll?.(pred, out);
    return out;
  }
  find(pred) {
    return this.findAll(pred)[0] ?? null;
  }
}

function createMockDoc() {
  const doc = {
    activeElement: null,
    body: null,
    createElement(tag) {
      return new MockElement(doc, tag);
    },
  };
  doc.body = new MockElement(doc, "body");
  return doc;
}

class MockControl {
  constructor(kind, doc) {
    this.kind = kind;
    this.disabled = false;
    this.value = undefined;
    this.options = null;
    this.selectEl = new MockElement(doc, "select");
    this.inputEl = new MockElement(doc, "input");
  }
  setValue(v) {
    this.value = v;
    this.inputEl.value = String(v);
    return this;
  }
  setDisabled(v) {
    this.disabled = Boolean(v);
    return this;
  }
  addOptions(opts) {
    this.options = { ...opts };
    return this;
  }
  onChange(fn) {
    this.change = fn;
    return this;
  }
}

class MockSetting {
  constructor(parent) {
    this.parent = parent;
    this.name = "";
    this.desc = "";
    this.control = null;
    parent.rows.push(this);
  }
  setName(name) {
    this.name = name;
    return this;
  }
  setDesc(desc) {
    this.desc = desc;
    return this;
  }
  create(kind, fn) {
    this.control = new MockControl(kind, this.parent.ownerDocument);
    fn(this.control);
    return this;
  }
  addToggle(fn) { return this.create("toggle", fn); }
  addDropdown(fn) { return this.create("dropdown", fn); }
  addText(fn) { return this.create("number", fn); }
}

const stubSource = `
  export class Modal {
    constructor(app) {
      this.app = app;
      this.doc = app.doc;
      this.modalEl = this.doc.createElement("div");
      this.titleEl = this.doc.createElement("div");
      this.contentEl = this.doc.createElement("div");
      this.opened = false;
    }
    open() {
      this.opened = true;
      this.onOpen();
    }
    close() {
      if (!this.opened) return;
      this.opened = false;
      this.onClose();
    }
    onOpen() {}
    onClose() {}
  }
`;

const stubUrl = "data:text/javascript," + encodeURIComponent(`
  ${MockElement}
  ${MockControl}
  export class Setting extends ${MockSetting} {}
  ${stubSource}
`);

const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "obsidian") return { url: stubUrl, shortCircuit: true };
    return next(specifier, context);
  },
});

const { openQuickSettingsModal } = await import("../obsidian/quick-settings-modal.js").finally(() =>
  loader.deregister()
);

function findRow(modal, name) {
  for (const panel of modal.tabPanels.values()) {
    const hit = panel.rows.find((row) => row.name === name);
    if (hit) return hit;
  }
  return null;
}

test("Obsidian 原生快捷设置 Modal 支持 5 大分 Tab、原生 Setting 控件、主题切换与单键补丁", () => {
  const doc = createMockDoc();
  const events = [];
  let closedCount = 0;

  const handle = openQuickSettingsModal(
    { doc },
    {
      preferences: { ...defaults, gridSize: 24, saveMode: "idle", saveDelay: 5 },
      themeMeta: { themeId: "default", boardTheme: null },
      nested: false,
      isDark: () => false,
      change: (patch) => events.push({ type: "change", patch }),
      boardTheme: (theme) => events.push({ type: "theme", theme }),
      reset: () => events.push({ type: "reset" }),
      openGlobalSettings: () => events.push({ type: "global" }),
      onClose: () => { closedCount++; },
    }
  );
  const { modal } = handle;
  assert.equal(modal.opened, true);
  assert.equal(modal.modalEl.classList.contains("rc-qs-modal"), true);
  assert.equal(modal.titleEl.textContent, "画布快捷设置");
  assert.equal(modal.tabButtons.size, 5);

  // 1) Tab 切换与键盘方向键导航
  assert.equal(modal.tabPanels.get("appearance").hidden, false);
  assert.equal(modal.tabPanels.get("interaction").hidden, true);
  modal.tabButtons.get("mindmap").onclick();
  assert.equal(modal.activeTab, "mindmap");
  assert.equal(modal.tabPanels.get("mindmap").hidden, false);
  assert.equal(modal.tabPanels.get("appearance").hidden, true);
  const tabBar = modal.contentEl.find((el) => el.className === "rc-qs-modal-tabs");
  tabBar.onkeydown({ key: "ArrowRight", preventDefault() {} });
  assert.equal(modal.activeTab, "saving");

  // 2) 主题卡片切换与「跟随全局」按钮
  modal.selectTab("appearance");
  const nordCard = modal.contentEl.find((el) => el.dataset.action === "settings-theme-nord");
  assert.ok(nordCard);
  nordCard.onclick();
  assert.deepEqual(events.at(-1), { type: "theme", theme: "nord" });
  assert.equal(modal.themeBadgeEl.textContent, "当前画布专属");
  assert.equal(modal.themeFollowBtn.hidden, false);
  modal.themeFollowBtn.onclick();
  assert.deepEqual(events.at(-1), { type: "theme", theme: "follow" });
  assert.equal(modal.themeBadgeEl.textContent, "跟随全局默认");
  assert.equal(modal.themeFollowBtn.hidden, true);

  // 3) 开关、下拉与数字边界归一化，联动禁用状态
  const gridVisible = findRow(modal, "显示网格").control;
  const gridStyle = findRow(modal, "背景纹理").control;
  assert.equal(gridStyle.disabled, false);
  gridVisible.change(false);
  assert.equal(gridStyle.disabled, true);
  assert.deepEqual(events.at(-1), { type: "change", patch: { gridVisible: false } });

  const gridSize = findRow(modal, "网格间距").control;
  gridSize.inputEl.value = "999";
  gridSize.inputEl.onchange();
  assert.equal(gridSize.value, "160");
  assert.deepEqual(events.at(-1), { type: "change", patch: { gridSize: 160 } });
  const prevLen = events.length;
  gridSize.inputEl.value = "";
  gridSize.inputEl.onblur();
  assert.equal(gridSize.value, "160");
  assert.equal(events.length, prevLen, "清空输入应恢复当前有效值而不提交补丁");

  // 4) 自动保存联动摘要与禁用态
  const autoSave = findRow(modal, "自动保存").control;
  const saveDelay = findRow(modal, "保存间隔（秒）").control;
  assert.match(modal.summaryEl.textContent, /5 秒.*关闭时保存/);
  autoSave.change(false);
  assert.equal(saveDelay.disabled, true);
  assert.deepEqual(events.at(-1), { type: "change", patch: { saveMode: "manual" } });
  assert.match(modal.summaryEl.textContent, /手动保存/);

  // 5) 外部 sync 刷新控件，但保留聚焦输入框草稿
  gridSize.inputEl.focus();
  gridSize.inputEl.value = "33";
  handle.update({ ...defaults, gridVisible: true, gridSize: 40, saveMode: "idle", saveDelay: 10 });
  assert.equal(gridStyle.disabled, false);
  assert.equal(gridSize.inputEl.value, "33", "聚焦中的数字草稿不应被外部刷新覆盖");
  assert.match(modal.summaryEl.textContent, /10 秒/);
  gridSize.inputEl.blur();

  // 6) 恢复默认值与打开全局设置（先关闭弹窗再触发全局回调）
  const resetBtn = modal.contentEl.find((el) => el.dataset.action === "settings-reset");
  resetBtn.onclick();
  assert.deepEqual(events.at(-1), { type: "reset" });

  const globalBtn = modal.contentEl.find((el) => el.dataset.action === "settings-global");
  globalBtn.onclick();
  assert.equal(modal.opened, false);
  assert.equal(closedCount, 1);
  assert.deepEqual(events.at(-1), { type: "global" });

  // 重复 close 保持幂等
  handle.close();
  assert.equal(closedCount, 1);
});

test("嵌套子画布在原生快捷设置 Modal 中禁用自动保存与关闭时保存并展示提示", () => {
  const doc = createMockDoc();
  const handle = openQuickSettingsModal(
    { doc },
    {
      preferences: { ...defaults, saveMode: "idle", saveOnClose: true },
      nested: true,
    }
  );
  const { modal } = handle;
  assert.equal(findRow(modal, "自动保存").control.disabled, true);
  assert.equal(findRow(modal, "自动保存").control.value, false);
  assert.equal(findRow(modal, "保存间隔（秒）").control.disabled, true);
  assert.equal(findRow(modal, "关闭时自动保存").control.disabled, true);
  assert.equal(findRow(modal, "关闭时自动保存").control.value, false);
  assert.match(modal.summaryEl.textContent, /子画布仅支持手动保存/);
  handle.close();
});

test("studio 集成：注入 host.openQuickSettings 后点击齿轮走 Obsidian Modal，且切换文档与销毁自动关闭", async () => {
  const core = await createCore();
  class StudioEl {
    childNodes = [];
    style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    dataset = {};
    attrs = {};
    value = "";
    hidden = false;
    classList = (() => {
      const set = new Set();
      return {
        add(...xs) { for (const x of xs) set.add(x); },
        remove(...xs) { for (const x of xs) set.delete(x); },
        toggle(x, on) { if (on === undefined) set.has(x) ? set.delete(x) : set.add(x); else if (on) set.add(x); else set.delete(x); },
        contains(x) { return set.has(x); },
      };
    })();
    listeners = {};
    constructor(doc, nodeName) { this.ownerDocument = doc; this.nodeName = nodeName; }
    get firstElementChild() { return this.childNodes[0] || null; }
    get nextElementSibling() { const l = this.parentNode?.childNodes; return l?.[l.indexOf(this) + 1] || null; }
    get lastChild() { return this.childNodes.at(-1); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k]; }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return k in this.attrs; }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    remove() { if (!this.parentNode) return; const l = this.parentNode.childNodes; l.splice(l.indexOf(this), 1); this.parentNode = null; }
    appendChild(n) { return this.insertBefore(n, null); }
    insertBefore(n, ref) {
      if (typeof n === "string") n = this.ownerDocument.createTextNode(n);
      if (n === ref) return n;
      n.remove(); n.parentNode = this;
      if (ref === null) this.childNodes.push(n);
      else this.childNodes.splice(this.childNodes.indexOf(ref), 0, n);
      return n;
    }
    replaceChildren(...nodes) { while (this.lastChild) this.lastChild.remove(); this.append(...nodes); }
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); }
    contains(node) { return this === node || this.childNodes.some((c) => c.contains?.(node)); }
    focus() { this.ownerDocument.activeElement = this; }
    blur() { this.ownerDocument.activeElement = null; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800 }; }
    find(pred) {
      if (pred(this)) return this;
      for (const c of this.childNodes) {
        const hit = c.find?.(pred);
        if (hit) return hit;
      }
      return null;
    }
  }
  const win = {
    performance, ResizeObserver: class { observe() {} disconnect() {} }, AbortController,
    setTimeout, clearTimeout, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {},
  };
  const doc = {
    addEventListener() {}, removeEventListener() {}, defaultView: win,
    createElement: (n) => new StudioEl(doc, n),
    createElementNS: (_, n) => new StudioEl(doc, n),
    createDocumentFragment: () => new StudioEl(doc, "fragment"),
    createTextNode: () => new StudioEl(doc, "text"),
  };
  const root = Object.assign(new StudioEl(doc, "root"), { clientWidth: 1200, clientHeight: 800 });
  const modalDoc = createMockDoc();
  const openedHandles = [];
  const studio = mount(root, {
    openSettings() {},
    openQuickSettings(session) {
      const h = openQuickSettingsModal({ doc: modalDoc }, session);
      openedHandles.push(h);
      return h;
    },
  }, core);
  try {
    const gear = root.find((el) => el.dataset?.action === "settings");
    const builtInPanel = root.find((el) => String(el.className || "").includes("rc-quick-settings"));
    assert.ok(gear && builtInPanel);

    // 点击右上角齿轮：打开 Obsidian 原生 Modal，不展开内置窄浮条
    gear.onclick();
    assert.equal(openedHandles.length, 1);
    assert.equal(openedHandles[0].modal.opened, true);
    assert.equal(builtInPanel.hidden, true);
    assert.equal(gear.getAttribute("aria-expanded"), "true");

    // 在 Modal 内改动网格间距并验证 studio 偏好已更新
    const gridSize = findRow(openedHandles[0].modal, "网格间距").control;
    gridSize.inputEl.value = "48";
    gridSize.inputEl.onchange();
    assert.equal(studio.preferences().gridSize, 48);

    // 切换文档时自动关闭 Modal
    studio.load({ nodes: [], edges: [] }, "新画布", "canvas");
    assert.equal(openedHandles[0].modal.opened, false);
    assert.equal(gear.getAttribute("aria-expanded"), "false");

    // 通过 action('settings') 再次打开，销毁 studio 时自动关闭
    await studio.action("settings");
    assert.equal(openedHandles.length, 2);
    assert.equal(openedHandles[1].modal.opened, true);
    studio.destroy();
    assert.equal(openedHandles[1].modal.opened, false);
  } finally {
    studio.destroy();
    core.dispose();
  }
});
