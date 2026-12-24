import { normalizePreferences } from "../web/preferences.js";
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
 * 注册 Morz 原生设置 Schema（带分组、条件禁用、高级区与完整 en/zh 双语）。
 */
export function defineMorzSettings(ctx) {
  if (typeof ctx?.settings?.defineSchema !== "function") return;
  const t = (key, en, zh) => tr(ctx, key, en, zh);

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
      min: 1,
      max: 30,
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
      label: t("settings.gridVisible", "Show dot grid", "显示背景网格"),
      type: "boolean",
    },
    {
      key: "gridSize",
      group: canvasGroup,
      label: t("settings.gridSize", "Grid spacing (px)", "网格间距（px）"),
      type: "number",
      min: 8,
      max: 80,
    },
    {
      key: "zoomStep",
      group: canvasGroup,
      label: t("settings.zoomStep", "Zoom step (%)", "缩放步进（%）"),
      type: "number",
      min: 10,
      max: 50,
    },
    {
      key: "wheelMode",
      group: canvasGroup,
      label: t("settings.wheelMode", "Mouse wheel behavior", "鼠标滚轮行为"),
      type: "select",
      options: [
        ["auto", t("settings.wheel.auto", "Auto (pan trackpad / zoom wheel)", "自动识别（触控板平移 / 滚轮缩放）")],
        ["pan", t("settings.wheel.pan", "Pan canvas (Ctrl/Cmd to zoom)", "滚动平移画布（按 Ctrl/Cmd 缩放）")],
        ["zoom", t("settings.wheel.zoom", "Zoom canvas (Shift to pan)", "滚动缩放画布（按 Shift 平移）")],
      ],
    },

    {
      key: "snapObjects",
      group: snapGroup,
      label: t("settings.snapObjects", "Smart object alignment guides", "对象智能对齐辅助线"),
      type: "boolean",
    },
    {
      key: "snapGrid",
      group: snapGroup,
      label: t("settings.snapGrid", "Snap to grid", "吸附到网格"),
      type: "boolean",
    },
    {
      key: "snapGap",
      group: snapGroup,
      label: t("settings.snapGap", "Equal-spacing snapping", "等距分布吸附"),
      type: "boolean",
      advanced: true,
    },
    {
      key: "snapThreshold",
      group: snapGroup,
      label: t("settings.snapThreshold", "Snap threshold (px)", "吸附灵敏度（px）"),
      type: "number",
      min: 2,
      max: 20,
      advanced: true,
    },

    {
      key: "arrangeGap",
      group: layoutGroup,
      label: t("settings.arrangeGap", "Arrange spacing (px)", "排列默认间距（px）"),
      type: "number",
      min: 8,
      max: 120,
    },
    {
      key: "arrangeColumns",
      group: layoutGroup,
      label: t("settings.arrangeColumns", "Default grid columns", "网格排列默认列数"),
      type: "number",
      min: 1,
      max: 12,
    },
    {
      key: "groupPadding",
      group: layoutGroup,
      label: t("settings.groupPadding", "Group inner padding (px)", "分组内边距（px）"),
      type: "number",
      min: 12,
      max: 80,
      advanced: true,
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
        "Choose whether rubber-band marquee requires enclosing nodes completely or touching any part of them.",
        "控制拖动框选时是需要完全包围节点，还是局部触碰即可选中。"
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
      help: t("settings.mindmapMode.help", "Shortcuts (Tab/Enter/Space/Alt+Arrows/Mod+/) work globally even when MindMap mode is off.", "即使关闭脑图模式，Tab / Enter / Space / Alt+方向键 / Mod+/ 脑图快捷键仍保持全局直通。"),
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
      min: 20,
      max: 240,
      advanced: true,
    },
    {
      key: "mindmapVerticalGap",
      group: mindmapGroup,
      label: t("settings.mindmapVGap", "Vertical spacing (px)", "脑图垂直间距（px）"),
      type: "number",
      min: 10,
      max: 160,
      advanced: true,
    },
    {
      key: "mindmapNodeWidth",
      group: mindmapGroup,
      label: t("settings.mindmapWidth", "Default node width (px)", "新脑图节点默认宽度（px）"),
      type: "number",
      min: 120,
      max: 600,
      advanced: true,
    },
    {
      key: "mindmapNodeHeight",
      group: mindmapGroup,
      label: t("settings.mindmapHeight", "Default node height (px)", "新脑图节点默认高度（px）"),
      type: "number",
      min: 44,
      max: 320,
      advanced: true,
    },
  ]);
}

export async function loadMorzPreferences(ctx) {
  try {
    const raw = await ctx?.settings?.get?.();
    return normalizePreferences(raw ?? {});
  } catch {
    return normalizePreferences({});
  }
}
