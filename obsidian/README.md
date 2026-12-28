# Rune Canvas 桌面插件

## 安装与使用

1. 将构建产物 `dist/obsidian/rune-canvas/` 整个目录放到目标库的 `.obsidian/plugins/`。如果使用了自定义配置目录，请替换 `.obsidian`。保留同一版本的 `main.js`、`manifest.json` 和 `styles.css`。
2. 在 Obsidian 桌面版 1.7.2 或更高版本的“设置 → 第三方插件”中启用 Rune Canvas。安装包已经包含编辑器和 WASM，无需单独启动本地服务器。
3. 在文件列表右键选择“用 Rune Canvas 打开”。点击左侧功能区按钮会打开当前画布，当前文件不是画布时会新建空白标签页。可在命令面板输入 `Rune Canvas` 查找新建、打开、保存、另存、录音和恢复等操作。
4. 画布菜单可以在 `.canvas`、`.excalidraw` 和 `.excalidraw.md` 之间另存。带有 `excalidraw-plugin` 前置属性的普通 `.md` 绘图也会出现在打开列表中。普通笔记继续用作关联文本。

插件注册独立的 `ItemView`，保留原有的文件关联。固定按钮使用 Obsidian 的标签页固定功能。每个标签单独管理 Markdown Worker、媒体和未保存状态。

## 在画布上操作

- 右下角缩放栏最左侧常驻小地图（Minimap）按钮，默认开启、点击即收起/展开，支持点击跳转、按住拖拽漫游与滚轮缩放；支持 `Ctrl+\`（macOS `Cmd+\`，兼容 `、`）一键隐藏或恢复全部画布浮动界面（隐藏后角落提供渐隐恢复按钮），双向脑图（`BI`）可直接拖拽分支跨过根节点实时翻转左右侧并单步撤销，且全端采用一阶高响应阻尼与零延迟捏合直通保证缩放跟手。卡片未选中或多选状态下悬浮（含 Live Preview 编辑器）显示手套拖拽光标（`grab` / `grabbing`），仅唯一单选可编辑卡片时显示文本光标，且各类卡片右上角操作按钮与折叠箭头自动让位。
- 按 `V` 切回选择工具，在空白处双击即可就地新建文字卡。已唯一选中的卡片直接单击目标正文行即可原地解锁编辑，按 `Esc` 退出；底层采用单例共享 CodeMirror 6 Live Preview 烘炉冻结静态 HTML + 1,200 张离屏 DOM LRU 缓存（浏览态 0 活 CM6 实例，直接支持勾选任务复选框、点击双链与复制代码）与单卡按需 `Compartment` 原地唤醒编辑，在 2 万卡片规模下仍保持 60 FPS 漫游、编辑前后零跳变且完整保留滚动位置；自动清理 CM6 与烘炉内联底部留白杜绝未超高卡片出现假滚动条，且滚动条默认透明隐形、仅在实际滚动或悬停滑块时柔和显现。将指针停在工具按钮上可查看操作提示和已分配的快捷键。
- 左上角文档菜单使用 Obsidian 原生分层 `Menu` API（导出、格式转换与定位按子菜单整理）；右键菜单按大类收纳为二级浮动子菜单，单选文件卡支持直接定位到库内文件；选中卡片后悬浮工具栏按大类竖线分区并提供上方子横条。拖入文件夹或批量多文件时会弹出智能筛选菜单（仅笔记 / 仅图片 / 全部内容），支持自动排列、分组与双链防穿卡连线。
- 从空白处拖动框选（框选途中按住 `Alt` 临时反转包含/相交），或按住 `Shift` / `Ctrl(Cmd)` 逐个点选。拖动节点时：`Shift` 正交轴向锁定、`Alt` 原地拖拽复制（`Alt+Shift` 正交复制）、`Ctrl(Cmd)` 靠近自动连线、`Ctrl(Cmd)+Shift` 断开既有连线、`Ctrl(Cmd)+Alt` 跨子画布移入移出并临时禁用吸附（`+Shift` 复制）。用 `Ctrl+G` 编组、`Ctrl+Shift+G` 取消分组、`Ctrl+X/C/V/D` 剪切/复制/粘贴/副本。单独选中组时还可选择组内对象。

### 排列与布局

选中一个组，或同时选中多个节点、笔迹，点击选区操作栏的排列图标，也可按 `Ctrl+Shift+L`。单选组时整理组内内容。先选顺序、间距、列数和内边距，再点具体命令。共有 21 种操作，部分命令只适用于特定对象。

- **对齐与分布（8 种）**　左、水平居中、右、顶、垂直居中、底，以及水平等距、垂直等距。`Ctrl+Shift+方向键` 贴边对齐，`Alt+H` 和 `Alt+V` 等距分布。
- **尺寸（5 种）**　同宽、同高、同尺寸、铺满选区宽度、铺满选区高度。
- **布局（9 种）**　横排、竖排、网格、瀑布流、环形、向右流程、向下流程、适配组框、优化布局（防重叠推开并避障重路由既有连线）。流程布局利用连线关系。单组选中时可让组框随内容自动调整。

以上快捷键按 Windows 键位标注。macOS 的主快捷键使用 Command。若快捷键已由宿主占用，可从操作栏或右键菜单执行。

## 设置与自动保存

右上角齿轮打开 **Obsidian 原生居中固定高度分 Tab 模态弹窗**（外观与网格 / 视图与交互 / 对齐与连线 / 脑图模式 / 保存，含 8 套主题可视化预览卡片，切换分页高度稳定不跳动）。可单独控制网格显示与吸附、背景纹理（柔和点阵 / 方格细线 / 双级工程方格 / 十字准星 / 横线信纸）、网格间距、围绕指针缩放、滚轮行为（默认上下滚动平移 · Ctrl/Cmd 缩放 · Shift 左右滚动，可切为滚轮直接缩放，并支持 40%–250% 滚轮灵敏度调节）、框选方式（完全包围 / 触碰相交 / 按方向）、智能辅助线、对象吸附、对齐容差、端口吸附。隐藏网格后仍能吸附。临时调整优先于库内默认值，点“恢复默认值”可取消覆盖。

在 **Obsidian 设置 → Rune Canvas** 或命令面板的“打开全局设置”中调整库内默认值。可以选定新建文件的默认格式、新建笔记存放位置（跟随默认 / 画布所在文件夹 / 子文件夹 / 固定目录）、批量拖入自动排列与分组/双链连线、删除分组时是否连带删除内容、卡片缩放手柄方式（四边与四角 / 仅右下角）和保存方式，既有文件继续使用原格式。

- 网格间距为 4 至 160 个画布像素。对齐容差为 2 至 24 个屏幕像素，数值越大越容易吸附。
- 排列可按位置、图层或反向排序。对象间距和组内边距可设为 0 至 512 个画布像素。网格与瀑布流最多 100 列，设为 0 时自动计算。可以单独开关自动调整组框。

默认开启“停止编辑后自动保存”，从最后一次编辑起等待 **2 秒**（可在 2 至 120 秒间自由调整），也可在设置中切换为“离开画布时自动保存”或“手动保存”。选择“离开画布时自动保存”时，切到其他标签或分栏会触发待保存的更改。

自动保存仅适用于已经有库内文件、且发生过编辑的主画布。新画布和恢复的草稿请先手动保存。录音、拖动、输入法合成、文件操作或正在编辑子画布时会推迟写入。保存失败后暂停自动写入，请核对冲突并手动保存。关闭标签或退出应用前，请确认更改已经落盘。

## 子画布、Bases 与笔记预览

1. **拖入 `.canvas` 是嵌入。** 将库内画布拖到当前画布，或从“插入库内文件”选择它，可创建子画布卡。要切换当前文档，请用左上角文档菜单的“打开画布”。
2. 在子画布卡片上滚轮放大（达到阈值前会弹出“继续放大进入 ↗”预告并防误触），或点“进入”。编辑后可直接缩小或点“返回上一级”携带草稿回到父画布；按 `Ctrl+S` 或触发自动保存时会连同已修改的子画布一起级联落盘，也可在子画布内直接按 `Ctrl+S` 单独保存。主画布为第 0 层，最多再进入 5 层。循环引用会停止展开。
3. 在 Obsidian 中启用 **Bases（数据库）** 核心插件，右键空白处选“插入 Bases 数据库”，选择当前库内的 `.base` 文件。卡片使用原生 Bases 视图，表格编辑和保存由 Obsidian 处理。独立 Windows 版仅编辑 YAML 定义文本。
4. 在普通 Markdown 笔记中写入 `![[项目/研究.canvas]]`，阅读视图和实时预览中可看到只读的 Rune 画布。点“在 Rune Canvas 打开”进入可编辑视图。预览加载失败时保留宿主原有嵌入。

## 与原版 Excalidraw 交替编辑

1. 在命令面板选择“新建 Excalidraw Markdown”，或者从已有画布选择“另存为 Excalidraw Markdown”。首次保存会创建带有 `excalidraw-plugin` 属性和 `compressed-json` 绘图块的 `.excalidraw.md` 文件。
2. 启用 [Obsidian Excalidraw](https://github.com/zsviczian/obsidian-excalidraw-plugin)。结束录音并保存 Rune 中的修改，再点击标签栏的绘图图标，或执行“用原版 Excalidraw 打开当前画布”。插件将打开同一文件，保留 Rune 标签。
3. 在原版中保存后切回 Rune。未编辑的 Rune 标签会在监测到外部保存后重新读取文件。若当前标签仍有修改，请先另存副本。也可使用“重新读取当前画布”手动刷新。

原版 Markdown 中的 `json` 和 `compressed-json` 两种绘图块均可读写。默认保留原压缩方式、YAML、绘图区域前后的用户正文和扩展属性。编辑时同步文本索引、元素链接和附件映射。Rune 宿主不会自动获取外部资源。

本地 MP4、M4A 等音视频会在 `.excalidraw.md` 中生成 `embeddable` 元素并使用 `[[库内路径]]` 引用。导入时也能读取原版创建的同类元素。播放能力取决于宿主支持的媒体编码。分享画布时请同时携带引用的外部附件。

跨插件切换使用 [ExcalidrawAutomate 的文件识别方法](https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/master/src/shared/ExcalidrawAutomate.ts) 和 [原版注册的视图类型](https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/master/src/constants/constants.ts)。独立编辑三种画布文件时无需启用原版。

## 插入公式、图表和 PDF 页面

在画布菜单或命令面板选择要添加的内容。选中现有对象后点击编辑按钮，可再次调整源码、页码或裁剪区域。确认预览后点击“应用”，再保存画布。

- **LaTeX**　输入公式源码，例如 `\frac{a}{b}`，省略两端的 `$$`。原版的公式由图像元素的 `fileId` 关联到 `Embedded Files` 中的公式正文。
- **Mermaid**　直接输入以 `flowchart LR`、`sequenceDiagram` 等声明开头的图表源码。原版使用图像元素的 `customData.mermaidText` 保存源码。已拆分为多个原生形状、且没有保留 Mermaid 源码的图表仍按普通形状编辑。
- **PDF**　选择库内 PDF，或从另一分栏拖入 PDF 链接。普通 PDF 从第 1 页开始。形如 `![[手册.pdf#page=2&rect=10,20,340,480|100%]]` 的链接可带页码和裁剪框。裁剪坐标按 PDF 左下角原点记录，顺序为左、下、右、上，单位为点。页面编辑只更改画布引用，不会改写原 PDF。

使用 `.excalidraw.md` 与原版交换可编辑嵌入。JSON Canvas 用 `runeEmbed` 扩展保留参数。分享带 PDF 的画布时，请同时携带引用的 PDF 附件。

在原版 Excalidraw 视图内单选有源码的 Mermaid 图片，按 Ctrl+P，执行“Rune Canvas · 编辑原版 Excalidraw 中选中的 Mermaid 图表”。确认后由原版保存。原版 2.6.0 在 Obsidian 1.16.1 上调用旧 Mermaid 接口时可能显示灰框。保持 Rune Canvas 启用可自动补入缺失的 SVG 预览。预览只在内存生成，不会替换原版脚本或创建额外附件。多个图元共用同一张图时，请在 Rune 画布里编辑。[完整测试记录](../docs/embeds.md)

## 文件与附件

- 新建时先在内存中编辑。`Ctrl+S` 或 `Cmd+S` 保存，增加 `Shift` 可另存。另存使用库中已有文件夹和新文件名，成功后继续编辑新文件。编辑过的库内关联笔记会写回原笔记。
- 通过标题栏回形针选择已有的库内笔记或媒体，也可从另一分栏拖入库内链接、图片和视频。拖入库内 `.canvas` 链接会插入子画布，拖入库内 Excalidraw 绘图链接会打开绘图标签页。外部媒体在导入时复制到库的附件目录。
- 内部拖放支持标准 URI、Markdown 和双链，并参考[原版拖放实现](https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/master/src/view/managers/DropManager.ts)只读兼容宿主的 `dragManager.draggable`。该字段不在公开 API 中，可能随版本变化。处理范围仅限当前画布，媒体地址须与库内资源匹配。取消拖动不会导入附件。
- 快速跨分栏拖放有时缺少放下事件。若同库的单个文件停在当前画布中，光标附近会显示“插入 文件名”。点击确认才会添加卡片。按 Esc、点 ×、离开当前文档或等待 20 秒即可取消。正常放下仍会直接插入。
- 录音需要按下录音按钮并允许麦克风访问。停止后生成附件，写入失败时可重试。关闭标签会取消尚未停止的录音。取消画布编辑不会自动删除已创建的附件。
- 普通文件节点优先使用库根目录相对路径，显式 `./` 表示画布所在目录。Excalidraw 内嵌的 `[[短链接]]` 通过 Obsidian 的元数据索引定位。相对引用可回退至库根，无法越过库根。绝对路径、网络路径及隐藏目录不参与读写。另存至其他目录时把已解析的引用改为库内路径。
- 打开 Web 单文件时，`runeBrowser` 版本 1 的附件仅在内存中解析。内嵌笔记优先于同名库内文件。显式保存时生成独立附件，并把画布引用改为实际库路径。Web 内嵌文件合计上限为 96 MiB。Excalidraw 图片上限为单张 32 MiB、合计 128 MiB。
- 保存 JSON Canvas 时生成笔迹的 SVG 预览附件，方便内置 Canvas 显示。笔迹采样仍在 `runeInk` 中。修改笔迹会创建新的预览，旧预览不会被自动覆盖或清理。

## 冲突与恢复

保存前检查画布和已编辑的库内笔记是否仍与读取时相同。在 [Vault.process](https://docs.obsidian.md/Plugins/Vault) 的同步回调中再次检查原文。遇到同步工具或其他编辑器改动时，保留冲突文件，请先保留自己的修改再核对外部版本。多文件写入逐个提交，中途失败时不会自动撤回已成功的写入。

等待工作区恢复标签和解压绘图期间，编辑、拖放和保存操作暂时禁用。程序化调用 `await plugin.openTab(file)` 会等待相应文档完成加载后再返回。

关闭带有未保存更改的标签后，可用“恢复未保存的画布”命令按关闭顺序从最近一份开始找回草稿。草稿只保留在本次插件会话内。**退出 Obsidian、重新加载或禁用插件前请主动保存。**

## 命令和只读状态

- `rune-canvas:open-active` 用 Rune 打开当前画布。
- `rune-canvas:new-excalidraw-md` 新建 Excalidraw Markdown。
- `rune-canvas:save-excalidraw-md` 另存为 Excalidraw Markdown。
- `rune-canvas:open-in-excalidraw` 在原版中打开已保存的同一绘图。
- `rune-canvas:formula`、`rune-canvas:mermaid`、`rune-canvas:pdf` 分别插入公式、图表和 PDF 页面。
- `rune-canvas:edit-native-mermaid` 编辑原版视图中选中的一张 Mermaid 图表。
- `rune-canvas:reload` 在没有未保存修改、录音或文件操作时重新读取当前画布。
- `rune-canvas:settings` 打开当前画板快捷设置，`rune-canvas:preferences` 打开全局设置，`rune-canvas:toggle-ui` 隐藏或恢复画布界面（`Ctrl+\`）。
- `rune-canvas:arrange` 打开排列面板，`rune-canvas:select-contents` 选择组内对象，`rune-canvas:ungroup` 取消分组并保留内容。
- `rune-canvas:base` 插入库内的 Bases 数据库。

插件实例的 `getActivity()` 返回当前激活的 Rune 画布状态，其他视图激活时返回 `null`。可通过公开的工作区 API 查看所有已加载的 Rune 标签。每份快照仅含路径、格式、未保存标志、录音与文件操作状态，以及节点、连线和笔迹数量。

```js
app.workspace.getLeavesOfType("rune-canvas").map(leaf => leaf.view.getActivity?.())
```

## 构建和离线验证

源码入口 `obsidian/main.js` 使用 ES 模块。构建脚本将其与共享 Web 编辑器及 Rust/WASM 打包成 Obsidian 需要的 CommonJS 入口。按[项目说明](../README.md)生成 `web/generated` 后，在仓库根目录执行以下命令。

```powershell
bun tools/build.mjs
bun obsidian/smoke.mjs --bundle
```

冒烟测试使用真实 WASM 和内存中的模拟库，替代了 Obsidian 界面与编辑器事件。它不会访问用户的库和麦克风。插件入口与生命周期参考 [Obsidian 官方插件示例](https://github.com/obsidianmd/obsidian-sample-plugin/blob/master/src/main.ts) 和 [公开 API 声明](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts)。
