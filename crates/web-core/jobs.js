import * as wasm from '../../web/generated/bindings.js'

export const encode = value => typeof value === 'string' ? value : JSON.stringify(value)

// 统一后台 Worker 与无界面工具的输入格式。大文档的 JSON 编解码也留在 Worker。
export function runJob(op, [source, option, compressed]) {
  switch (op) {
    case 'arrange': return wasm.arrange_items(source, option, encode(compressed))
    case 'toggle': return wasm.toggle_task(source, option)
    case 'parse': return JSON.parse(wasm.parse_markdown(source, option))
    case 'readDrawing': return JSON.parse(wasm.from_excalidraw_md(source))
    case 'writeDrawing': return wasm.to_excalidraw_md(encode(source), encode(option), compressed)
    default: throw new Error('不支持的文档操作')
  }
}
