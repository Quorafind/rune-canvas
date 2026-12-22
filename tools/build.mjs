// node tools/build.mjs。顺序构建 Obsidian 插件、Morz 原生插件与完整离线独立 Web 版。
import { buildPlugin } from './build-plugin.mjs'
import { buildMorz } from './build-morz.mjs'
import { buildWeb } from './build-web.mjs'

await buildPlugin()
await buildMorz()
await buildWeb()
