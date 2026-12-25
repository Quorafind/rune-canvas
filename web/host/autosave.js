// 双插件宿主（Obsidian / Morz）共享自动保存状态机。
// 仅负责防抖、指数退避与生命周期隔离，具体定时器与文件标识由调用方注入。
import { normalizePreferences } from '../preferences.js'

export function createAutosaveController({
  getPreferences,
  isReady,
  isBusy,
  getDocument,
  getStudio,
  getSourceKey,
  scheduleTimer,
  clearTimer,
}) {
  let pending, timer, generation = 0
  let saving = false, paused = false, destroyed = false

  function stop() {
    if (timer !== undefined) {
      clearTimer(timer)
      timer = undefined
    }
  }

  function cancel() {
    stop()
    pending = undefined
  }

  function reset() {
    generation++
    paused = false
    cancel()
  }

  function prefs() {
    return normalizePreferences(getStudio()?.preferences?.() ?? getPreferences?.())
  }

  function current(job) {
    return !destroyed && generation === job.generation && Boolean(isReady?.()) &&
      getDocument() === job.document && getSourceKey(getDocument()) === job.sourceKey &&
      getStudio() === job.studio && prefs().saveMode === job.mode
  }

  function schedule(ms) {
    stop()
    timer = scheduleTimer(() => {
      timer = undefined
      void flush()
    }, ms)
  }

  async function flush() {
    const job = pending
    if (!job || !current(job)) return cancel()
    if (saving) {
      job.due = true
      return
    }
    const { studio } = job
    const busy = Boolean(isBusy?.())
    if (!busy && !studio.isDirty()) return cancel()
    // 仅等待暂时不可写入状态；恢复草稿保护由 studio 持续到首次手动保存。
    if (busy || studio.isRecording() || !studio.canAutoSave()) {
      schedule(job.wait)
      job.wait = Math.min(5000, job.wait * 2)
      return
    }

    pending = undefined
    saving = true
    let saved = false
    let unexpectedError = null
    try {
      saved = await studio.saveAuto()
    } catch (error) {
      unexpectedError = error
    } finally {
      saving = false
    }
    if (!saved && current(job)) {
      const transient = !unexpectedError && !studio.lastSaveError?.() &&
        (Boolean(isBusy?.()) || studio.isRecording() || studio.isBusy?.() || !studio.canAutoSave())
      if (transient) {
        if (!pending) {
          pending = job
          schedule(job.wait)
          job.wait = Math.min(5000, job.wait * 2)
        } else if (pending.due) {
          schedule(0)
        }
        return
      }
      paused = true
      cancel()
      if (unexpectedError) {
        studio.reportSaveError?.(unexpectedError, true)
      }
    } else if (pending?.due) {
      schedule(0)
    }
  }

  function changed() {
    cancel()
    if (destroyed || paused || !isReady?.()) return
    const preferences = prefs()
    const mode = preferences.saveMode
    if (mode !== 'idle' && mode !== 'blur') return
    const document = getDocument()
    const studio = getStudio()
    if (!studio || studio.isRecovered?.()) return
    const sourceKey = getSourceKey(document)
    if (!sourceKey) return
    if (!saving && !isBusy?.() && !studio.isDirty()) return
    pending = { generation, mode, document, studio, sourceKey, wait: 250 }
    if (mode === 'idle') schedule(preferences.saveDelay * 1000)
  }

  function leave() {
    if (pending?.mode === 'blur' && timer === undefined && !pending.due) schedule(0)
  }

  function destroy() {
    destroyed = true
    reset()
  }

  return { changed, leave, reset, destroy, isPaused: () => paused }
}
