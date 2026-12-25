import { MAX_HISTORY, hashDocKey } from "../web/history.js";
import { createKvHistoryStore } from "../web/host/kv-history.js";

/**
 * Obsidian 插件端画布历史存储。
 * 持久化在插件配置目录 `<configDir>/plugins/<id>/history/<hash>.json`，
 * 不污染库目录、不拖慢 data.json 启动；未命名画布暂存内存。
 */
export function createVaultHistory(plugin, limit = MAX_HISTORY) {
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

  async function ensureDir(io) {
    if (dirReady) return;
    const base = dirPath();
    if (!base) return;
    if (!(await io.exists(base))) await io.mkdir(base);
    dirReady = true;
  }

  return createKvHistoryStore({
    canPersist: () => Boolean(adapter() && dirPath()),
    async read(key) {
      const io = adapter();
      const target = filePath(key);
      if (!io || !target || !(await io.exists(target))) return null;
      return JSON.parse(await io.read(target));
    },
    async write(key, payload) {
      const io = adapter();
      const target = filePath(key);
      if (!io || !target) return;
      if (payload == null) {
        if (await io.exists(target)) await io.remove(target);
        return;
      }
      await ensureDir(io);
      await io.write(target, JSON.stringify(payload));
    },
  }, limit);
}
