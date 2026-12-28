import { Modal, Setting } from "obsidian";
import { defaults, normalizePreferences } from "../web/preferences.js";
import { THEMES, normalizeTheme } from "../web/themes.js";

const TABS = [
  { id: "appearance", label: "外观与网格" },
  { id: "interaction", label: "视图与交互" },
  { id: "guides", label: "对齐与连线" },
  { id: "mindmap", label: "脑图模式" },
  { id: "saving", label: "保存" },
];

function saveSummary(prefs, nested = false) {
  if (nested) return "子画布仅支持手动保存（Ctrl+S）";
  const base = prefs.saveMode === "idle"
    ? `停止编辑 ${prefs.saveDelay} 秒后保存`
    : prefs.saveMode === "blur"
      ? "切换标签或分栏时保存"
      : "手动保存";
  return prefs.saveOnClose ? `${base} · 关闭时保存` : base;
}

function append(parent, cls, text = null, tag = "div") {
  const el = parent.ownerDocument.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  parent.appendChild(el);
  return el;
}

export class CanvasQuickSettingsModal extends Modal {
  constructor(app, session = {}) {
    super(app);
    this.session = session;
    this.nested = Boolean(session.nested);
    this.prefs = normalizePreferences(session.preferences ?? defaults);
    this.themeMeta = session.themeMeta ?? { themeId: this.prefs.colorTheme, boardTheme: null };
    this.activeTab = "appearance";
    this.controls = new Map();
    this.themeCards = new Map();
    this.tabButtons = new Map();
    this.tabPanels = new Map();
    this.summaryEl = null;
    this.themeBadgeEl = null;
    this.themeFollowBtn = null;
    this.closed = false;
    this.notifiedClose = false;
  }

  isDarkMode() {
    if (typeof this.session?.isDark === "function") return Boolean(this.session.isDark());
    const body = this.contentEl?.ownerDocument?.body;
    return Boolean(body?.classList?.contains?.("theme-dark"));
  }

  publish(key, rawValue) {
    if (this.closed) return;
    if (key === "autoSave") {
      const mode = rawValue ? "idle" : "manual";
      if (this.prefs.saveMode === mode) return;
      this.prefs = { ...this.prefs, saveMode: mode };
      this.syncDisabled();
      this.syncSummary();
      this.session.change?.({ saveMode: mode });
      return;
    }
    const previous = this.prefs[key];
    const next = normalizePreferences({ ...this.prefs, [key]: rawValue })[key];
    this.prefs = { ...this.prefs, [key]: next };
    this.syncControlValue(key);
    this.syncDisabled();
    if (key === "saveDelay" || key === "saveOnClose") this.syncSummary();
    if (previous === next) return;
    this.session.change?.({ [key]: next });
  }

  syncControlValue(key) {
    const entry = this.controls.get(key);
    if (!entry) return;
    const { kind, control } = entry;
    if (key === "autoSave") {
      control.setValue(this.nested ? false : this.prefs.saveMode !== "manual");
      return;
    }
    if (key === "saveOnClose" && this.nested) {
      control.setValue(false);
      return;
    }
    const value = this.prefs[key];
    if (kind === "number") {
      const input = control.inputEl;
      if (input && input === input.ownerDocument?.activeElement) return;
      control.setValue(String(value));
    } else {
      control.setValue(value);
    }
  }

  syncDisabled() {
    this.controls.get("gridStyle")?.control.setDisabled(!this.prefs.gridVisible);
    this.controls.get("autoSave")?.control.setDisabled(this.nested);
    this.controls.get("saveDelay")?.control.setDisabled(this.nested || this.prefs.saveMode !== "idle");
    this.controls.get("saveOnClose")?.control.setDisabled(this.nested);
  }

  syncSummary() {
    if (this.summaryEl) {
      this.summaryEl.textContent = saveSummary(this.prefs, this.nested);
    }
  }

  syncThemeCards(themeMeta = this.themeMeta) {
    const rawTheme = themeMeta?.themeId ?? this.prefs.colorTheme;
    const currentThemeId = normalizeTheme(rawTheme);
    const boardTheme = typeof themeMeta?.boardTheme === "string"
      ? normalizeTheme(themeMeta.boardTheme)
      : null;
    this.themeMeta = { themeId: currentThemeId, boardTheme };
    const dark = this.isDarkMode();
    if (this.themeBadgeEl) {
      this.themeBadgeEl.textContent = boardTheme ? "当前画布专属" : "跟随全局默认";
    }
    if (this.themeFollowBtn) {
      this.themeFollowBtn.hidden = !boardTheme;
    }
    for (const theme of THEMES) {
      const card = this.themeCards.get(theme.id);
      if (!card) continue;
      const tokens = dark ? theme.dark : theme.light;
      card.el.setAttribute("aria-pressed", String(theme.id === currentThemeId));
      if (card.preview.style) {
        card.preview.style.backgroundColor = tokens.paper;
        card.preview.style.borderColor = tokens.line;
      }
      if (card.cardBar.style) {
        card.cardBar.style.backgroundColor = tokens.card;
        card.cardBar.style.borderColor = tokens.line;
      }
      if (card.accentDot.style) {
        card.accentDot.style.backgroundColor = tokens.accent;
      }
    }
  }

  sync(preferences = this.prefs, themeMeta = null) {
    if (this.closed) return;
    this.prefs = normalizePreferences(preferences);
    for (const key of this.controls.keys()) {
      this.syncControlValue(key);
    }
    this.syncDisabled();
    this.syncSummary();
    if (themeMeta) {
      this.syncThemeCards(themeMeta);
    } else if (!this.themeMeta?.boardTheme) {
      this.syncThemeCards({ themeId: this.prefs.colorTheme, boardTheme: null });
    }
  }

  selectTab(tabId) {
    if (!this.tabPanels.has(tabId)) return;
    this.activeTab = tabId;
    for (const [id, btn] of this.tabButtons) {
      const active = id === tabId;
      btn.setAttribute("aria-selected", String(active));
      btn.classList?.toggle?.("is-active", active);
    }
    for (const [id, panel] of this.tabPanels) {
      panel.hidden = id !== tabId;
    }
  }

  addToggleSetting(parent, key, name, desc) {
    const setting = new Setting(parent).setName(name).setDesc(desc);
    setting.addToggle((control) => {
      const initial = key === "autoSave"
        ? (this.nested ? false : this.prefs.saveMode !== "manual")
        : key === "saveOnClose" && this.nested
          ? false
          : Boolean(this.prefs[key]);
      control.setValue(initial).onChange((value) => this.publish(key, value));
      this.controls.set(key, { kind: "toggle", control, setting });
    });
    return setting;
  }

  addDropdownSetting(parent, key, name, desc, options) {
    const setting = new Setting(parent).setName(name).setDesc(desc);
    setting.addDropdown((control) => {
      control.selectEl?.classList?.add?.("rc-settings-select");
      control.addOptions(options).setValue(String(this.prefs[key])).onChange((value) => this.publish(key, value));
      this.controls.set(key, { kind: "dropdown", control, setting });
    });
    return setting;
  }

  addNumberSetting(parent, key, name, desc, min, max) {
    const setting = new Setting(parent).setName(name).setDesc(desc);
    setting.addText((control) => {
      const input = control.inputEl;
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.step = "1";
      input.inputMode = "numeric";
      input.setAttribute?.("aria-label", name);
      input.classList?.add?.("rc-settings-number");
      control.setValue(String(this.prefs[key]));
      this.controls.set(key, { kind: "number", control, setting });
      const commitInput = () => {
        const raw = String(input.value ?? "").trim();
        const num = raw ? Number(raw) : NaN;
        if (!Number.isFinite(num)) {
          control.setValue(String(this.prefs[key]));
          return;
        }
        const clamped = Math.min(max, Math.max(min, Math.round(num)));
        control.setValue(String(clamped));
        this.publish(key, clamped);
      };
      input.onchange = commitInput;
      input.onblur = commitInput;
      input.onkeydown = (event) => {
        if (event.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          commitInput();
          input.blur?.();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          control.setValue(String(this.prefs[key]));
          input.blur?.();
        }
      };
    });
    return setting;
  }

  renderThemePicker(parent) {
    const box = append(parent, "rc-qs-modal-theme-box");
    const head = append(box, "rc-qs-modal-theme-head");
    const info = append(head, "rc-qs-modal-theme-info");
    append(info, "rc-qs-modal-theme-title", "当前画布配色主题");
    append(info, "rc-qs-modal-theme-desc", "保存到当前画布文件，不改写 1–6 号预设色值");
    const meta = append(head, "rc-qs-modal-theme-meta");
    this.themeBadgeEl = append(meta, "rc-qs-modal-theme-badge", "跟随全局默认", "span");
    const followBtn = append(meta, "rc-qs-modal-theme-follow", "跟随全局", "button");
    followBtn.type = "button";
    followBtn.dataset.action = "settings-theme-follow";
    followBtn.hidden = true;
    followBtn.onclick = () => {
      if (this.closed) return;
      if (typeof this.session.boardTheme === "function") {
        this.session.boardTheme("follow");
      } else {
        this.publish("colorTheme", "default");
      }
      this.syncThemeCards({ themeId: this.prefs.colorTheme, boardTheme: null });
    };
    this.themeFollowBtn = followBtn;

    const grid = append(box, "rc-qs-modal-theme-grid");
    for (const theme of THEMES) {
      const cardBtn = append(grid, "rc-qs-modal-theme-card", null, "button");
      cardBtn.type = "button";
      cardBtn.dataset.action = `settings-theme-${theme.id}`;
      cardBtn.title = `${theme.name} · ${theme.desc}`;
      cardBtn.setAttribute("aria-label", `切换为${theme.name}配色主题`);
      cardBtn.onclick = () => {
        if (this.closed) return;
        if (typeof this.session.boardTheme === "function") {
          this.session.boardTheme(theme.id);
          this.syncThemeCards({ themeId: theme.id, boardTheme: theme.id });
        } else {
          this.publish("colorTheme", theme.id);
          this.syncThemeCards({ themeId: theme.id, boardTheme: null });
        }
      };
      const preview = append(cardBtn, "rc-qs-modal-theme-preview");
      const cardBar = append(preview, "rc-qs-modal-theme-cardbar");
      const accentDot = append(cardBar, "rc-qs-modal-theme-accent", null, "span");
      const dots = append(preview, "rc-qs-modal-theme-dots");
      for (const hex of theme.palette) {
        const dot = append(dots, "rc-qs-modal-theme-dot", null, "span");
        if (dot.style) dot.style.backgroundColor = hex;
      }
      append(cardBtn, "rc-qs-modal-theme-name", theme.name, "span");
      this.themeCards.set(theme.id, { el: cardBtn, preview, cardBar, accentDot });
    }
    this.syncThemeCards(this.themeMeta);
  }

  onOpen() {
    this.closed = false;
    this.notifiedClose = false;
    this.controls.clear();
    this.themeCards.clear();
    this.tabButtons.clear();
    this.tabPanels.clear();
    this.modalEl?.classList?.add?.("rc-qs-modal");
    this.titleEl?.setText?.("画布快捷设置");
    this.contentEl?.empty?.();

    const root = this.contentEl;
    append(
      root,
      "rc-qs-modal-subtitle",
      this.nested
        ? "当前为嵌套子画布 · 仅在本次打开期间生效，保存需按 Ctrl+S"
        : "仅在当前画布打开期间生效（配色主题随画布文件保存）",
      "p"
    );

    const tabBar = append(root, "rc-qs-modal-tabs");
    tabBar.setAttribute("role", "tablist");
    tabBar.setAttribute("aria-label", "画布快捷设置分组");
    for (const tab of TABS) {
      const btn = append(tabBar, "rc-qs-modal-tab", tab.label, "button");
      btn.type = "button";
      btn.dataset.tab = tab.id;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(tab.id === this.activeTab));
      btn.onclick = () => this.selectTab(tab.id);
      this.tabButtons.set(tab.id, btn);
    }
    tabBar.onkeydown = (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const idx = TABS.findIndex((t) => t.id === this.activeTab);
      const next = (idx + (event.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length;
      const nextTab = TABS[next].id;
      this.selectTab(nextTab);
      this.tabButtons.get(nextTab)?.focus?.();
    };

    const body = append(root, "rc-qs-modal-body");
    for (const tab of TABS) {
      const panel = append(body, "rc-qs-modal-panel");
      panel.dataset.panel = tab.id;
      panel.setAttribute("role", "tabpanel");
      panel.hidden = tab.id !== this.activeTab;
      this.tabPanels.set(tab.id, panel);
    }

    // 1) 外观与网格
    const appearance = this.tabPanels.get("appearance");
    this.renderThemePicker(appearance);
    this.addToggleSetting(appearance, "gridVisible", "显示网格", "显示或隐藏画布背景参考网格。");
    this.addDropdownSetting(appearance, "gridStyle", "背景纹理", "选择画布背景参考纹理样式。", {
      dots: "柔和点阵",
      lines: "方格细线",
      blueprint: "双级工程方格",
      cross: "十字准星",
      ruled: "横线信纸",
    });
    this.addToggleSetting(appearance, "gridSnap", "吸附到网格", "移动或调整对象尺寸时吸附到最近的网格点。");
    this.addNumberSetting(appearance, "gridSize", "网格间距", "4 至 160 个画布像素。", 4, 160);

    // 2) 视图与交互
    const interaction = this.tabPanels.get("interaction");
    this.addToggleSetting(interaction, "zoomToPointer", "以指针为中心缩放", "关闭后以画布视口中心为缩放锚点。");
    this.addDropdownSetting(interaction, "wheelMode", "鼠标滚轮行为", "控制默认滚轮用于上下滚动或直接缩放。", {
      pan: "上下滚动（Ctrl 缩放 / Shift 左右）",
      zoom: "滚轮缩放（Shift 左右 / Alt 上下）",
    });
    this.addNumberSetting(interaction, "wheelSpeed", "滚轮灵敏度", "调整滚轮平移与缩放速度（40% 至 250%）。", 40, 250);
    this.addToggleSetting(interaction, "highlightConnected", "高亮关联连线", "选中卡片时突出显示相连的边与邻居节点。");
    this.addToggleSetting(interaction, "autoResizeNodes", "输入时自动扩展卡片", "编辑文本卡片时自动按内容高度扩展并推开相邻卡片。");
    this.addToggleSetting(interaction, "compactEdgeLabels", "未选中时折叠长连线标签", "长连线标签仅在选中该连线时完整显示。");
    this.addToggleSetting(interaction, "deleteGroupContents", "删除分组时含组内内容", "关闭后删除分组仅移除外框；拆框保留内容也可按 Ctrl+Shift+G。");
    this.addDropdownSetting(interaction, "marqueeMode", "框选命中方式", "控制空白处拖动拉框的选中策略（途中按 Alt 可临时反转）。", {
      contain: "全包围选中（按住 Alt 临时相交）",
      intersect: "局部触碰选中（按住 Alt 临时全包围）",
      direction: "智能方向（左→右全包围，右→左相交）",
    });
    this.addDropdownSetting(interaction, "resizeMode", "卡片缩放方式", "选择四边四角自由缩放或仅保留右下角手柄。", {
      all: "四边与四角自由缩放",
      corner: "仅右下角手柄",
    });
    this.addDropdownSetting(interaction, "editEnterMode", "编辑时 Enter 键", "自定义卡片编辑态下 Enter 键行为。", {
      newline: "换行（Esc / Ctrl+Enter 结束）",
      "mindmap-finish": "脑图模式结束（Shift+Enter 换行）",
      finish: "始终结束（Shift+Enter 换行）",
    });

    // 3) 对齐与连线
    const guides = this.tabPanels.get("guides");
    this.addToggleSetting(guides, "smartGuides", "智能辅助线", "移动对象时显示边缘与中心对齐辅助线。");
    this.addToggleSetting(guides, "snapObjects", "吸附到其他对象", "拖动时靠近其他对象的边缘或中心自动吸附。");
    this.addNumberSetting(guides, "guideTolerance", "对齐容差", "2 至 24 个屏幕像素，数值越大越容易触发对齐。", 2, 24);
    this.addToggleSetting(guides, "snapPorts", "连线吸附到端口", "创建或重连连线时自动吸附到附近连接点。");

    // 4) 脑图模式
    const mindmap = this.tabPanels.get("mindmap");
    this.addToggleSetting(mindmap, "mindmapMode", "启用脑图模式", "开启后 Enter 建兄弟/子节点、拖动父节点默认携带子树。");
    this.addDropdownSetting(mindmap, "mindmapDirection", "生长方向", "新建子节点与整理布局时的树展开方向。", {
      LR: "向右 (LR)",
      RL: "向左 (RL)",
      BI: "双向平衡 (BI)",
      TB: "向下 (TB)",
      BT: "向上 (BT)",
    });
    this.addToggleSetting(mindmap, "mindmapAutoLayout", "自动整理树布局", "增删、折叠或跨侧拖动脑图节点时自动重排整棵树。");
    this.addToggleSetting(mindmap, "mindmapInheritColor", "分支继承配色", "新建子节点自动继承父节点或轮换分支配色。");
    this.addNumberSetting(mindmap, "mindmapHorizontalGap", "水平间距", "父子节点水平间距（40 至 480 画布像素）。", 40, 480);
    this.addNumberSetting(mindmap, "mindmapVerticalGap", "垂直间距", "兄弟节点垂直间距（12 至 240 画布像素）。", 12, 240);

    // 5) 保存
    const saving = this.tabPanels.get("saving");
    const summaryBox = append(saving, "rc-qs-modal-summary");
    append(summaryBox, "rc-qs-modal-summary-label", "当前保存方式", "span");
    this.summaryEl = append(summaryBox, "rc-qs-modal-summary-value", saveSummary(this.prefs, this.nested), "span");
    this.addToggleSetting(
      saving,
      "autoSave",
      "自动保存",
      this.nested ? "子画布需使用 Ctrl+S 手动保存。" : "停止编辑后按间隔自动保存当前画布。"
    );
    this.addNumberSetting(saving, "saveDelay", "保存间隔（秒）", "停止编辑后等待 2 至 120 秒再自动保存。", 2, 120);
    this.addToggleSetting(
      saving,
      "saveOnClose",
      "关闭时自动保存",
      this.nested ? "子画布需先手动保存再返回父画布。" : "关闭画布标签页前自动保存已有文件的修改。"
    );

    // 底部操作栏
    const footer = append(root, "rc-qs-modal-footer");
    const resetBtn = append(footer, "rc-qs-modal-reset", "恢复默认值", "button");
    resetBtn.type = "button";
    resetBtn.dataset.action = "settings-reset";
    resetBtn.onclick = () => {
      if (this.closed) return;
      this.session.reset?.();
    };

    const actions = append(footer, "rc-qs-modal-actions");
    if (typeof this.session.openGlobalSettings === "function") {
      const globalBtn = append(actions, "rc-qs-modal-global", "全局插件设置…", "button");
      globalBtn.type = "button";
      globalBtn.dataset.action = "settings-global";
      globalBtn.onclick = () => {
        if (this.closed) return;
        const openGlobal = this.session.openGlobalSettings;
        this.close();
        openGlobal();
      };
    }
    const doneBtn = append(actions, "mod-cta", "完成", "button");
    doneBtn.type = "button";
    doneBtn.dataset.action = "settings-close";
    doneBtn.onclick = () => this.close();

    this.selectTab(this.activeTab);
    this.syncDisabled();
    this.syncSummary();
  }

  onClose() {
    this.closed = true;
    this.controls.clear();
    this.themeCards.clear();
    this.tabButtons.clear();
    this.tabPanels.clear();
    this.summaryEl = null;
    this.themeBadgeEl = null;
    this.themeFollowBtn = null;
    this.contentEl?.empty?.();
    if (!this.notifiedClose) {
      this.notifiedClose = true;
      this.session.onClose?.();
    }
  }
}

export function openQuickSettingsModal(app, session) {
  const modal = new CanvasQuickSettingsModal(app, session);
  modal.open();
  return {
    modal,
    update(preferences, themeMeta) {
      modal.sync(preferences, themeMeta);
    },
    close() {
      modal.close();
    },
  };
}
