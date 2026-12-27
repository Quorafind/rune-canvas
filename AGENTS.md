# Rune Canvas Agent 开发规范（多端同步铁律）

本项目是跨平台共享内核的无限画布应用，同时维护 **原生桌面端**、**Obsidian 插件**、**Web 端** 与 **Morz 插件** 四个形态。所有参与本仓库开发的 Agent 与贡献者**必须严格遵守以下规范**。

---

## 1. 最高原则：严禁单向功能开发

**任何面向用户的新功能、交互改进、设置项、快捷键、浮动工具栏、多级菜单或渲染能力，必须在所有适用端同步设计与实现，禁止只在 Obsidian 插件（或只在桌面端）单向开发！**

1. **算法与领域逻辑先下沉到共享 Rust 内核**：
   - 画布数据结构与扩展键：`crates/canvas-schema`
   - 脑图、折叠、搜索、自适应尺寸、双链与智能拖入/布局优化：`crates/canvas-kit`
   - 排列引擎：`crates/arrange`
   - 交互状态机（选区、8 向缩放、吸附、框选、连线路由、撤销栈）：`crates/scene`
   - 自由笔迹：`crates/ink`
   - JSON Canvas / Excalidraw / 嵌入对象互通：`crates/exchange`
   - WASM 桥接导出：`crates/web-core`（供 `web/`、`obsidian/`、`morz/` 调用）
2. **UI 与宿主集成必须多端同步落地**：
   - **原生桌面端**：`crates/app-ui`（基于 Rust + Rune GUI，遵循 `#![forbid(unsafe_code)]`）
   - **共享前端 / Web 端**：`web/`（`preferences.js`、`themes.js`、`studio.js`、`ui/chrome.js`、`ui/context-menu.js`、`ui/menu-items.js`、`ui/quick-settings.js`、`ui/view.js`）
   - **Obsidian 插件**：`obsidian/`（`main.js`、`settings.js`、`context-menu.js` 等）
   - **Morz 插件**：`morz/`（`main.js`、`settings.js` 等）
3. **新增或修改设置项时的同步检查清单**：
   - [ ] `web/preferences.js`（字段名、默认值、范围/选项归一化）
   - [ ] `obsidian/settings.js` & `web/ui/quick-settings.js` & `morz/settings.js`
   - [ ] `crates/app-ui/src/preferences.rs`（桌面端偏好字段与持久化）
   - [ ] `crates/app-ui/src/quick_settings.rs`（桌面端分 Tab 设置弹窗对应 Tab，枚举项**必须使用可展开下拉菜单**，严禁点击循环切换）
4. **菜单与浮动工具栏同步检查清单**：
   - [ ] 选区悬浮工具栏必须保持按大类分区 + **二次浮动子栏**（`web/ui/chrome.js` ↔ `crates/app-ui/src/controls.rs`）
   - [ ] 右键菜单与文档菜单必须支持 **二级浮动子菜单**（`web/ui/context-menu.js` + `web/ui/menu-items.js` ↔ `crates/app-ui/src/context_menu.rs` + `crates/app-ui/src/controls.rs`）
   - [ ] 枚举选择（设置项、连线形状/线型/粗细等）必须展开可见选项列表，禁止盲点循环切换
5. **宿主差异例外规则**：
   - 仅当受宿主平台限制确实无法在某端实现时（如 Obsidian 专属插件 `canvas-style-menu` / `Templater` / 编辑器粘贴桥接，或桌面端专属原生多 Tab / 窗口置顶），才允许单端专有；并在提交说明或文档中明确注明原因及另一端的对等体验方案。

---

## 2. 模块对照速查表

| 能力域 | 共享 Rust 内核 | 原生桌面端 (`crates/app-ui`) | 插件 / Web 端 (`web/`, `obsidian/`, `morz/`) |
|---|---|---|---|
| 偏好模型与持久化 | — | `src/preferences.rs` | `web/preferences.js`, `obsidian/settings.js`, `morz/settings.js` |
| 设置界面 | — | `src/quick_settings.rs`（居中分 Tab 弹窗） | `obsidian/settings.js`, `web/ui/quick-settings.js` |
| 选区工具栏与二次浮动菜单 | — | `src/controls.rs` | `web/ui/chrome.js` |
| 右键菜单与文档二级子菜单 | — | `src/context_menu.rs`, `src/controls.rs` | `web/ui/context-menu.js`, `web/ui/menu-items.js`, `obsidian/context-menu.js` |
| 多标签页会话 | — | `src/tabs.rs` | Obsidian / 浏览器宿主原生标签页 |
| 配色主题（8 套） | `canvas-schema` | `src/themes.rs` | `web/themes.js` |
| 网格纹理（5 种）与视口渲染 | — | `src/paint.rs` | `web/ui/view.js`, `web/studio.css` |
| 选区、8 向缩放、框选、吸附、连线路由 | `crates/scene` | `src/input.rs`, `src/paint.rs` | `web/ui/gestures.js`, `web/ui/view.js` |
| 脑图、搜索、折叠、自适应高度、智能拖入、优化布局 | `crates/canvas-kit` | `src/mindmap.rs`, `src/files.rs`, `src/arrangement.rs` | `crates/web-core` → `web/studio.js`, `web/mindmap.js`, `web/studio/clipboard.js` |
| 文件路径定位与打开 | — | `tx.reveal_path` / `tx.open_path` (`src/files.rs`, `src/actions.rs`) | `obsidian/context-menu.js` (`revealFileInExplorer`) |

---

## 3. 工程质量与验证要求

- Rust 代码严禁 `unsafe`（`#![forbid(unsafe_code)]`），优先复用现有共享 crate，避免重复实现同一算法。
- 提交或交付前必跑对应测试：
  - Rust 全工作区测试：`cargo test --workspace`
  - Rust 静态检查：`cargo clippy --workspace --all-targets`
  - 前端 / 插件测试与 Lint：`npm test`、`npm run lint`（改动 `web/`、`obsidian/`、`morz/` 时）
