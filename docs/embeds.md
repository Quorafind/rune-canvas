# Rune Canvas 0.3.0 · 公式、Mermaid 和 PDF 页面

在画布上双击公式、图表或 PDF，就能修改源码、换页或重新裁剪。**每个 PDF 节点独立记住页码和裁剪范围**。修改一张卡片不会影响同一文件的其他卡片，也不会改写原 PDF。

![画布左侧为平均光照公式和采样流程图，右侧为同一 PDF 的第 2 页和第 3 页局部](embeds.png)

## 打开示例

示例“山谷里的光线”有 [JSON Canvas 版](../examples/Embeds.canvas) 和 [Excalidraw Markdown 版](../examples/Embeds.excalidraw.md)，共用 [三页 PDF](../examples/media/pages.pdf)。想与原版 Excalidraw 交替编辑时，选 `.excalidraw.md`。

- **Windows**　解压完整便携包，在左上角文档菜单打开 `examples/Embeds.excalidraw.md`，也可以把它拖到窗口。保留旁边的 `media` 目录。试改前可先另存一份副本。
- **Web**　在网页地址末尾加 `#embeds` 打开内置示例。打开自己电脑上的画布时，请同时选择画布和它引用的 PDF。跨设备迁移可用文档菜单中的“下载含附件的 ZIP”，再解压并保留相对目录。
- **Obsidian 桌面插件**　把示例和 `media/pages.pdf` 按原目录结构放入同一笔记库。在文件列表右键绘图，选“用 Rune Canvas 打开”。[插件安装和文件操作](../obsidian/README.md)

## 插入和编辑

点左上角文档名旁的箭头，选择“插入公式”“插入 Mermaid”或“插入 PDF 页面”。已有节点可以双击，或选中后用浮动工具栏的编辑按钮。

**公式**　直接输入 LaTeX 表达式，省略两侧的 `$$`。示例中的平均光照公式可以写成

```tex
\overline{I}=\frac{1}{T}\int_{0}^{T} I(t)\,dt
```

**Mermaid**　从图表类型开始输入，省略 Markdown 代码围栏。下面的三步流程可以直接粘贴到编辑器中。

```text
flowchart LR
    A[采样] --> B[积分]
    B --> C[比较]
```

输入时可查看实时预览。按 Enter 换行，按 Ctrl+Enter 或点击“应用”提交，macOS 使用 Command+Enter。Windows 新建时按钮显示“插入画布”，修改已有节点时显示“应用更改”。按 Esc 取消草稿。**应用后还需保存画布**。

**PDF 页面**　可用文档菜单选择本地 PDF，也可以直接拖入。双击页面后按以下步骤操作。

1. 输入从 1 开始的页码，或点击前后翻页箭头。Windows 也可按 PageUp、PageDown。
2. 在整页预览上拖出矩形，拖动四角微调。也可按输入框的边界名称填写数值。坐标以旋转前的 PDF 页面左下方为原点，单位为 PDF 点，与画布缩放倍率无关。
3. 要清除裁剪，点 Windows 的“恢复整页”或 Web、插件的“还原整页”。确认预览后应用并保存。

![Windows PDF 页面编辑器，可在原页框选或逐项填写边界](page-editor.png)

例如，示例的右下卡片指向 `media/pages.pdf#page=3&rect=28,281,571,384`。文件里的四个数依次表示左、下、右、上边界。想同时对照整页和局部，可以复制这张卡片，在副本中恢复整页。

![缩小到 45% 后，公式、流程图、整页和裁剪区域仍可见](embeds-zoom.png)

## 和原版 Excalidraw 交替编辑

在 Rune 中保存 `.excalidraw.md`，再用标签栏的“用原版 Excalidraw 打开”切换。原版修改后先保存，再回到 Rune 检查。若两边都已有未保存改动，先将其中一份另存，避免丢失任一版本。

在 Obsidian 测试库中，用原版 Excalidraw 2.6.0 验证了以下操作。

- 原版把流程图改为“记录 → 计算 → 原版回写”并保存，Rune 重新打开后读到了修改。随后在 Rune 将一个 PDF 节点从第 1 页改到第 2 页，另一个节点仍显示第 3 页的原裁剪范围。
- 对[原版修改并保存的绘图](../crates/exchange/tests/obsidian-edited-2.6.0.excalidraw.md)连续做三轮读取和写回，逐轮对比解压后的完整 Drawing JSON，9 个图元的顺序、坐标、绑定、标签和版本均保持一致。[回归测试](../crates/exchange/tests/edited_scene.rs)
- 另用[原版独立创建的绘图](../crates/exchange/tests/obsidian-pdf-2.6.0.excalidraw.md)验证两条公式和一个 PDF 页面。第 2 页的页码、位置、尺寸和文件引用在重写后保持一致。

## 兼容范围

- **渲染差异**　Windows 使用 Rune 的公式和图表排版以及系统 PDF 渲染器。Web 和插件使用本地打包的 KaTeX、Mermaid 和 PDF.js。不同端支持的命令、图表类型、字体和布局可能不同。Web 和插件会拒绝图表中的外链、脚本和初始化配置。出现预览错误时，请先用上方短例检查，再逐段加入自己的内容。
- **可编辑性**　原版若已把流程图展开成独立图形且没有保留 Mermaid 源码，Rune 会保留这些图形，无法反推出原始源码。独立的 `.excalidraw` 缺少对应原生类型时会以源码或文件路径文字展示，借助 `customData` 恢复编辑信息。其他 JSON Canvas 阅读器也可能只显示正文或文件引用。
- **保存范围**　试验比较的是解压后 JSON 的字段和值。空白、键序和压缩结果可能变化。第三方软件清除扩展字段、移动附件或改写文件引用，都可能影响恢复。详见[格式和字段说明](../crates/exchange/README.md)。
