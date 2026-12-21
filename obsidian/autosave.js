import { normalizePreferences } from '../web/preferences.js';
import { delayCall, stopDelay } from '../web/timers.js';

/** 每个画布视图独立调度。只有编辑事件可以建立待保存任务，切页和恢复草稿本身不能。 */
export function autosave(view) {
  let pending, timer, generation = 0;
  let saving = false, paused = false, destroyed = false;

  const target = () => view.root?.ownerDocument;

  function cancel() {
    stopDelay(target(), timer);
    timer = pending = undefined;
  }

  function reset() {
    generation++;
    paused = false;
    cancel();
  }

  function prefs() {
    return normalizePreferences(view.studio?.preferences?.() ?? view.plugin.preferences);
  }

  function current(job) {
    return !destroyed && generation === job.generation && view.isReady() &&
      view.document === job.document && view.document.source?.file === job.file &&
      view.studio === job.studio && prefs().saveMode === job.mode;
  }

  function schedule(ms) {
    stopDelay(target(), timer);
    timer = delayCall(target(), flush, ms);
    timer?.unref?.();
  }

  async function flush() {
    timer = undefined;
    const job = pending;
    if (!job || !current(job)) return cancel();
    if (saving) {
      job.due = true;
      return;
    }
    const { studio } = job;
    if (!view.busy && !studio.isDirty()) return cancel();
    // 只等待暂时不能写入的状态。恢复草稿的保护由工作室持续到首次手动保存。
    if (view.busy || studio.isRecording() || !studio.canAutoSave()) {
      schedule(job.wait);
      job.wait = Math.min(5000, job.wait * 2);
      return;
    }

    pending = undefined;
    saving = true;
    let saved = false;
    let unexpectedError = null;
    try {
      saved = await studio.saveAuto();
    } catch (error) {
      // 定时器不能泄露未捕获的异步异常，同时交给视图展示明确的失败原因。
      unexpectedError = error;
    } finally {
      saving = false;
    }
    if (!saved && current(job)) {
      const transient = !unexpectedError && !studio.lastSaveError?.() &&
        (view.busy || studio.isRecording() || studio.isBusy?.() || !studio.canAutoSave());
      if (transient) {
        if (!pending) {
          pending = job;
          schedule(job.wait);
          job.wait = Math.min(5000, job.wait * 2);
        } else if (pending.due) {
          schedule(0);
        }
        return;
      }
      paused = true;
      cancel();
      if (unexpectedError) {
        studio.reportSaveError?.(unexpectedError, true);
      }
    } else if (pending?.due) {
      // 只补上已经到期的请求，保留保存期间末次输入尚未走完的等待时间。
      schedule(0);
    }
  }

  function changed() {
    cancel();
    if (destroyed || paused || !view.isReady()) return;
    const preferences = prefs();
    const mode = preferences.saveMode;
    if (mode !== 'idle' && mode !== 'blur') return;
    const { document, studio } = view;
    if (studio.isRecovered?.()) return;
    const file = document?.source?.file;
    if (!file) return;
    // 正在写入时，撤销可能暂时回到旧基线。待写入结束后再以实际落盘版本判断。
    if (!saving && !view.busy && !studio.isDirty()) return;
    pending = { generation, mode, document, studio, file, wait: 250 };
    if (mode === 'idle') schedule(preferences.saveDelay * 1000);
  }

  function leave() {
    if (pending?.mode === 'blur' && timer === undefined && !pending.due) schedule(0);
  }

  function destroy() {
    destroyed = true;
    reset();
  }

  return { changed, leave, reset, destroy, isPaused: () => paused };
}
