import { normalizePreferences } from "../web/preferences.js";

/**
 * Morz 自动保存调度器：全部通过 ctx.timers 管理定时器，停用插件时宿主自动回收。
 */
export function createMorzAutosave(ctx, view) {
  let pending, timer, generation = 0;
  let saving = false, paused = false, destroyed = false;

  function clearTimer() {
    if (timer !== undefined) {
      ctx.timers?.clear?.(timer);
      timer = undefined;
    }
  }

  function cancel() {
    clearTimer();
    pending = undefined;
  }

  function reset() {
    generation++;
    paused = false;
    cancel();
  }

  function prefs() {
    return normalizePreferences(view.studio?.preferences?.() ?? view.getPreferences());
  }

  function current(job) {
    return !destroyed && generation === job.generation && view.isReady() &&
      view.document === job.document && view.document?.source?.path === job.path &&
      view.studio === job.studio && prefs().saveMode === job.mode;
  }

  function schedule(ms) {
    clearTimer();
    timer = ctx.timers.setTimeout(() => {
      timer = undefined;
      void flush();
    }, ms);
  }

  async function flush() {
    const job = pending;
    if (!job || !current(job)) return cancel();
    if (saving) {
      job.due = true;
      return;
    }
    const { studio } = job;
    if (!view.busy && !studio.isDirty()) return cancel();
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
      schedule(0);
    }
  }

  function changed() {
    cancel();
    if (destroyed || paused || !view.isReady()) return;
    const preferences = prefs();
    const mode = preferences.saveMode;
    if (mode !== "idle" && mode !== "blur") return;
    const { document, studio } = view;
    if (studio.isRecovered?.()) return;
    const path = document?.source?.path;
    if (!path) return;
    if (!saving && !view.busy && !studio.isDirty()) return;
    pending = { generation, mode, document, studio, path, wait: 250 };
    if (mode === "idle") schedule(preferences.saveDelay * 1000);
  }

  function leave() {
    if (pending?.mode === "blur" && timer === undefined && !pending.due) schedule(0);
  }

  function destroy() {
    destroyed = true;
    reset();
  }

  return { changed, leave, reset, destroy, isPaused: () => paused };
}
