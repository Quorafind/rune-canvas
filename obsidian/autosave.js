import { createAutosaveController } from '../web/host/autosave.js';
import { delayCall, stopDelay } from '../web/timers.js';

/** 每个画布视图独立调度。只有编辑事件可以建立待保存任务，切页和恢复草稿本身不能。 */
export function autosave(view) {
  const target = () => view.root?.ownerDocument;
  return createAutosaveController({
    getPreferences: () => view.plugin.preferences,
    isReady: () => view.isReady(),
    isBusy: () => view.busy,
    getDocument: () => view.document,
    getStudio: () => view.studio,
    getSourceKey: (doc) => doc?.source?.file,
    scheduleTimer: (fn, ms) => {
      const id = delayCall(target(), fn, ms);
      id?.unref?.();
      return id;
    },
    clearTimer: (id) => stopDelay(target(), id),
  });
}
