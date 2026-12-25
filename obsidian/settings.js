import { Notice, PluginSettingTab, Setting } from "obsidian";
import { defaults, normalizePreferences } from "../web/preferences.js";
import { formatDefaultEdgeMenuJson, parseCanvasStyleMenuConfig } from "../web/edge-style-menu.js";
import { THEMES } from "../web/themes.js";
import { attachFolderSuggest } from "./path-suggest.js";

const themeOptions = Object.fromEntries(THEMES.map((t) => [
  t.id,
  t.id === "default" ? `${t.name}（跟随当前外观）` : t.name,
]));

// 同一组定义同时供新版 Obsidian 的设置搜索和旧版设置页使用。
const sections = [
  ["新建与保存", [
    ["openCanvasByDefault", "默认用 Rune Canvas 打开 .canvas 文件", "开启后，从文件列表、双链或快速切换器打开 .canvas 文件时自动使用 Rune Canvas；仍可通过面板或标签菜单切换回 Obsidian 原生白板。"],
    ["newFormat", "默认画布格式", "用于新建画布。已打开的文件保留原格式。", {
      canvas: "JSON Canvas (.canvas)",
      "excalidraw.md": "Excalidraw Markdown (.excalidraw.md)",
      excalidraw: "Excalidraw JSON (.excalidraw)",
    }],
    ["saveMode", "保存方式", "默认手动保存。未命名的画布、恢复的草稿、存在冲突或正在录音的画布不会自动写入。", {
      manual: "手动保存", idle: "停止编辑后自动保存", blur: "离开画布时自动保存",
    }],
    ["saveDelay", "自动保存等待时间", "停止编辑后等待 2 至 120 秒再保存。", [2, 120]],
    ["saveOnClose", "关闭画布时自动保存", "关闭画布标签页前自动保存已有文件的修改。未命名画布、恢复的草稿、存在冲突或正在录音时仍保留恢复草稿。"],
    ["newNoteLocation", "新建笔记存放位置", "在画布中新建 Markdown 笔记或将文本卡片转为笔记文件时的默认保存目录。", {
      "obsidian-default": "跟随 Obsidian 默认位置",
      "canvas-folder": "当前画布所在文件夹",
      "canvas-subfolder": "当前画布下的子文件夹",
      "custom-folder": "库内指定固定文件夹",
    }],
    ["newNoteFolder", "新建笔记指定文件夹", "填写库内相对路径（留空表示库根目录）。仅在存放位置设为「库内指定固定文件夹」时启用。", {
      type: "folder", placeholder: "例如：Notes/Canvas",
    }],
    ["newNoteSubfolder", "当前画布下的子文件夹名", "支持用 {canvas} 代表当前画布同名子文件夹。仅在存放位置设为「当前画布下的子文件夹」时启用。", {
      type: "text", placeholder: "cards 或 {canvas}",
    }],
  ]],
  ["网格与缩放", [
    ["colorTheme", "默认配色主题", "适用于未单独指定配色主题的画布。单张画布可在快捷设置中保存专属主题，且不改写源文件 1–6 号预设色值。", themeOptions],
    ["gridVisible", "显示网格", "隐藏网格后仍可单独启用吸附。"],
    ["gridStyle", "背景纹理样式", "选择画布背景的参考纹理样式（与网格间距及网格吸附坐标严格对齐）。", {
      dots: "柔和点阵（默认）",
      lines: "方格细线",
      blueprint: "双级工程方格",
      cross: "十字准星",
      ruled: "横线信纸",
    }],
    ["gridSnap", "吸附到网格", "移动或调整卡片大小时对齐网格。"],
    ["gridSize", "网格间距", "4 至 160 个画布像素。", [4, 160]],
    ["zoomToPointer", "围绕指针缩放", "关闭后以画布视口中心为缩放中心。"],
    ["wheelMode", "鼠标滚轮行为", "控制滚轮默认用于上下滚动画布或直接缩放（无论哪种模式，按住 Ctrl/Cmd + 滚轮均可缩放，按住 Shift + 滚轮均可左右滚动）。", {
      pan: "上下滚动平移（Ctrl/Cmd 缩放 · Shift 左右滚动）",
      zoom: "滚轮直接缩放（Shift 左右滚动 · Alt 上下滚动）",
      auto: "自动区分设备（触控板双指平移 / 鼠标滚轮缩放）",
    }],
    ["wheelSpeed", "滚轮灵敏度", "调整鼠标滚轮平移与缩放的速度比例（40% 至 250%，默认 100%）。", [40, 250]],
  ]],
  ["辅助线与吸附", [
    ["smartGuides", "显示智能辅助线", "拖动卡片时显示边缘和中心对齐线。"],
    ["snapObjects", "吸附到其他对象", "靠近相邻对象时自动对齐。"],
    ["guideTolerance", "对齐容差", "2 至 24 个屏幕像素。数值越大，越容易触发对齐。", [2, 24]],
    ["snapPorts", "吸附到连接点", "拖动连线端点时自动靠近卡片上的连接点。"],
  ]],
  ["排列与分组", [
    ["order", "排列顺序", "选择自动布局时使用的顺序。", {
      visual: "按位置", layer: "按图层", reverse: "反向",
    }],
    ["gap", "对象间距", "排列对象时保留 0 至 512 个画布像素。", [0, 512]],
    ["columns", "布局列数", "用于网格和瀑布流。0 表示自动，最多 100 列。", [0, 100]],
    ["fit", "自动调整组框", "排列组内对象后，让组框适配内容。"],
    ["padding", "组内边距", "组框与内容之间保留 0 至 512 个画布像素。", [0, 512]],
    ["deleteGroupContents", "删除分组时一并删除组内内容", "默认开启（与主流白板一致）：选中分组删除时连同组内卡片、子分组与笔迹一并删除。关闭后仅删除分组外框；若只需拆框保留内容也可使用 Ctrl+Shift+G。"],
    ["dropArrangeMode", "批量拖入默认排列", "一次性拖入多个文件或文件夹时的默认排版方式（开启双链自动连接且存在双链时自动优化为防遮挡有向布局）。", {
      none: "默认流式摆放",
      grid: "网格排列",
      masonry: "瀑布流",
      "flow-right": "向右流程",
      "flow-down": "向下流程",
      row: "横向单排",
      column: "纵向单列",
    }],
    ["dropGroupMode", "批量拖入自动分组", "批量拖入文件后是否自动用分组框包裹（拖入文件夹时自动以文件夹命名）。", {
      none: "不自动分组",
      folder: "仅拖入文件夹时自动分组",
      always: "批量拖入时始终自动分组",
    }],
    ["dropAutoLink", "批量拖入自动按双链连接", "若拖入的笔记之间或与画布已有笔记存在双链，自动建立连线并优化布局，避免连线穿过卡片或卡片压在连线上。"],
  ]],
  ["脑图模式", [
    ["mindmapMode", "默认启用脑图模式", "开启后：Enter 建兄弟/根节点建子节点、Ctrl/Cmd+Shift+方向键定向建子节点、拖动父节点默认携带子树；自由画布模式下 Enter 始终编辑，Ctrl/Cmd+Shift+方向键始终贴边对齐。"],
    ["mindmapDirection", "脑图生长方向", "设置按 Tab 创建子节点与一键整理时的树布局方向。", {
      LR: "向右逻辑图 (LR)", RL: "向左逻辑图 (RL)", BI: "双向平衡脑图 (BI)", TB: "向下组织图 (TB)", BT: "向上树 (BT)",
    }],
    ["mindmapAutoLayout", "增删与折叠时自动整理树布局", "新建子节点、兄弟节点、删除或折叠子树时自动重新排版整棵脑图。"],
    ["mindmapInheritColor", "分支自动继承配色", "子节点自动继承父节点色，根节点新建一级分支自动轮换配色。"],
    ["mindmapHorizontalGap", "脑图水平间距", "父子节点水平间距（40 至 480 画布像素）。", [40, 480]],
    ["mindmapVerticalGap", "脑图垂直间距", "兄弟节点垂直间距（12 至 240 画布像素）。", [12, 240]],
    ["mindmapNodeWidth", "脑图默认节点宽度", "脑图模式下新建节点的默认宽度（120 至 640 画布像素）。", [120, 640]],
    ["mindmapNodeHeight", "脑图默认节点高度", "脑图模式下新建节点的默认高度（48 至 420 画布像素）。", [48, 420]],
  ]],
  ["卡片与连线增强", [
    ["marqueeMode", "框选节点方式", "控制在画布空白处拖动拉框时的选中判定策略；框选途中按住 Alt 可临时反转「全包围 ↔ 触碰相交」。", {
      contain: "全包围选中（默认）",
      intersect: "局部触碰即选中",
      direction: "智能方向（左→右全包围，右→左局部）",
    }],
    ["resizeMode", "卡片缩放手柄方式", "选择允许从四边与四角全方向拖拽调整大小，或仅固定右下角手柄拖拽。", {
      all: "四边与四角自由缩放",
      corner: "仅右下角手柄",
    }],
    ["highlightConnected", "选中节点高亮关联连线", "选中卡片时高亮直连连线与相邻卡片，并柔化其余非关联连线。"],
    ["autoResizeNodes", "编辑卡片时自动适应高度", "在文本卡片内输入或增删行时自动调整高度并推开相邻重叠卡片。"],
    ["compactEdgeLabels", "未选中时省略长连线标签", "超过 14 字的连线标签默认折叠显示，点击选中后完整展开。"],
    ["editEnterMode", "编辑卡片时的 Enter 键行为", "可自定义 Enter 结束编辑、Shift+Enter 换行（推荐脑图高频使用场景）。", {
      newline: "Enter 换行，Ctrl/Cmd+Enter 或 Esc 结束",
      "mindmap-finish": "仅脑图模式 Enter 结束，Shift+Enter 换行",
      finish: "始终 Enter 结束，Shift+Enter 换行",
    }],
    ["pasteViaObsidianEditor", "粘贴附件尝试触发 Obsidian 编辑器粘贴流程", "在画布空白处粘贴图片等附件时，先派发 editor-paste 供 ImageConverter 等插件压缩与重命名；未拦截时自动回退内置导入。"],
    ["syncCanvasStyleMenu", "自动同步 Canvas Style Menu 连线样式配置", "开启后自动读取本库已安装的 canvas-style-menu 插件中 cat 为 edge 的连线菜单与 CSS 类配置；自定义 JSON 非空时以自定义为准。"],
    ["edgeStyleMenuJson", "自定义连线样式配置（Canvas Style Menu JSON）", "兼容 Canvas Style Menu 的 menuItems / subMenuItems JSON（cat: \"edge\"），留空则自动跟随插件或使用内置预设。", "textarea"],
  ]],
];

class CanvasSettings extends PluginSettingTab {
  constructor(plugin) {
    super(plugin.app, plugin);
    this.plugin = plugin;
    this.controls = new Map();
    this.cleanups = [];
    this.writes = Promise.resolve();
  }

  values() {
    return normalizePreferences(this.plugin.preferences);
  }

  syncDisabled(values) {
    this.controls.get("saveDelay")?.setDisabled(values.saveMode !== "idle");
    this.controls.get("gridStyle")?.setDisabled(!values.gridVisible);
    this.controls.get("newNoteFolder")?.setDisabled(values.newNoteLocation !== "custom-folder");
    this.controls.get("newNoteSubfolder")?.setDisabled(values.newNoteLocation !== "canvas-subfolder");
  }

  // 只传变动字段，按交互顺序提交；恢复默认值也不触碰未保存保护等其他选项。
  commit(patch) {
    const apply = async () => {
      try {
        await this.plugin.updatePreferences(patch);
      } catch (error) {
        new Notice("画布设置保存失败，" + (error?.message ?? String(error)));
      }
      const values = this.values();
      for (const key of Object.keys(patch)) {
        this.controls.get(key)?.setValue(typeof values[key] === "number" ? String(values[key]) : values[key]);
      }
      this.syncDisabled(values);
    };
    this.writes = this.writes.then(apply, apply);
    return this.writes;
  }

  renderField(setting, [key, name, , options]) {
    const values = this.values();
    const save = (value) => this.commit({ [key]: value });
    if (Array.isArray(options)) {
      const [min, max] = options;
      setting.addText((control) => {
        const input = control.inputEl;
        input.type = "number";
        input.min = String(min);
        input.max = String(max);
        input.step = "1";
        input.inputMode = "numeric";
        input.setAttribute("aria-label", name);
        input.classList?.add("rc-settings-number");
        control.setValue(String(values[key]));
        if (key === "saveDelay") control.setDisabled(values.saveMode !== "idle");
        this.controls.set(key, control);
        // 等用户完成输入再归一化，避免将 120 之类的数字逐位提交。
        input.onchange = () => {
          const n = Number(input.value);
          if (!input.value.trim() || !Number.isFinite(n)) {
            control.setValue(String(this.values()[key]));
            return;
          }
          const value = Math.min(max, Math.max(min, Math.round(n)));
          control.setValue(String(value));
          return save(value);
        };
        input.onkeydown = (event) => {
          if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") control.setValue(String(this.values()[key]));
          input.blur();
        };
      });
    } else if (options === "textarea") {
      setting.settingEl?.classList?.add?.("rc-setting-item-textarea");
      setting.addButton?.((button) => {
        button.setButtonText("载入默认模板").onClick(() => {
          const tpl = formatDefaultEdgeMenuJson();
          this.controls.get(key)?.setValue(tpl);
          return save(tpl);
        });
      });
      const setup = (control) => {
        const input = control.inputEl;
        input.rows = 6;
        input.spellcheck = false;
        input.placeholder = "留空使用自动同步/内置预设；可粘贴 Canvas Style Menu 的 menuItems/subMenuItems JSON";
        input.setAttribute?.("aria-label", name);
        input.classList?.add?.("rc-settings-json");
        control.setValue(String(values[key] ?? ""));
        this.controls.set(key, control);
        input.onchange = () => {
          const text = String(input.value ?? "");
          if (text.trim() && !parseCanvasStyleMenuConfig(text)) {
            new Notice("连线样式 JSON 无效，或缺少 cat: \"edge\" 的 menuItems，未保存。");
            control.setValue(String(this.values()[key] ?? ""));
            return;
          }
          return save(text);
        };
      };
      if (typeof setting.addTextArea === "function") setting.addTextArea(setup);
      else setting.addText(setup);
    } else if (options && typeof options === "object" && (options.type === "folder" || options.type === "text")) {
      setting.addText((control) => {
        const input = control.inputEl;
        input.type = "text";
        input.placeholder = options.placeholder || "";
        input.setAttribute?.("aria-label", name);
        input.classList?.add?.("rc-settings-text");
        control.setValue(String(values[key] ?? ""));
        if (key === "newNoteFolder") control.setDisabled(values.newNoteLocation !== "custom-folder");
        if (key === "newNoteSubfolder") control.setDisabled(values.newNoteLocation !== "canvas-subfolder");
        this.controls.set(key, control);
        const commitValue = (raw) => {
          const normalized = normalizePreferences({ [key]: raw })[key];
          control.setValue(normalized);
          return save(normalized);
        };
        input.onchange = () => commitValue(input.value);
        input.onkeydown = (event) => {
          if (event.isComposing || event.defaultPrevented || !["Enter", "Escape"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") control.setValue(String(this.values()[key] ?? ""));
          input.blur();
        };
        if (options.type === "folder" && input?.ownerDocument) {
          this.cleanups.push(attachFolderSuggest(input, this.plugin.app, { onCommit: commitValue }));
        }
      });
    } else if (options) {
      setting.addDropdown((control) => {
        control.selectEl?.classList?.add?.("rc-settings-select");
        this.controls.set(key, control);
        control.addOptions(options).setValue(values[key]).onChange(save);
        if (key === "gridStyle") control.setDisabled(!values.gridVisible);
      });
    } else {
      setting.addToggle((control) => {
        this.controls.set(key, control);
        control.setValue(values[key]).onChange(save);
      });
    }
  }

  getSettingDefinitions() {
    return [
      {
        name: "画布默认设置",
        desc: "适用于本库的 Rune Canvas 画布。当前画板的临时设置优先。",
        render: (row) => {
          row.addButton((button) => button.setButtonText("恢复默认值").onClick(() => {
            const patch = {};
            for (const [, fields] of sections) {
              for (const [key] of fields) patch[key] = defaults[key];
            }
            return this.commit(patch);
          }));
        },
      },
      ...sections.map(([heading, fields]) => ({
        type: "group", heading,
        items: fields.map((field) => ({
          id: field[0], name: field[1], desc: field[2],
          render: (row) => this.renderField(row, field),
        })),
      })),
    ];
  }

  // 1.13 之前的版本通过 display() 构建界面。
  display() {
    while (this.cleanups.length) this.cleanups.pop()();
    this.containerEl.empty();
    this.controls.clear();
    const render = (item) => {
      item.render(new Setting(this.containerEl).setName(item.name).setDesc(item.desc));
    };
    for (const entry of this.getSettingDefinitions()) {
      if (entry.type === "group") {
        new Setting(this.containerEl).setName(entry.heading).setHeading();
        entry.items.forEach(render);
      } else render(entry);
    }
  }
}

export function installSettings(plugin) {
  plugin.addSettingTab(new CanvasSettings(plugin));
}
