// node tools/build.mjs。顺序构建 Obsidian 插件与完整离线独立 Web 版。
import { buildPlugin } from './build-plugin.mjs'
import { buildWeb } from './build-web.mjs'

await buildPlugin()
await buildWeb()
