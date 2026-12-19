// 为无 DOM 的 Node 单元测试补齐浏览器/Obsidian 全局 window 引用，兼容 t.mock.timers。
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis
}
