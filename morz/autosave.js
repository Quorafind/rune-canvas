import { createAutosaveController } from "../web/host/autosave.js";

/**
 * Morz 自动保存调度器：全部通过 ctx.timers 管理定时器，停用插件时宿主自动回收。
 */
export function createMorzAutosave(ctx, view) {
  return createAutosaveController({
    getPreferences: () => view.getPreferences(),
    isReady: () => view.isReady(),
    isBusy: () => view.busy,
    getDocument: () => view.document,
    getStudio: () => view.studio,
    getSourceKey: (doc) => doc?.source?.path,
    scheduleTimer: (fn, ms) => ctx.timers.setTimeout(fn, ms),
    clearTimer: (id) => ctx.timers?.clear?.(id),
  });
}
