# 画布和 Excalidraw 文档交换

`exchange` 在内存中处理 [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/)、[Excalidraw JSON v2](https://docs.excalidraw.com/docs/codebase/json-schema) 和 [Obsidian Excalidraw Markdown](https://github.com/zsviczian/obsidian-excalidraw-plugin/blob/master/src/shared/ExcalidrawData.ts)。文件路径解析和二进制读写交给宿主，模块不会发起网络请求。

**原生字段和编辑**

- 节点、边的 `excalidraw` 和 `excalidrawBoundText` 保存原生形状、绑定文字和扩展字段。`runeExcalidraw` 保存来源头、文件、顺序和原生笔迹。`runeExcalidrawMd` 记录 Markdown 的前后文、索引、换行和压缩方式。
- JSON Canvas 的上下层按数组顺序绘制。Excalidraw 的 [frame](https://docs.excalidraw.com/docs/codebase/frames) 反向排序，先放子项再放框。连接的两端有有效绑定时转为边，其余折线使用能独立移动的图元。
- 原生 `freedraw` 与 `runeInk` 互转，保留采样顺序和压感。原生没有记录笔速时按每秒 60 次采样估计时间。
- 本地音视频在 Markdown 中用 `embeddable` 和 Wiki 链接。旧版非文字锚点、`Element Links` 均可读入。图片由 `Embedded Files` 引用或从 Drawing 的 `files` 解码。宿主用 `excalidraw_md_references` 取逻辑路径，移动文件后同步修改节点并调用 `remap_images`。绝不能把输入的路径或 ID 当作已授权的磁盘地址。
- Obsidian Bases 在 JSON Canvas 使用 `file` 节点，文件名和视图分别放在 `file` 和 `subpath`。例如 `项目/阅读.base` 配合 `#待阅读`，在绘图 Markdown 中对应 `embeddable` 的 `[[项目/阅读.base#待阅读]]`。同一文件可引用不同视图。独立 Excalidraw JSON 使用带有 `customData` 的文件路径文字，也保留已有的原生嵌入。迁移时请带上 `.base` 文件及被它查询的笔记，画布中没有静态数据库截图。

**可编辑的嵌入物**

`embed(&node)` 读取嵌入参数，`set_embed(&mut node, value)` 校验和同步字段。用 `make_embed` 新建。下面列出节点 `runeEmbed` 扩展的三种形式。

```json
[
  {"type":"latex","source":"x^2+y^2=r^2"},
  {"type":"mermaid","source":"graph TD\n  A-->B"},
  {"type":"pdf","file":"资料/图册.pdf","page":3,"rect":[32,48,310,496]}
]
```

- 公式和 Mermaid 使用 `text` 节点，同步 `text` 字段中的源码。已有 JSON Canvas 编辑器能直接更改正文。LaTeX 源码不含两端的 `$$`，单个源码上限为 1 MiB。
- PDF 用 `file` 节点，页码从 1 开始，`rect` 为可选的左、下、右、上边界，使用 PDF 页坐标。保留 `subpath` 中其他选区参数。例中的片段为 `#page=3&rect=32,48,310,496`。同一附件的多个页或裁剪视图可有各自的 `fileId`。
- 在插件格式中，三种嵌入物均写成 `image`。公式写入 `Embedded Files` 的 `fileId: $$源码$$`，Mermaid 写入 `customData.mermaidText`，PDF 用带页码的 Wiki 引用。若外部工具已将流程图展开为普通图形且未保留 Mermaid 源码，导入时继续以独立图形编辑。
- 独立 `.excalidraw` 中没有对应专用图元时导出可读文字和元素级 `customData`。第三方工具清除这些兼容字段会影响恢复。独立 `.canvas` 直接保存源码、PDF 路径和页码，无需额外的 PNG 快照。

**验证**

```powershell
cargo test --locked -p exchange
```

[格式往返](tests/roundtrip.rs)、[Markdown](tests/markdown.rs)、[媒体](tests/markdown_media.rs) 和 [公式、图表及 PDF](tests/embeds.rs) 分别测试源字段保留和编辑后的结果。压缩实现按 UTF-16 码元与 LZ-String 交换数据。Markdown 外围内容上限 16 MiB，解压后的 Drawing 上限 128 MiB，整份笔记与插件索引分别限制为 224 MiB 和 20 万条。
