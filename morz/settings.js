import { PREFERENCE_RANGES, normalizePreferences } from "../web/preferences.js";
import { THEMES } from "../web/themes.js";
import { tr } from "./context.js";

const THEME_EN_NAMES = {
  default: "Default (Follow host)",
  parchment: "Warm Parchment",
  morandi: "Morandi Mist",
  nord: "Nord Frost",
  blueprint: "Blueprint",
  botanical: "Botanical Matcha",
  sakura: "Sakura Snow",
  minimal: "Minimal Ink",
};

/**
 * 兼容旧版 Morz 配置里曾漂移的键名，平滑迁移到 web/preferences.js 的真实键名。
 */
function migrateLegacyMorzPreferences(raw) {
  if (!raw || typeof raw !== "object") return {};
  const next = { ...raw };
  const aliases = [
    ["snapGrid", "gridSnap"],
    ["snapThreshold", "guideTolerance"],
    ["arrangeGap", "gap"],
    ["arrangeColumns", "columns"],
    ["groupPadding", "padding"],
  ];
  for (const [legacy, canonical] of aliases) {
    if (next[canonical] === undefined && next[legacy] !== undefined) {
      next[canonical] = next[legacy];
    }
  }
  return next;
}

/**
 * 注册 Morz 原生设置 Schema（键名与数值范围严格单一真源对齐 web/preferences.js）。
 */
export function defineMorzSettings(ctx) {
  if (typeof ctx?.settings?.defineSchema !== "function") return;
  const t = (key, en, zh) => tr(ctx, key, en, zh);
  const [saveDelayMin, saveDelayMax] = PREFERENCE_RANGES.saveDelay;
  const [gridMin, gridMax] = PREFERENCE_RANGES.gridSize;
  const [tolMin, tolMax] = PREFERENCE_RANGES.guideTolerance;
  const [gapMin, gapMax] = PREFERENCE_RANGES.gap;
  const [colMin, colMax] = PREFERENCE_RANGES.columns;
  const [padMin, padMax] = PREFERENCE_RANGES.padding;
  const [mmHGapMin, mmHGapMax] = PREFERENCE_RANGES.mindmapHorizontalGap;
  const [mmVGapMin, mmVGapMax] = PREFERENCE_RANGES.mindmapVerticalGap;
  const [mmWMin, mmWMax] = PREFERENCE_RANGES.mindmapNodeWidth;
  const [mmHMin, mmHMax] = PREFERENCE_RANGES.mindmapNodeHeight;

  const generalGroup = t("settings.group.general", "Files & Saving", "新建与保存");
  const canvasGroup = t("settings.group.canvas", "Grid & Zoom", "网格与缩放");
  const snapGroup = t("settings.group.snap", "Guides & Snapping", "辅助线与吸附");
  const layoutGroup = t("settings.group.layout", "Arrange & Grouping", "排列与分组");
  const enhanceGroup = t("settings.group.enhance", "Cards & Connections", "卡片与连线增强");
  const mindmapGroup = t("settings.group.mindmap", "MindMap Mode", "脑图模式");

  ctx.settings.defineSchema([
    {
      key: "newFormat",
      group: generalGroup,
      label: t("settings.newFormat", "Default new canvas format", "默认新建格式"),
      type: "select",
      options: [
        ["canvas", t("settings.format.canvas", "JSON Canvas (.canvas)", "JSON Canvas (.canvas)")],
        ["excalidraw.md", t("settings.format.excalidrawMd", "Excalidraw Markdown (.excalidraw.md)", "Excalidraw Markdown (.excalidraw.md)")],
        ["excalidraw", t("settings.format.excalidraw", "Excalidraw JSON (.excalidraw)", "Excalidraw JSON (.excalidraw)")],
      ],
      help: t("settings.newFormat.help", "Format used when creating a new board.", "新建画布默认采用的文档格式。"),
    },
    {
      key: "saveMode",
      group: generalGroup,
      label: t("settings.saveMode", "Auto-save strategy", "自动保存策略"),
      type: "select",
      options: [
        ["manual", t("settings.saveMode.manual", "Manual only", "仅手动保存")],
        ["idle", t("settings.saveMode.idle", "After idle delay", "停笔延迟自动保存")],
        ["blur", t("settings.saveMode.blur", "When leaving view", "离开标签页自动保存")],
      ],
    },
    {
      key: "saveDelay",
      group: generalGroup,
      label: t("settings.saveDelay", "Idle auto-save delay (seconds)", "停笔自动保存延迟（秒）"),
      type: "number",
      min: saveDelayMin,
      max: saveDelayMax,
      disabledWhen: { key: "saveMode", notEquals: "idle" },
    },
    {
      key: "saveOnClose",
      group: generalGroup,
      label: t("settings.saveOnClose", "Auto-save on close", "关闭视图时自动保存"),
      type: "boolean",
      help: t("settings.saveOnClose.help", "Automatically write changes back to saved vault files when closing a canvas tab.", "关闭已落盘的画布标签页时自动保存更改。"),
    },

    {
      key: "colorTheme",
      group: canvasGroup,
      label: t("settings.colorTheme", "Default color theme", "默认配色主题"),
      type: "select",
      options: THEMES.map((theme) => [
        theme.id,
        t(`settings.theme.${theme.id}`, THEME_EN_NAMES[theme.id] || theme.name, `${theme.name}（${theme.desc}）`),
      ]),
      help: t(
        "settings.colorTheme.help",
        "Applies to canvases without a per-board theme override. Individual boards can override via Quick Settings without modifying JSON Canvas 1–6 color values.",
        "适用于未单独指定配色主题的画布。单张画布可在快捷设置中保存专属主题，且不改写源文件 1–6 号预设色值。"
      ),
    },
    {
      key: "gridVisible",
      group: canvasGroup,
      label: t("settings.gridVisible", "Show background grid", "显示背景网格"),
      type: "boolean",
    },
    {
      key: "gridStyle",
      group: canvasGroup,
      label: t("settings.gridStyle", "Background pattern", "背景纹理样式"),
      type: "select",
      options: [
        ["dots", t("settings.gridStyle.dots", "Soft dots (default)", "柔和点阵（默认）")],
        ["lines", t("settings.gridStyle.lines", "Fine grid lines", "方格细线")],
        ["blueprint", t("settings.gridStyle.blueprint", "Blueprint major/minor grid", "双级工程方格")],
        ["cross", t("settings.gridStyle.cross", "Crosshair ticks", "十字准星")],
        ["ruled", t("settings.gridStyle.ruled", "Ruled horizontal lines", "横线信纸")],
      ],
      disabledWhen: { key: "gridVisible", equals: false },
      help: t(
        "settings.gridStyle.help",
        "Choose the canvas background pattern aligned with grid spacing and snapping.",
        "选择画布背景的参考纹理样式（与网格间距及网格吸附坐标严格对齐）。"
      ),
    },
    {
      key: "gridSnap",
      group: canvasGroup,
      label: t("settings.gridSnap", "Snap to grid", "吸附到网格"),
      type: "boolean",
    },
    {
      key: "gridSize",
      group: canvasGroup,
      label: t("settings.gridSize", "Grid spacing (px)", "网格间距（px）"),
      type: "number",
      min: gridMin,
      max: gridMax,
    },
    {
      key: "zoomToPointer",
      group: canvasGroup,
      label: t("settings.zoomToPointer", "Zoom toward pointer", "围绕指针缩放"),
      type: "boolean",
      help: t("settings.zoomToPointer.help", "When disabled, zooming stays centered on the viewport.", "关闭后以画布视口中心为缩放中心。"),
    },
    {
      key: "wheelMode",
      group: canvasGroup,
      label: t("settings.wheelMode", "Mouse wheel behavior", "鼠标滚轮行为"),
      type: "select",
      options: [
        ["pan", t("settings.wheel.pan", "Scroll vertically (Ctrl/Cmd zoom · Shift horizontal)", "上下滚动平移（Ctrl/Cmd 缩放 · Shift 左右滚动）")],
        ["zoom", t("settings.wheel.zoom", "Zoom directly (Shift horizontal · Alt vertical)", "滚轮直接缩放（Shift 左右滚动 · Alt 上下滚动）")],
        ["auto", t("settings.wheel.auto", "Auto device (trackpad pan / mouse wheel zoom)", "自动区分设备（触控板双指平移 / 鼠标滚轮缩放）")],
      ],
    },
    {
      key: "wheelSpeed",
      group: canvasGroup,
      label: t("settings.wheelSpeed", "Wheel sensitivity (%)", "滚轮灵敏度（%）"),
      type: "number",
      min: 40,
      max: 250,
      help: t("settings.wheelSpeed.help", "Adjust pan and zoom speed for mouse wheel (40% to 250%, default 100%).", "调整鼠标滚轮平移与缩放的速度比例（40% 至 250%，默认 100%）。"),
    },

    {
      key: "smartGuides",
      group: snapGroup,
      label: t("settings.smartGuides", "Show smart alignment guides", "显示智能对齐辅助线"),
      type: "boolean",
    },
    {
      key: "snapObjects",
      group: snapGroup,
      label: t("settings.snapObjects", "Snap to other objects", "吸附到其他对象"),
      type: "boolean",
    },
    {
      key: "guideTolerance",
      group: snapGroup,
      label: t("settings.guideTolerance", "Alignment tolerance (px)", "对齐容差（px）"),
      type: "number",
      min: tolMin,
      max: tolMax,
      advanced: true,
    },
    {
      key: "snapPorts",
      group: snapGroup,
      label: t("settings.snapPorts", "Snap wires to ports", "连线吸附到连接点"),
      type: "boolean",
    },

    {
      key: "order",
      group: layoutGroup,
      label: t("settings.order", "Arrange order", "排列顺序"),
      type: "select",
      options: [
        ["visual", t("settings.order.visual", "Visual position", "按位置")],
        ["layer", t("settings.order.layer", "Layer order", "按图层")],
        ["reverse", t("settings.order.reverse", "Reverse", "反向")],
      ],
    },
    {
      key: "gap",
      group: layoutGroup,
      label: t("settings.gap", "Arrange spacing (px)", "排列默认间距（px）"),
      type: "number",
      min: gapMin,
      max: gapMax,
    },
    {
      key: "columns",
      group: layoutGroup,
      label: t("settings.columns", "Default grid columns (0 = auto)", "网格排列默认列数（0 为自动）"),
      type: "number",
      min: colMin,
      max: colMax,
    },
    {
      key: "fit",
      group: layoutGroup,
      label: t("settings.fit", "Auto-fit group bounds", "排列后自动调整组框"),
      type: "boolean",
    },
    {
      key: "padding",
      group: layoutGroup,
      label: t("settings.padding", "Group inner padding (px)", "分组内边距（px）"),
      type: "number",
      min: padMin,
      max: padMax,
      advanced: true,
    },
    {
      key: "deleteGroupContents",
      group: layoutGroup,
      label: t("settings.deleteGroupContents", "Delete group contents with group", "删除分组时一并删除组内内容"),
      type: "boolean",
      help: t(
        "settings.deleteGroupContents.help",
        "Enabled by default (standard whiteboard behavior): deleting a group also removes cards, nested groups, and ink inside it. Use Ungroup (Ctrl+Shift+G) to keep contents.",
        "默认开启（与主流白板一致）：选中分组删除时连同组内卡片、子分组与笔迹一并删除。关闭后仅删除分组外框；仅拆框保留内容可使用 Ctrl+Shift+G。"
      ),
    },
    {
      key: "dropArrangeMode",
      group: layoutGroup,
      label: t("settings.dropArrangeMode", "Default layout on batch drop", "批量拖入默认排列"),
      type: "select",
      options: [
        ["none", t("settings.dropArrange.none", "Default flow", "默认流式摆放")],
        ["grid", t("settings.dropArrange.grid", "Grid", "网格排列")],
        ["masonry", t("settings.dropArrange.masonry", "Masonry", "瀑布流")],
        ["flow-right", t("settings.dropArrange.flowRight", "Flow right", "向右流程")],
        ["flow-down", t("settings.dropArrange.flowDown", "Flow down", "向下流程")],
        ["row", t("settings.dropArrange.row", "Single row", "横向单排")],
        ["column", t("settings.dropArrange.column", "Single column", "纵向单列")],
      ],
    },
    {
      key: "dropGroupMode",
      group: layoutGroup,
      label: t("settings.dropGroupMode", "Auto-group on batch drop", "批量拖入自动分组"),
      type: "select",
      options: [
        ["none", t("settings.dropGroup.none", "Never", "不自动分组")],
        ["folder", t("settings.dropGroup.folder", "Folders only", "仅拖入文件夹时自动分组")],
        ["always", t("settings.dropGroup.always", "Always on batch drop", "批量拖入时始终自动分组")],
      ],
    },
    {
      key: "dropAutoLink",
      group: layoutGroup,
      label: t("settings.dropAutoLink", "Auto-link wikilinks on drop", "批量拖入自动按双链连接"),
      type: "boolean",
      help: t(
        "settings.dropAutoLink.help",
        "Automatically connect wikilinks among dropped and existing notes and optimize layout to prevent edge-card overlaps.",
        "若拖入的笔记之间或与画布已有笔记存在双链，自动建立连线并优化布局，避免连线穿过卡片或卡片压在连线上。"
      ),
    },

    {
      key: "marqueeMode",
      group: enhanceGroup,
      label: t("settings.marqueeMode", "Marquee selection mode", "框选节点方式"),
      type: "select",
      options: [
        ["contain", t("settings.marquee.contain", "Fully enclosed (default)", "全包围选中（默认）")],
        ["intersect", t("settings.marquee.intersect", "Touch / intersect", "局部触碰即选中")],
        ["direction", t("settings.marquee.direction", "Smart direction (L→R enclose, R→L intersect)", "智能方向（左→右全包围，右→左局部）")],
      ],
      help: t(
        "settings.marqueeMode.help",
        "Hold Alt while dragging a marquee box to temporarily invert enclosed vs. intersect selection.",
        "控制拖动框选时的选中判定策略；框选途中按住 Alt 可临时反转「全包围 ↔ 触碰相交」。"
      ),
    },
    {
      key: "resizeMode",
      group: enhanceGroup,
      label: t("settings.resizeMode", "Card resize handles", "卡片缩放手柄方式"),
      type: "select",
      options: [
        ["all", t("settings.resizeMode.all", "All four edges & corners", "四边与四角自由缩放")],
        ["corner", t("settings.resizeMode.corner", "Bottom-right corner only", "仅右下角手柄")],
      ],
      help: t(
        "settings.resizeMode.help",
        "Choose whether cards can be resized from all edges and corners or only the bottom-right handle.",
        "选择允许从四边与四角全方向拖拽调整大小，或仅固定右下角手柄拖拽。"
      ),
    },
    {
      key: "highlightConnected",
      group: enhanceGroup,
      label: t("settings.highlightConnected", "Highlight connected edges on selection", "选中节点高亮关联连线"),
      type: "boolean",
      help: t("settings.highlightConnected.help", "Emphasize directly connected edges and neighbors while dimming unrelated edges.", "选中卡片时高亮直连连线与邻居，并柔化其余非关联连线。"),
    },
    {
      key: "autoResizeNodes",
      group: enhanceGroup,
      label: t("settings.autoResizeNodes", "Auto-resize card height while editing", "编辑卡片时自动适应高度"),
      type: "boolean",
      help: t("settings.autoResizeNodes.help", "Automatically grow or shrink text cards and push neighboring cards aside.", "输入文本时自动贴合高度并推开相邻重叠卡片。"),
    },
    {
      key: "compactEdgeLabels",
      group: enhanceGroup,
      label: t("settings.compactEdgeLabels", "Compact long edge labels when unselected", "未选中时省略长连线标签"),
      type: "boolean",
    },
    {
      key: "editEnterMode",
      group: enhanceGroup,
      label: t("settings.editEnterMode", "Enter key behavior while editing cards", "编辑卡片时的 Enter 键行为"),
      type: "select",
      options: [
        ["newline", t("settings.enterMode.newline", "Enter for newline, Ctrl/Cmd+Enter or Esc to finish", "Enter 换行，Ctrl/Cmd+Enter 或 Esc 结束")],
        ["mindmap-finish", t("settings.enterMode.mindmap", "Enter to finish in MindMap mode only, Shift+Enter for newline", "仅脑图模式 Enter 结束，Shift+Enter 换行")],
        ["finish", t("settings.enterMode.finish", "Always Enter to finish, Shift+Enter for newline", "始终 Enter 结束，Shift+Enter 换行")],
      ],
      help: t(
        "settings.editEnterMode.help",
        "Customize whether pressing Enter commits card edits (recommended for fast MindMap workflows).",
        "可自定义 Enter 结束编辑、Shift+Enter 换行（推荐脑图高频使用场景）。"
      ),
    },
    {
      key: "edgeStyleMenuJson",
      group: enhanceGroup,
      label: t("settings.edgeStyleMenuJson", "Custom edge style menu JSON (Canvas Style Menu)", "自定义连线样式菜单 JSON（兼容 Canvas Style Menu）"),
      type: "text",
      advanced: true,
      help: t(
        "settings.edgeStyleMenuJson.help",
        "Optional JSON matching Obsidian Canvas Style Menu (menuItems/subMenuItems with cat:'edge'). Leave empty to use built-in presets.",
        "可选填兼容 Canvas Style Menu 的 menuItems/subMenuItems JSON（cat:'edge'），留空使用内置预设。"
      ),
    },

    {
      key: "mindmapMode",
      group: mindmapGroup,
      label: t("settings.mindmapMode", "Enable MindMap mode by default", "默认开启脑图模式"),
      type: "boolean",
      help: t(
        "settings.mindmapMode.help",
        "In MindMap mode, Enter adds sibling/child nodes, Mod+Shift+Arrows add directional children, and dragging a parent carries its subtree. In free canvas mode, Enter edits cards and Mod+Shift+Arrows align selection.",
        "开启后：Enter 建兄弟/根节点建子节点、Ctrl/Cmd+Shift+方向键定向建子节点、拖动父节点默认携带子树；自由画布模式下 Enter 始终编辑，Ctrl/Cmd+Shift+方向键始终贴边对齐。"
      ),
    },
    {
      key: "mindmapDirection",
      group: mindmapGroup,
      label: t("settings.mindmapDirection", "Default layout direction", "默认脑图布局方向"),
      type: "select",
      options: [
        ["LR", t("settings.mmDir.LR", "Left → Right (LR)", "向右展开 (LR)")],
        ["RL", t("settings.mmDir.RL", "Right → Left (RL)", "向左展开 (RL)")],
        ["BI", t("settings.mmDir.BI", "Balanced Bilateral (BI)", "左右双向均衡 (BI)")],
        ["TB", t("settings.mmDir.TB", "Top → Bottom (TB)", "向下展开 (TB)")],
        ["BT", t("settings.mmDir.BT", "Bottom → Top (BT)", "向上展开 (BT)")],
      ],
    },
    {
      key: "mindmapAutoLayout",
      group: mindmapGroup,
      label: t("settings.mindmapAutoLayout", "Auto-layout on structure edits", "节点增删时自动整理脑图布局"),
      type: "boolean",
    },
    {
      key: "mindmapInheritColor",
      group: mindmapGroup,
      label: t("settings.mindmapInheritColor", "Inherit branch colors", "新分支自动继承主题色"),
      type: "boolean",
    },
    {
      key: "mindmapHorizontalGap",
      group: mindmapGroup,
      label: t("settings.mindmapHGap", "Horizontal spacing (px)", "脑图水平间距（px）"),
      type: "number",
      min: mmHGapMin,
      max: mmHGapMax,
      advanced: true,
    },
    {
      key: "mindmapVerticalGap",
      group: mindmapGroup,
      label: t("settings.mindmapVGap", "Vertical spacing (px)", "脑图垂直间距（px）"),
      type: "number",
      min: mmVGapMin,
      max: mmVGapMax,
      advanced: true,
    },
    {
      key: "mindmapNodeWidth",
      group: mindmapGroup,
      label: t("settings.mindmapWidth", "Default node width (px)", "新脑图节点默认宽度（px）"),
      type: "number",
      min: mmWMin,
      max: mmWMax,
      advanced: true,
    },
    {
      key: "mindmapNodeHeight",
      group: mindmapGroup,
      label: t("settings.mindmapHeight", "Default node height (px)", "新脑图节点默认高度（px）"),
      type: "number",
      min: mmHMin,
      max: mmHMax,
      advanced: true,
    },
  ]);
}

export async function loadMorzPreferences(ctx) {
  try {
    const raw = await ctx?.settings?.get?.();
    return normalizePreferences(migrateLegacyMorzPreferences(raw ?? {}));
  } catch {
    return normalizePreferences({});
  }
}
