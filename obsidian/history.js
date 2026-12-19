import { MAX_HISTORY, appendHistory, hashDocKey, makeEntry, normalizeEntries } from "../web/history.js";

/**
 * Obsidian 插件端画布历史存储。
 * 持久化在插件配置目录 `<configDir>/plugins/<id>/history/<hash>.json`，
 * 不污染库目录、不拖慢 data.json 启动；未命名画布暂存内存。
 */
export function createVaultHistory(plugin, limit = MAX_HISTORY) {
  const queues = new Map();
  const memory = new Map();
  let dirReady = false;

  function dirPath() {
    const config = plugin.app?.vault?.configDir;
    const id = plugin.manifest?.id || "rune-canvas";
    return config ? `${config}/plugins/${id}/history` : null;
  }

  function filePath(docPath) {
    const base = dirPath();
    return base ? `${base}/${hashDocKey(docPath)}.json` : null;
  }

  function adapter() {
    return plugin.app?.vault?.adapter ?? null;
  }

  function serialize(key, task) {
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.then(task, task);
    queues.set(key, next.finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    }));
    return next;
  }

  async function ensureDir(io) {
    if (dirReady) return;
    const base = dirPath();
    if (!base) return;
    if (!(await io.exists(base))) {
      await io.mkdir(base);
    }
    dirReady = true;
  }

  async function readEntries(key, persistent) {
    if (!persistent) return normalizeEntries(memory.get(key), limit);
    const io = adapter();
    const target = filePath(key);
    if (!io || !target) return normalizeEntries(memory.get(key), limit);
    try {
      if (!(await io.exists(target))) return [];
      const raw = await io.read(target);
      const parsed = JSON.parse(raw);
      return normalizeEntries(Array.isArray(parsed) ? parsed : parsed?.entries, limit);
    } catch {
      return [];
    }
  }

  async function writeEntries(key, entries, persistent) {
    if (!persistent) {
      if (entries.length) memory.set(key, entries);
      else memory.delete(key);
      return;
    }
    const io = adapter();
    const target = filePath(key);
    if (!io || !target) {
      if (entries.length) memory.set(key, entries);
      else memory.delete(key);
      return;
    }
    if (!entries.length) {
      if (await io.exists(target)) await io.remove(target);
      return;
    }
    await ensureDir(io);
    await io.write(target, JSON.stringify({ version: 1, path: key, entries }));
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
      if (!oldPath || !newPath || oldPath === newPath) return;
      const io = adapter();
      if (!io) return;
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
