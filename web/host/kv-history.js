// 双插件宿主共享异步历史快照仓库（带按文档键串行队列与未命名画布内存回退）。
import { MAX_HISTORY, appendHistory, makeEntry, normalizeEntries } from '../history.js'

/**
 * 基于轻量持久化读写驱动创建历史仓库：
 * - driver.canPersist(): boolean
 * - driver.read(key): Promise<unknown>
 * - driver.write(key, payloadOrNull): Promise<void>（payload 为 null 时删除持久化记录）
 */
export function createKvHistoryStore(driver, limit = MAX_HISTORY) {
  const queues = new Map()
  const memory = new Map()

  function serialize(key, task) {
    const prev = queues.get(key) || Promise.resolve()
    const next = prev.then(task, task)
    queues.set(key, next.finally(() => {
      if (queues.get(key) === next) queues.delete(key)
    }))
    return next
  }

  function usePersistent(persistent) {
    return Boolean(persistent && driver?.canPersist?.())
  }

  async function readEntries(key, persistent) {
    if (!usePersistent(persistent)) return normalizeEntries(memory.get(key), limit)
    try {
      const parsed = await driver.read(key)
      if (parsed == null) return []
      return normalizeEntries(Array.isArray(parsed) ? parsed : parsed?.entries, limit)
    } catch {
      return []
    }
  }

  async function writeEntries(key, entries, persistent) {
    if (!usePersistent(persistent)) {
      if (entries.length) memory.set(key, entries)
      else memory.delete(key)
      return
    }
    if (!entries.length) {
      await driver.write(key, null)
      return
    }
    await driver.write(key, { version: 1, path: key, entries })
  }

  return {
    list(key, persistent = true) {
      return serialize(key, () => readEntries(key, persistent))
    },
    record(key, board, source = 'manual', persistent = true, now = Date.now()) {
      return serialize(key, async () => {
        const current = await readEntries(key, persistent)
        const entry = makeEntry(board, source, now)
        const { entries, added } = appendHistory(current, entry, limit)
        if (added) await writeEntries(key, entries, persistent)
        return { entries, added, entry: added ? entry : current[0] }
      })
    },
    remove(key, id, persistent = true) {
      return serialize(key, async () => {
        const current = await readEntries(key, persistent)
        const entries = current.filter(item => item.id !== id)
        await writeEntries(key, entries, persistent)
        return entries
      })
    },
    clear(key, persistent = true) {
      return serialize(key, async () => {
        await writeEntries(key, [], persistent)
        return []
      })
    },
    async rename(oldPath, newPath) {
      if (!oldPath || !newPath || oldPath === newPath || !driver?.canPersist?.()) return
      await serialize(oldPath, async () => {
        const entries = await readEntries(oldPath, true)
        if (!entries.length) return
        await serialize(newPath, async () => {
          const existing = await readEntries(newPath, true)
          const merged = existing.length ? existing : entries
          await writeEntries(newPath, merged, true)
        })
        await writeEntries(oldPath, [], true)
      })
    },
    dropMemory(key) {
      memory.delete(key)
    },
  }
}
