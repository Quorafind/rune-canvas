import { MAX_HISTORY, appendHistory, hashDocKey, makeEntry, normalizeEntries } from "../web/history.js";

/**
 * Morz 插件端画布历史存储。
 * 持久化到 ctx.storage.scope("history")（默认设备级隔离，不污染用户库目录，卸载自动清除）；
 * 未命名画布暂存内存。
 */
export function createMorzHistory(ctx, limit = MAX_HISTORY) {
  const store = ctx?.storage?.scope?.("history") ?? null;
  const queues = new Map();
  const memory = new Map();

  function storageKey(docPath) {
    return "doc:" + hashDocKey(docPath);
  }

  function serialize(key, task) {
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.then(task, task);
    queues.set(key, next.finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    }));
    return next;
  }

  async function readEntries(key, persistent) {
    if (!persistent || !store) return normalizeEntries(memory.get(key), limit);
    try {
      const parsed = await store.get(storageKey(key));
      return normalizeEntries(Array.isArray(parsed) ? parsed : parsed?.entries, limit);
    } catch {
      return [];
    }
  }

  async function writeEntries(key, entries, persistent) {
    if (!persistent || !store) {
      if (entries.length) memory.set(key, entries);
      else memory.delete(key);
      return;
    }
    const target = storageKey(key);
    if (!entries.length) {
      await store.remove(target);
      return;
    }
    await store.set(target, { version: 1, path: key, entries });
  }

  return {
    list(key, persistent = true) {
      return serialize(key, () => readEntries(key, persistent));
    },
    record(key, board, source = "manual", persistent = true, now = Date.now()) {
      return serialize(key, async () => {
        const current = await readEntries(key, persistent);
        const entry = makeEntry(board, source, now);
        const { entries, added } = appendHistory(current, entry, limit);
        if (added) await writeEntries(key, entries, persistent);
        return { entries, added, entry: added ? entry : current[0] };
      });
    },
    remove(key, id, persistent = true) {
      return serialize(key, async () => {
        const current = await readEntries(key, persistent);
        const entries = current.filter((item) => item.id !== id);
        await writeEntries(key, entries, persistent);
        return entries;
      });
    },
    clear(key, persistent = true) {
      return serialize(key, async () => {
        await writeEntries(key, [], persistent);
        return [];
      });
    },
    async rename(oldPath, newPath) {
      if (!oldPath || !newPath || oldPath === newPath || !store) return;
      await serialize(oldPath, async () => {
        const entries = await readEntries(oldPath, true);
        if (!entries.length) return;
        await serialize(newPath, async () => {
          const existing = await readEntries(newPath, true);
          const merged = existing.length ? existing : entries;
          await writeEntries(newPath, merged, true);
        });
        await writeEntries(oldPath, [], true);
      });
    },
    dropMemory(key) {
      memory.delete(key);
    },
  };
}
