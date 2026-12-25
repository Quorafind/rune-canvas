import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { defaults, normalizePreferences } from "../web/preferences.js";

// 模拟 Obsidian 的窗口控件。配置归一化与设置页均使用生产模块。
class Control {
  constructor(type) {
    this.type = type;
    const classes = new Set();
    const classList = {
      add: (...xs) => xs.forEach((x) => classes.add(x)),
      has: (x) => classes.has(x),
    };
    this.selectEl = { classList };
    this.inputEl = {
      style: {}, value: "", classList,
      setAttribute(name, value) { this[name] = value; },
      blur() { this.blurred = true; },
    };
  }
  setValue(value) { this.value = this.inputEl.value = value; return this; }
  setDisabled(value) { this.disabled = value; return this; }
  setButtonText(value) { this.label = value; return this; }
  addOptions(value) { this.options = value; return this; }
  onClick(callback) { this.click = callback; return this; }
  onChange(callback) { this.change = callback; return this; }
}

class Setting {
  constructor(parent) { parent.rows.push(this); }
  setName(name) { this.name = name; return this; }
  setDesc(desc) { this.desc = desc; return this; }
  setHeading() { this.heading = true; return this; }
  create(kind, fn) { fn(this.control = new Control(kind)); return this; }
  addText(fn) { return this.create("number", fn); }
  addTextArea(fn) { return this.create("textarea", fn); }
  addToggle(fn) { return this.create("toggle", fn); }
  addDropdown(fn) { return this.create("dropdown", fn); }
  addButton(fn) { return this.create("button", fn); }
}

const stub = "data:text/javascript," + encodeURIComponent(`
  ${Control}
  export ${Setting}
  export class PluginSettingTab {
    constructor(app, plugin) {
      this.plugin = plugin;
      this.containerEl = { rows: [], empty() { this.rows.length = 0; } };
    }
  }
  export const notices = [];
  export class Notice { constructor(message) { notices.push(message); } }
`);
const { notices } = await import(stub);
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "obsidian") return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});
const { installSettings } = await import("../obsidian/settings.js").finally(() => loader.deregister());

function create(preferences = {}) {
  const writes = [];
  const plugin = {
    app: {},
    preferences: { ...defaults, ...preferences },
    addSettingTab(tab) { this.tab = tab; },
    async updatePreferences(patch) {
      writes.push(patch);
      this.preferences = { ...this.preferences, ...patch };
    },
  };
  installSettings(plugin);
  const { tab } = plugin;
  tab.display();
  const rows = tab.containerEl.rows;
  const control = (name) => rows.find((row) => row.name === name).control;
  const input = async (name, value) => {
    const field = control(name).inputEl;
    field.value = String(value);
    await field.onchange();
    return field.value;
  };
  return { tab, rows, control, input, plugin, writes };
}

test("现代设置搜索与旧版渲染提供同样的控件，显示时不写入配置", () => {
  const { tab, rows, writes } = create({ gridSize: 500, newFormat: "excalidraw.md" });
  const modern = { rows: [] };
  const keys = [];
  for (const entry of tab.getSettingDefinitions()) {
    for (const def of entry.items ?? [entry]) {
      if (def.id) keys.push(def.id);
      assert.equal(def.render(new Setting(modern).setName(def.name).setDesc(def.desc)), undefined);
    }
  }
  assert.equal(rows.filter((row) => row.heading).length, 6);
  assert.equal(new Set(keys).size, 46);
  assert(keys.includes("gridStyle"));
  assert(keys.includes("wheelMode"));
  assert(keys.includes("wheelSpeed"));
  assert(keys.includes("resizeMode"));
  assert(keys.includes("newNoteLocation"));
  assert(keys.includes("deleteGroupContents"));
  assert(keys.includes("dropArrangeMode"));
  assert(keys.includes("dropGroupMode"));
  assert(keys.includes("dropAutoLink"));
  assert(!keys.includes("confirmDiscard"));
  assert.equal(modern.rows.find((row) => row.name === "默认用 Rune Canvas 打开 .canvas 文件").control.value, false);
  assert.equal(modern.rows.find((row) => row.name === "关闭画布时自动保存").control.value, true);
  assert.deepEqual(modern.rows.map((row) => row.name), rows.filter((row) => !row.heading).map((row) => row.name));
  assert.match(modern.rows[0].desc, /临时设置优先/);
  assert.equal(modern.rows.find((row) => row.name === "网格间距").control.value, "160");
  assert.equal(modern.rows.find((row) => row.name === "背景纹理样式").control.value, "dots");
  assert.equal(modern.rows.find((row) => row.name === "默认画布格式").control.value, "excalidraw.md");
  const themeCtrl = modern.rows.find((row) => row.name === "默认配色主题").control;
  assert.equal(themeCtrl.selectEl.classList.has("rc-settings-select"), true, "下拉控件应挂载限宽类名防止挤压左侧标签");
  assert.ok(Object.values(themeCtrl.options).every((label) => label.length <= 16), "配色下拉选项文案应保持精炼");
  assert.equal(modern.rows.find((row) => row.name === "框选节点方式").control.value, "contain");
  assert.equal(modern.rows.find((row) => row.name === "卡片缩放手柄方式").control.value, "all");
  assert.match(modern.rows.find((row) => row.name === "保存方式").desc, /未命名.*恢复.*冲突.*录音/);
  tab.display();
  assert.equal(rows.length, 53);
  assert.equal(writes.length, 0);
});

test("只有空闲保存启用等待时间，切换选项只写入变动字段", async () => {
  const { control, writes } = create();
  const mode = control("保存方式"), delay = control("自动保存等待时间");
  assert.equal(mode.value, "idle");
  assert.equal(delay.disabled, false);
  await mode.change("manual");
  assert.equal(delay.disabled, true);
  await mode.change("idle");
  assert.equal(delay.disabled, false);
  await mode.change("blur");
  assert.equal(delay.disabled, true);
  assert.equal(control("背景纹理样式").disabled, false);
  await control("显示网格").change(false);
  assert.equal(control("背景纹理样式").disabled, true);
  assert.equal(control("吸附到网格").value, true);
  await control("排列顺序").change("reverse");
  await control("关闭画布时自动保存").change(false);
  await control("默认用 Rune Canvas 打开 .canvas 文件").change(true);
  assert.deepEqual(writes, [
    { saveMode: "manual" },
    { saveMode: "idle" },
    { saveMode: "blur" },
    { gridVisible: false },
    { order: "reverse" },
    { saveOnClose: false },
    { openCanvasByDefault: true },
  ]);
});

test("数字字段按共享边界取整，清空或无效输入不会改动已有设置", async () => {
  const { input, control, writes } = create({ saveMode: "idle" });
  for (const [key, label] of [
    ["gridSize", "网格间距"], ["guideTolerance", "对齐容差"], ["gap", "对象间距"],
    ["padding", "组内边距"], ["columns", "布局列数"], ["saveDelay", "自动保存等待时间"],
  ]) {
    for (const value of [-12, 7.6, 2048]) {
      const expected = normalizePreferences({ [key]: value })[key];
      assert.equal(await input(label, value), String(expected));
      assert.deepEqual(writes.at(-1), { [key]: expected });
    }
  }
  assert.equal(await input("布局列数", ""), "100");
  assert.equal(await input("布局列数", "NaN"), "100");
  const field = control("布局列数").inputEl;
  field.value = "3";
  field.onkeydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(field.value, "100");
  assert.equal(field.blurred, true);
  assert.equal(writes.length, 18);
});

test("快速调整后恢复默认值按顺序执行，保留草稿保护与非设置字段", async () => {
  const { control, writes, plugin } = create({ gridSnap: false, gap: 300, confirmDiscard: true, other: "keep" });
  const first = control("保存方式").change("manual");
  const second = control("自动调整组框").change(false);
  const reset = control("画布默认设置").click();
  await Promise.all([first, second, reset]);
  assert.equal(writes.length, 3);
  assert.equal(Object.hasOwn(writes[2], "confirmDiscard"), false);
  assert.deepEqual(plugin.preferences, { ...defaults, confirmDiscard: true, other: "keep" });
  assert.equal(control("对象间距").value, "24");
  assert.equal(control("保存方式").value, "idle");
  assert.equal(control("自动保存等待时间").value, "2");
  assert.equal(control("自动保存等待时间").disabled, false);
});

test("保存失败给出反馈并恢复原值，后续操作仍可保存", async () => {
  const { control, plugin, writes } = create();
  const save = plugin.updatePreferences;
  plugin.updatePreferences = async () => { throw new Error("拒绝写入"); };
  await control("保存方式").change("manual");
  assert.match(notices.at(-1), /拒绝写入/);
  assert.equal(control("保存方式").value, "idle");
  plugin.updatePreferences = save;
  await control("显示网格").change(false);
  assert.deepEqual(writes, [{ gridVisible: false }]);
});

test("新建笔记存放位置与批量拖入设置联动正确", async () => {
  const { control, input, writes } = create();
  const loc = control("新建笔记存放位置");
  const folder = control("新建笔记指定文件夹");
  const sub = control("当前画布下的子文件夹名");

  assert.equal(loc.value, "obsidian-default");
  assert.equal(folder.disabled, true);
  assert.equal(sub.disabled, true);

  await loc.change("custom-folder");
  assert.equal(folder.disabled, false);
  assert.equal(sub.disabled, true);
  assert.equal(await input("新建笔记指定文件夹", "/Notes\\Cards/"), "Notes/Cards");

  await loc.change("canvas-subfolder");
  assert.equal(folder.disabled, true);
  assert.equal(sub.disabled, false);
  assert.equal(await input("当前画布下的子文件夹名", "{canvas}/notes"), "{canvas}/notes");

  assert.equal(control("删除分组时一并删除组内内容").value, true);
  assert.equal(control("批量拖入默认排列").value, "grid");
  assert.equal(control("批量拖入自动分组").value, "folder");
  assert.equal(control("批量拖入自动按双链连接").value, true);
  await control("删除分组时一并删除组内内容").change(false);
  await control("批量拖入默认排列").change("flow-down");
  await control("批量拖入自动分组").change("always");
  await control("批量拖入自动按双链连接").change(false);

  assert.deepEqual(writes, [
    { newNoteLocation: "custom-folder" },
    { newNoteFolder: "Notes/Cards" },
    { newNoteLocation: "canvas-subfolder" },
    { newNoteSubfolder: "{canvas}/notes" },
    { deleteGroupContents: false },
    { dropArrangeMode: "flow-down" },
    { dropGroupMode: "always" },
    { dropAutoLink: false },
  ]);
});
