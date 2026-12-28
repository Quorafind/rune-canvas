<p align="center">
  <img src="docs/logo.svg" alt="Rune Canvas Logo" width="96" />
</p>

<h1 align="center">Rune Canvas 0.9.1</h1>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

[Obsidian 内置白板对比报告](docs/paired-report.html) · [实测方法与前台检查](docs/obdev-comparison.md) · [逐次记录](docs/paired-results.csv)

使用 Rust 2024 的无限画布。Windows 使用 Rune 原生窗口。Web 和 Obsidian 通过 Rune WASM 的 WebGPU 表面绘制节点底板、组框、选中描边和贝塞尔连线，支持 Rune CPU 回退。文字输入、工具栏、媒体、笔迹和 Obsidian 嵌入仍有浏览器或原生宿主层参与。大量静态图片使用独立的 WebGL2 纹理图集，支持在不影响遮挡关系的前提下跨视频卡片合批。[实机验证和性能边界](docs/qa-03.md)

![画布中的公式、流程图和来自同一 PDF 的两张页面](docs/embeds.png)

双击公式和 Mermaid 图表可修改源码并实时预览。双击 PDF 可换页、拖动框选和精确裁剪。完整示例有 [JSON Canvas](examples/Embeds.canvas) 和 [Excalidraw Markdown](examples/Embeds.excalidraw.md) 两种，使用同一个 `media/pages.pdf`。[编辑与双向测试记录](docs/embeds.md)

## 运行成品与安装

前往 [GitHub Releases](https://github.com/Quorafind/rune-canvas/releases) 下载最新成品：

- **Obsidian 插件（桌面端 & 移动端）**：下载 Release 中的 `main.js`、`manifest.json`、`styles.css`（或通过 BRAT 添加 `Quorafind/rune-canvas`）放到目标库的 `.obsidian/plugins/rune-canvas/` 目录；在 Obsidian 1.7.2 或更高版本启用 Rune Canvas 后，右键画布文件选择“用 Rune Canvas 打开”。支持无 `iframe` 原生 CodeMirror Live Preview、完整脑图模式、移动端多指触控、自动保存与版本历史回档。[安装与功能说明](obsidian/README.md)
- **Morz 原生插件（SDK v1.30，Morz >= 0.3.21）**：可在 Morz 插件市场搜索安装（自动收录自 [`Quorafind/rune-canvas-morz`](https://github.com/Quorafind/rune-canvas-morz)，已配置 `morz-plugin` topic），也可下载 Release 中的 `Rune-Canvas-Morz.zip` 解压（或源码运行 `npm run build:morz` 获取 `dist/morz/rune-canvas/`），在 Morz 中打开「设置 → 第三方插件 → 从本地文件夹安装」选中该目录并启用。自动接管 `.canvas` / `.excalidraw` / `.excalidraw.md` 视图与 `![[...]]` 嵌入，复用宿主公式、Mermaid、PDF 渲染与内嵌实时 Markdown 编辑器。
- **Windows 独立桌面版**：从源码编译或解压桌面包启动 `rune-canvas.exe`（支持设定附件查找目录、自动保存与版本历史回档）。[桌面操作说明](docs/windows.md)
- **静态网页版**：本地构建后打开 `dist/web/index.html`，或在源码目录运行 `node tools/serve.mjs` 打开 [媒体示例](http://127.0.0.1:4179/) 或 [公式、图表和 PDF 示例](http://127.0.0.1:4179/#embeds)。

## 源码启动

本项目固定 [Rust 1.100.1](https://blog.rust-lang.org/2026/11/27/Rust-1.100.1/)。Windows 使用 MSVC 和 Visual Studio C++ 生成工具。首次构建需要访问 GitHub 与 crates.io。Rustup 会读取 `rust-toolchain.toml`。若只运行已编译的程序，直接启动 `rune-canvas.exe` 即可。

```powershell
cargo run --locked --release
cargo run --locked --release -- "D:\Notes\旅行.canvas" --root "D:\Notes"
```

默认打开 [Studio.canvas](examples/Studio.canvas)。这是可写的示例文件，**桌面版保存将写回示例和改过的关联笔记**。使用 Ctrl+O 打开 `.canvas`、`.excalidraw` 或 `.excalidraw.md`。未保存时会保留当前文档。新建用 Ctrl+N。首次保存或跨格式另存请选择新文件名。导入的外部附件会复制到项目目录，取消编辑不会删除已复制的文件。

Windows 和 macOS 近景视频优先走系统播放器。低分辨率视频流、其他平台及原生解码失败时使用 `PATH` 中的 [FFmpeg 和 FFprobe](https://ffmpeg.org/download.html)。程序不会自动安装它们。缺少工具时仍可编辑画布和显示图片，视频能否播放取决于原生解码器。中文字体由系统回退提供。

## 与 Obsidian Excalidraw 交换绘图

1. 用 [Interchange.excalidraw.md](examples/Interchange.excalidraw.md) 试用。Windows 包已含同级 `media` 目录。浏览器打开时同时选择 `summit.png` 与 `lake.mp4`，或使用 Rune 导出的 Web 单文件。
2. 在 Obsidian 库中右键绘图，选“用 Rune Canvas 打开”。可用文档菜单在三种格式间另存。画布顶部显示 MD 时，保存会写回同一份绘图 Markdown。
3. 保存后点击标签栏的“用原版 Excalidraw 打开”。在原版修改文字或笔迹，保存后再切回 Rune。该页若没有未保存更改，会重新载入外部修改。两边均有修改时，请先将其中一版另存副本。
4. 库内附件可从另一栏拖入。若宿主快速松手时缺少最终放下事件，落点旁会出现 20 秒确认条。点击插入才会修改画布，点 × 或按 Esc 取消。

支持 `json` 和 LZ-String `compressed-json` 围栏。按原文保留 YAML、外围笔记、换行风格、文字索引、元素链接、嵌入文件和自定义字段。程序会为新元素分配兼容块 ID，并在旧文件保存时沿用原压缩方式。压缩文件和普通文本文件共用 [Rust 实现](crates/exchange/src/markdown.rs)。[实测记录和兼容性边界](docs/obsidian-qa.md)

## 操作

- **双向脑图自由拖边、跟手一阶缩放、`Ctrl+\` 隐藏界面与全端固定高度分 Tab 设置弹窗（全平台）**　双向脑图（`BI`）支持将任意分支直接拖过根节点实时切换左右侧（含实时翻边预览、`Ctrl/Cmd+拖动` 同根换侧、单步撤销与整理时保留侧别归属）；双端相机升级为一阶指数高响应缩放（`rate = 44`），连续捏合与高精度触控板零延迟直通、放宽滚轮曲线上限并重新校准灵敏度；新增 `Ctrl+\`（macOS `⌘+\`，兼容中文 `、` 键）一键隐藏/恢复全部画布浮动界面（含角落渐隐恢复按钮与打开面板自动恢复）；全端画布快捷设置统一为居中固定高度 5 Tab 模态弹窗（Obsidian 采用原生 `Modal` + `Setting` 并内置 8 套主题可视化预览卡片，Web / Morz / 桌面端切换分页高度稳定不跳动）。
- **原生多标签桌面端、分 Tab 偏好设置与多级浮动菜单（全端对齐）**　桌面端全新融合式标题栏多标签页会话（`Ctrl+T` 新建 / `Ctrl+W` 关闭 / 同路径去重聚焦 / 后台标签独立轮询保存与未保存关闭保护）；新增本地偏好持久化与居中分 Tab 设置弹窗（全面对齐画布格式、自动保存与关闭自动保存、新建笔记目录、8 套配色主题、5 种网格纹理、8 方向自由缩放、删组连带内容、批量拖入排列/分组/双链与脑图参数，所有枚举均采用可展开下拉菜单）；全端文档菜单、右键菜单与选区工具栏同步升级为分级浮动子菜单，支持一键定位当前画布或文件卡片（`Ctrl+Shift+R`）与干净路径展示/复制（自动剥离 Windows `\\?\` 前缀）；同步优化桌面端脑图折叠按钮间距与悬停桥接确保一移即点，以及 Obsidian/Web/Morz 卡片清理 CM6/烘炉内联撑高实现未超高零滚动条、仅在实际滚动时显现滚动条。
- **20,000 张卡片全端 60 FPS 引擎（Web / Obsidian / Morz / Rust 桌面端）**　WebGPU 与 Rust 原生桌面端支持远景微缩卡片合批、亚像素微边简化、桌面端按视口空间裁剪与按需 Markdown 解析、2× 超采样离屏小地图缓存及图层面板固定行高虚拟滚动（`Alt+L` 面对 2 万节点仅 ~70 ms 打开、DOM 减少 99.9%）；Obsidian 与 Morz 端内置 `< 4 KB` 硬件加速 Canvas 2D 表面渲染器（`canvas2d-gpu`，包体保持 ~1.5 MiB）激活全套远景 0-DOM LOD 与 `1024` 网格连线空间索引；Obsidian 端更引入**单例共享 CM6 Live Preview 烘炉冻结静态 HTML + 1,200 张离屏 DOM LRU 缓存 + 按平移速度自适应新卡限烘 + 零 `scrollTop` 同步重排**，实现浏览态 0 活 CM6 实例、编辑前后 `0.0 px` 零跳变与高速飞掠/慢速浏览/往返复用/连续缩放全线 60 FPS。
- **右下角常驻小地图与 Zoom In 极致性能（全平台）**　右下角缩放栏最左侧新增小地图（Minimap）开关按钮，默认常驻开启、单击即收起/展开，支持点击定位、按住拖拽漫游、滚轮缩放及选区工具栏自动避让；同步升级全平台 Zoom In 渲染管线（去除缩放过渡模糊、高响应弹簧收敛、PDF 一步锁定目标清晰度、插件端连线 SVG 节点池化复用、桌面端连线与标签视口外裁剪及全端 `512` 均匀网格空间索引）。
- **子画布高清预览、带草稿返回与多选手套光标**　子画布预览改为 `100%×100%` 原生清晰渲染，滚轮放大靠近进入阈值时带防误触门槛与「继续放大进入 ↗」预告提示，并支持携带未保存草稿退回父画布及全局级联保存；Web / Obsidian / Morz 中未选中或多选卡片（含悬浮编辑器）统一显示可拖拽手套光标（`grab` / `grabbing` / `Alt` 复制 `copy`），仅单选唯一可编辑卡片时显示文本光标，且各类卡片右上角按钮与折叠箭头/`.base` `YAML` 角标统一让位不重叠。
- **5 款背景纹理与柔和化网格**　柔和微调默认背景点阵与主题自适应低对比度网格墨水，支持在画布快捷设置及 Obsidian/Morz 全局设置中切换「柔和点阵 / 方格细线 / 双级工程方格 / 十字准星 / 横线信纸」5 款严格对齐网格原点的背景纹理，并同步导出至高清区域 PNG 截图。
- **拖入文件夹/多文件智能菜单、自动双链连线与优化布局**　拖入整个文件夹或批量多文件时自动弹出筛选菜单（仅插入笔记 / 仅插入图片 / 插入全部支持文件），支持按设置自动排列、自动分组及按已有双链自动连线（基于 Rust/WASM `smart_drop` 跨层虚拟走廊避障路由避免穿卡）；排列面板与命令同步新增「优化布局」一键推开重叠并重路由既有连线。
- **新建笔记存放目录、8 方向缩放与常驻零跳变实时预览**　支持配置画布新建笔记目录（跟随默认 / 画布所在目录 / `{canvas}` 子目录 / 指定固定文件夹）；支持切换四边+四角 8 方向自由缩放或仅右下角缩放（`resizeMode`）；选中悬浮工具栏按大类以竖线分区并收纳次级功能为悬浮子横条，Obsidian 左上角接入原生分层菜单与反链面板（`Alt+B`）；Obsidian 卡片采用基于 CodeMirror 6 `Compartment` 的单实例常驻 Live Preview，非编辑态只读锁定、已选卡片单击目标行原地解锁编辑，双态 DOM、行高、删除线与滚动位置 100% 零跳变。
- **Bases 数据库连线动态卡片与默认白板接管**　将库内 `.base` 数据库节点连线到卡片后，可直接通过 Templater 语法（优先直通库内 `templater-obsidian` 官方 WASM 解析器，未安装时自动回退内置同构 `<% %>` / `<%+ %>` / `<%* %>` 引擎）实时渲染 `base` / `rows` / `row` 动态内容，点击 Base 表格任意行实时切换 `row`，双击卡片原地编辑模板源码，右键支持一键固化为静态文本或填入示例模板；设置中可选开启「默认用 Rune Canvas 打开 .canvas 文件」并支持随时切回原生白板。
- **左侧图层面板、元素隐藏与群组折叠持久化**　通过顶栏图层按钮或 `Alt+L` 打开左侧图层树，支持嵌套群组与手绘聚合展示、搜索与类型筛选胶囊；单张卡片与手绘笔迹支持隐藏写盘（`runeHidden` / `hidden`）及一键全部显示；群组支持收起为 40px 标题条并持久化（`runeGroupFolded`），自动隐藏组内卡片与画笔并渲染跨组波浪虚线代理连线。
- **8 套内置配色主题与画布专属持久化**　内置默认跟随、羊皮暖纸、柔雾莫兰迪、北欧霜雪、工程蓝图、抹茶森语、樱花绯雪、极简墨白共 8 套亮暗双态和谐主题，支持全局默认与单画布专属持久化（`runeTheme`），不改写 JSON Canvas 源文件的 1–6 号色值。
- **画笔无边框逻辑组合与连线样式增强**　纯手绘笔迹 `Ctrl+G` 组合写入共享 `groupId`，不生成多余群组边框，支持单选整图、复制独立成组、拆散再组合；连线支持直接双击原地编辑标签，并支持曲线 / 直线 / 折线 / 波浪线 4 种形状与实线 / 虚线 / 点线 3 种线型持久化（`runeStyle`）。
- **高频交互与统一修饰键规范**　支持中心（水平/垂直）对齐吸附与中心参考线圆点、悬浮未选中卡片即显 4 向连线圆点、`Shift / Ctrl(Cmd)` 点击多选与反选、框选途中按住 `Alt` 临时反转包含/相交、`Shift+拖动` 正交轴向锁定（缩放手柄按住 `Shift` 等比缩放）、`Alt+拖动` 原地拖拽复制（`Alt+Shift` 正交复制）、`Ctrl/Cmd+拖动` 靠近自动连线、`Ctrl/Cmd+Shift+拖动` 断开既有连线、`Ctrl/Cmd+Alt+拖动` 临时关闭吸附（并在脑图模式下仅单移当前父节点不带子树）、三档滚轮模式（自动 / 缩放 / 平移）与编辑态 Enter 键位三档自定义、Obsidian 另存为路径下拉补全及附件粘贴 `editor-paste` 插件桥接。
- **脑图模式与分流快捷键**　支持 5 向紧凑布局（向右 `LR` / 向左 `RL` / 双向 `BI` / 向下 `TB` / 向上 `BT`）、节点出边侧子树折叠徽标（`−` / `+N`，兼容 `node.collapsed`）、主分支自动继承主题色、按多级 Markdown 标题（`#`–`######`）一键拆分为脑图以及导出为 Markdown 大纲。自由画布模式下 `Enter` 始终编辑卡片、`Ctrl/Cmd+Shift+方向键` 始终四向贴边对齐、`Tab` 可快捷新建关联子卡；开启脑图模式（`Alt+M`）后，默认拖拽携带下游子树，`Enter`/`Shift+Enter` 创建兄弟节点（根节点 `Enter` 创建子节点），`Ctrl/Cmd+Shift+方向键` 单选非分组卡时定向建子节点，并支持短按 `Space`/`F2` 编辑、`Ctrl+方向键` 浮动节点、`Alt+方向键` 导航、`Alt+Shift+方向键` 调整兄弟顺序、`Ctrl+/` 折叠子树。
- **画布效率工具集（Rust/WASM `canvas-kit`）**　`Ctrl+F` 画布全文模糊检索与平滑跳转、单卡片自身折叠（`runeFolded`）、自适应贴合与碰撞推开、双链 8 方位自动建边与 `Ctrl+Shift+K` 快速连线、关联连线高亮聚焦与连续刷色。
- **子画布直拖提取与双向移入**　除了滚轮缩放进入最多 5 层子画布外，还可直接双向跨子画布搬运卡片与笔迹：桌面端按住 `Ctrl/Cmd+Alt` 拖动移出或移入子画布（自动保存子画布），`Ctrl/Cmd+Alt+Shift` 拖动复制保留原件；移动端长按武装后直接拖出。
- **顶底分离工具条与移动端多指触控**　顶部居中独立 `[ 画布 | 脑图 ]` 模式胶囊，底部三段式悬浮岛精简创作 Dock；移动端支持单指划空白/未选卡片顺滑平移、两段式长按武装拖动/框选/弹出菜单、双指捏合缩放懒衔接平移、双指轻点撤销、三指轻点重做与手写笔防误触。
- **新建与菜单**　双击空白，在指针位置新建卡片并输入文字。右键单击显示当前对象可用的操作，按住右键拖动平移。图标停留后显示提示和快捷键。
- **排列**　用 [Arrange.canvas](examples/Arrange.canvas) 试用。选择一个组或多项后点击排列按钮。21 种方式包含对齐、水平和垂直拉伸、网格、瀑布流、环形和基于连线的流程布局。Ctrl+Shift+L 打开面板，Ctrl+Shift+G 取消分组。[计算规则](crates/arrange/README.md)
- **偏好与默认 2 秒自动保存**　右上角齿轮调整网格、磁吸、辅助线、缩放中心与自动保存开关/等待间隔（2–120 秒）。全平台默认开启「停止编辑 2 秒后自动保存」（可在快捷设置或 Obsidian/Morz 全局设置中调整间隔，或切换为离开时自动保存 / 手动保存）。
- **历史记录与回档**　右上角时钟按钮打开历史版本面板，自动记录手动保存与自动保存快照（同内容去重，每画布保留最近 30 条），支持手动快照、单条删除、清空与一键回档（回档前自动备份当前状态、仅恢复画布内容不覆盖外部 `.md` 笔记，且纳入 `Ctrl+Z` 撤销栈）。
- **嵌入**　拖入 `.canvas` 创建预览，用文档菜单“打开”切换主文件。在[导航示例](examples/Navigator.canvas)中对准子画布放大进入，保存后缩小返回。父级视角保留，根级以下最多 5 层。Obsidian 笔记里的 `![[图.canvas]]` 在实时预览与阅读模式中显示 Rune 预览，`.base` 文件在 Obsidian 中使用原生数据库视图。
- **漫游**　滚轮或双指捏合围绕指针缩放。触控板双指滚动平移。按空格拖动、中键、右键或用 `H` 切换到手形工具。按 `V` 返回选择工具。
- **布局**　拖动空白区域框选（框选途中按住 `Alt` 临时反转包含/相交），按住 `Shift` 或 `Ctrl/Cmd` 增减选择。拖动节点移动（`Shift` 正交轴向锁定、`Alt` 原地拖拽复制、`Ctrl/Cmd+Alt` 临时禁用吸附），拖右下角手柄调整大小（`Shift` 等比缩放）。吸附网格间距为 20 个世界坐标单位。按 `F` 适合窗口，按 `0` 或点缩放百分比回到 100%。
- **编辑**　`T` 新建文本，双击文本、关联的 Markdown 或自由画布下选中后按 `Enter`（脑图下 `F2` / 短按 `Space`）进入编辑。光标行显示源码，其他行排版。按 `Ctrl/Cmd+Enter`、`Esc` 或点击画布离开。预览中可直接勾选任务。双击链接交给 Rune 校验并用系统默认程序打开。
- **分组**　`G` 在视口中心添加底层组。拖动组时带动几何范围内的完整子节点。双击组背景或点击箭头折叠，收起时边转接到可见外层组。
- **连线**　从选中节点的边缘圆点拖到另一个节点的挂载点。按住 Shift 拖已有连线的端点进行重连。Esc 可取消操作。释放在同一节点的任一端口时取消连接，重连失败保留原边。已有自连记录留在文件内，不显示、命中或复制。
- **操作栏**　选中节点、图形、笔迹和多选区域后，工具栏跟在可见选区的上方。连线以曲线中点为基准避开标签、端点和主工具栏。上方空间不足时会让位。
- **撤销与保存**　编辑框内使用 Rune 自带的文本撤销。画布上的 Ctrl+Z 撤销最近的几何或连线操作。按 Ctrl+S 保存，macOS 使用 Command。按 `?` 查看帮助。
- **自由绘制**　`P` 钢笔、`B` 铅笔、`M` 荧光笔、`E` 局部擦除、Shift 配合橡皮整笔擦除。按 `C` 可选色，修改笔宽和透明度。数位笔采用系统压力值，鼠标按速度估算。支持笔迹框选、拖动、缩放及撤销重做。
- **图形与选区**　`R` 矩形、`O` 椭圆、`D` 菱形、`A` 箭头、`L` 线段。Ctrl+K 添加链接，Ctrl+D 复制所选，Ctrl+G 成组，Delete 移除所选。单击边后可编辑文字和箭头。
- **多媒体与置顶**　Ctrl+I 或拖入本地附件。麦克风按钮启动录音，支持暂停、继续和生成音频卡片。Windows 可固定主窗口或将选中的节点置顶为独立小窗。网页使用浏览器提供的画中画，插件的主固定按钮固定当前标签。

![笔迹、图形和调色板](docs/pen.png)

## 模块和数据流

依赖 [anomalyco/rune 的固定提交](https://github.com/anomalyco/rune/tree/1639ef325b95073acc3ce4ea7971635aa06a8c1a)。UI 和 Markdown 解析器共用这一版本，`Cargo.lock` 锁定传递依赖。构建不引用本地调研用的源码副本。

- [canvas-schema](crates/canvas-schema/src/lib.rs) 实现 [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/)。`serde`、`serde_json` 处理四种节点、边、颜色、可选值和扩展字段，`thiserror` 表达引用校验错误。使用 `Canvas::from_json` 和 `Canvas::to_json` 读写校验后的文档。
- [animation](crates/animation/src/lib.rs) 使用双精度世界坐标、对数倍率上的临界阻尼弹簧和指数摩擦。平移、缩放按秒积分。吸附和磁吸使用屏幕点作为交互半径。
- [scene](crates/scene/src/lib.rs) 管理选区、手势、分组、端点和结构历史。折叠和选择不写入协议。桌面端把节点和笔迹的混合修改合并为一次撤销，最多保留 64 步。
- [ink](crates/ink/src/lib.rs) 记录采样、时间和压力，生成可复用的轮廓，支持笔速模拟、切分、几何命中与 SVG 预览。
- [exchange](crates/exchange/src/lib.rs) 按 [Excalidraw 官方文件格式](https://docs.excalidraw.com/docs/codebase/json-schema) 转换 frame、文字、形状、箭头绑定、图片和 freedraw，保留原生元数据与扩展属性。
- [recorder](crates/recorder/src/lib.rs) 封装 Rune 录音与音频播放器，采集、写入和收尾由后台负责。Windows 输出 WAV，浏览器使用 MediaRecorder 支持的编码。
- [web-core](crates/web-core/src/lib.rs) 通过 wasm-bindgen 给 [浏览器视图](web/studio.js) 和 [插件入口](obsidian/main.js) 提供格式、笔迹和 Markdown 代码。Markdown 由 Web Worker 处理，Web 和插件的播放器由宿主管理。
- [editor](crates/editor/src/lib.rs) 的 `PreviewPool` 在工作线程中用 `rune-markdown` 解析。按节点合并请求，丢弃过时版本。结果带 UTF-8 字节区间、替换和样式。[笔记视图](crates/app-ui/src/notes.rs) 将匹配版本的装饰绑定到 Rune 的 `TextEdit`，保留 IME、选区和源文本。字号随缩放重算。
- [media-engine](crates/media-engine/src/engine.rs) 用 `crossbeam-channel` 派发任务，每个源有单帧 `ArrayQueue`。位图后备解码用 `image`。FFmpeg 子进程在后台解码、缩放和抽帧，超时或取消时由工作线程回收。
- [pdf-engine](crates/pdf-engine/src/lib.rs) 在 Windows 调用系统 WinRT 渲染器。桌面公式和图表使用 Rune 后台排版。[Web 和插件](web/embedded.js) 使用本地打包的 KaTeX、Mermaid、PDF.js Worker、字体和 CMaps。
- [app-ui](crates/app-ui/src/main.rs) 使用 [AppSpec / Cx / El](https://github.com/anomalyco/rune/blob/1639ef325b95073acc3ce4ea7971635aa06a8c1a/examples/hello/src/main.rs)，通过 `poll`、`Tx` 与后台唤醒驱动物理和输入。网格使用重复纹理，贝塞尔曲线使用 `canvas(Shape)` 和 `Path::cubic_to`。拖动和动画都从同一个世界坐标模型取值。
- [文件线程](crates/app-ui/src/storage.rs) 负责读取、校验和保存。关联 Markdown 按绝对路径去重，原始文件引用仍按文档中的写法保存。仅在主动保存时写入发生变化的文件。通过 `tempfile` 在同目录准备临时文件，核对原文后逐个原子替换，最后提交画布。

## 媒体驻留

### Web 和 Obsidian

- 图片图集把位置和纹理坐标保存在 GPU 实例缓冲中。视频更新时不重新提交静态图片。只含合批图片和视频且没有连线时，直接合成两个媒体层，省去额外的全屏 Rune 表面。其他场景只把未合批节点和连线交给 Rune。
- 在全景平移或上次光栅化比例的 90% 至 110% 之间缩放时，如果上次绘制的范围覆盖所需内容，就复用已有图层。视口露出此前裁剪过的内容、资源变化、屏幕密度变化或运动结束时重新绘制。移动中优先上传尚未显示的底图，静止后补近景细节。
- 同一画布内、同一路径且解析成同一 URL 的重复视频可共享静音循环解码。自动预览在移动中或长边不足 224 物理像素时最多更新 15 次/秒，近景最多 30 次/秒。停稳后超过 1024 物理像素的卡片切换到独立播放，缩回 768 像素以下可重新加入共享。交接时保留当前画面直到新帧可用。暂停、拖动进度、声音和画中画操作使该卡片保持独立。
- 不同视频各自播放。移动过程中直接使用浏览器原始视频层，避免同时生成额外的远景位图。画布交互的目标是 60 FPS，视频预览的更新频率与画布分开调度。[此前的对比报告](docs/paired-report.html)记录的是优化前版本，本轮仅做功能验证。

### Windows 原生版

[适配器](crates/app-ui/src/media.rs) 按视口相交性收集媒体。屏幕面积很小的节点仍进入需求集。同源引用合并并采用最大物理尺寸。视口和几何稳定时，播放帧只需更新现有句柄。

1. 用 `TexturePool::set_visible` 保护可见路径。384 MiB 是纹理估算软预算，超限时按最近可见时间回收屏外条目。播放器内部队列、驱动分配和准备中的纹理有额外开销。
2. 图片用 Rune `ImageCache::file_resized`、mip 和 `warm` 后台解码预上传。按分级使用 64 至 4096 像素的长边。平移和同档缩放直接比较借用的路径和清晰度，避免逐帧克隆路径。缩小时优先复用 mip，已有图片的清晰度更换延迟 140 毫秒，最多 96 个图片准备任务，其中替换任务最多占 48 个。动图目前只取首帧。
3. 视频长边达到 384 物理像素且可见源不超过 4 个时优先原生。播放后允许降到 256 像素或增到 6 路才切换。[Windows 后端](https://github.com/anomalyco/rune/blob/1639ef325b95073acc3ce4ea7971635aa06a8c1a/crates/rune-media-av/src/video/windows/mod.rs) 用 Media Foundation，支持的设备可以用 GPU 解码并共享 NV12 纹理。硬件能力受驱动和编码格式限制。
4. 低清或后备路线通过 FFmpeg 的 `-hwaccel auto` 请求硬解，按源帧率和 15、30、60 FPS 档位取低值，经过 RGBA 管道写入 `Pixels`。这一路有 CPU 内存传输。超过 6 路时轮换约一秒的片段，可见画面持续保留，单路更新率会下降。
5. 切换时保留上一张成功纹理，直到收到可用替代帧。首次加载还没有真实帧时需要等待解码。无效或缺失的媒体会显示错误。跨后端续播按时间戳估算，视频静音循环。

## 数据边界

- 保留节点绘制顺序、缺省与空数组的区别、自定义颜色原始字符串、未知扩展 JSON 值、Markdown 源文和已有 UTF-8 BOM。修改后的 JSON 会重新排版，空白、转义文本和对象键序可能变化。布局使用 `i64`，导入原版小数坐标时保存每个轴的原始数值，未改动的轴保留小数。
- 文件模型保留所有合法引用。运行时仅加载画布目录内的本地相对附件，拒绝目录穿越、网络路径和符号链接。位于 Obsidian 子目录的画布若使用库根相对路径，需要将相关文件按此目录结构组织。`subpath` 保留并显示，编辑范围仍为整篇 Markdown。
- 多文件保存逐个提交。预检发现外部修改时拒绝覆盖。操作系统在提交途中报错时，已成功提交的文件不会自动回滚。
- 三种格式互转使用扩展属性和 Excalidraw 的 `customData` 保留独有信息。JSON Canvas 中使用 `runeInk` 和 SVG 文件节点传递自由笔。原生 JSON `.excalidraw` 保留音视频文件路径，Obsidian 绘图 `.excalidraw.md` 使用带本地 Wiki 链接的 `embeddable`。优先用双后缀格式与原版交换可编辑嵌入。[字段映射和限制](crates/exchange/README.md)
- 浏览器的“保存”生成下载文件，使用 `runeBrowser` v1 携带附件，内嵌上限为 96 MiB。建议跨软件迁移使用文档菜单的“下载含附件的 ZIP”，解压后保留相对目录。打开外部文件时请同时选取其附件。浏览器把 JSON 物化为 JavaScript 数值，超出安全整数范围的插件数值可能失去精度。

## 构建 Web 和插件

需要 Rust 的 `wasm32-unknown-unknown` 标准库、与锁定版本相同的 wasm-bindgen CLI 0.2.127、Bun 和 Node 22。首次构建按 `package-lock.json` 安装项目依赖。若本机已在 `target/rust-1.100.1` 解压独立工具链且有 `target/local.toml`，可用 `./target/rust-1.100.1/bin/cargo.exe --config target/local.toml` 替换下面的 cargo。

```powershell
npm ci --no-audit --no-fund
bun tools/build-core.mjs
bun tools/build-surface.mjs
node tools/make-md-example.mjs
node tools/make-embed-example.mjs
bun tools/build.mjs
npm run lint
npm test
bun test crates/web-core/core.test.mjs
bun obsidian/smoke.mjs --bundle
```

网页位于 `dist/web`，Obsidian 插件位于 `dist/obsidian/rune-canvas`，Morz 原生插件位于 `dist/morz/rune-canvas`。源码目录下的 `obsidian/main.js` 与 `morz/main.js` 仍带模块导入，安装时请使用 dist 内的成品。Windows 完成 release 构建后运行 `./tools/package.ps1` 生成四份压缩包。已有同名 ZIP 时，使用 `-Repack` 同时备份旧版并发布新版。

## 验证与测帧

```powershell
cargo build --locked --workspace --tests
cargo test --locked --workspace
cargo test --locked --workspace -- --include-ignored --test-threads=1
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets --no-deps -- -D warnings
```

第三条命令还运行依赖 FFmpeg 的双路、七路解码测试。格式和静态检查需要 rustfmt 与 Clippy。应用测试会创建独立的临时文档，将输入发送给真实 Rune Runtime，校验编辑、任务切换、保存冲突、按键、惯性相机和文件切换。

```powershell
cargo build --release --locked --features rune/tooling
./target/release/rune-canvas.exe --snap target/preview.png --scale 1 --at 2 --realtime
./target/release/rune-canvas.exe --script examples/motion.json --snap target/zoom.png --scale 1 --at 1.8 --realtime
./tools/measure.ps1
```

最后一条命令在 Windows 上创建四个独立的 640×360、30 FPS 视频源，回放拖动与缩放，600 次提交后自动关闭窗口。日志写到新建的 `target/trace-*`。统计来自 Rune 原生 CPU 提交时间，显示器实际呈现和硬件解码命中率需另行测量。详见[本机记录](docs/performance.md)。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。所集成第三方组件与字体的许可声明见 [docs/THIRD-PARTY.txt](docs/THIRD-PARTY.txt)。
