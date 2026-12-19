/** 优先使用目标窗口的定时器与宿主对象（兼容 Obsidian 独立弹出窗口）。 */
export function hostWindow(target) {
  const win = target?.defaultView ?? target
  if (win && typeof win.setTimeout === 'function') return win
  return window
}

export function hostGlobal(target) {
  return target?.defaultView ?? target ?? window
}

export function delayCall(target, fn, ms, ...args) {
  return hostWindow(target).setTimeout(fn, ms, ...args)
}

export function stopDelay(target, id) {
  hostWindow(target).clearTimeout(id)
}
