/**
 * 插件端（Obsidian / Morz）共享轻量表面桩：
 * 跳过独立 Web 版 7+ MB 的 Rune WASM 表面，直接交由视口 DOM 虚拟化 + WebGL2 图片图集 + SVG 视口裁剪连线渲染。
 */
export function runeSurface(stage, s) {
  let disposed = false
  function draw() {
    if (disposed || !s.w || !s.h) return
    const backend = s.imagesBatched ? 'webgl2-media' : 'compat'
    if (stage.dataset.renderer !== backend) stage.dataset.renderer = backend
  }
  return {
    draw,
    active: () => false,
    destroy() {
      disposed = true
    },
  }
}
