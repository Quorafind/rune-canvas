import { MAX_HISTORY, hashDocKey } from "../web/history.js";
import { createKvHistoryStore } from "../web/host/kv-history.js";

/**
 * Morz 插件端画布历史存储。
 * 持久化到 ctx.storage.scope("history")（默认设备级隔离，不污染用户库目录，卸载自动清除）；
 * 未命名画布暂存内存。
 */
export function createMorzHistory(ctx, limit = MAX_HISTORY) {
  const store = ctx?.storage?.scope?.("history") ?? null;
  const storageKey = (docPath) => "doc:" + hashDocKey(docPath);

  return createKvHistoryStore({
    canPersist: () => Boolean(store),
    read: (key) => store.get(storageKey(key)),
    write: (key, payload) => (payload == null ? store.remove(storageKey(key)) : store.set(storageKey(key), payload)),
  }, limit);
}
