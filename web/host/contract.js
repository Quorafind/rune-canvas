// StudioHost 显式契约规范化层：
// 将散落的宿主可选能力收敛为显式字段，并用事件回调替代对传入 host 对象的反向篡改。

/**
 * 规范化传入 mount(root, host, core, navigation) 的宿主适配器对象。
 * 保持对所有历史散装属性 100% 向后兼容，同时提供只读保护与干净的子画布变更通知机制。
 */
export function normalizeHost(rawHost) {
  const source = rawHost && typeof rawHost === 'object' ? rawHost : {}
  const nestedListeners = new Set()

  const host = Object.create(source)
  host.readOnly = Boolean(source.readOnly)
  host.onNestedAssetChanged = listener => {
    if (typeof listener !== 'function') return () => {}
    nestedListeners.add(listener)
    return () => nestedListeners.delete(listener)
  }
  host.emitNestedAssetChanged = () => {
    for (const listener of [...nestedListeners]) listener()
    if (typeof source.nestedChanged === 'function') source.nestedChanged()
  }
  // 向后兼容 web/browser.js 通过原 host.nestedChanged() 触发子画布资产刷新，
  // 通过闭包桥接而不污染其他未声明属性。
  if (source.openNested && !source.nestedChanged) {
    source.nestedChanged = () => {
      for (const listener of [...nestedListeners]) listener()
    }
  }
  return host
}
