/** 画布历史快照工具与浏览器端 IndexedDB 存储。零第三方依赖，内容去重、上限裁剪。 */
export const MAX_HISTORY = 30

const SOURCE_LABELS = {
  auto: '自动保存',
  manual: '手动保存',
  checkpoint: '手动快照',
  backup: '回档前备份',
}

let entrySeq = 0

export function sourceLabel(source) {
  return SOURCE_LABELS[source] || '版本快照'
}

export function summarizeBoard(board) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes.length : 0
  const edges = Array.isArray(board?.edges)
    ? board.edges.filter(edge => edge && edge.fromNode !== edge.toNode).length
    : 0
  const strokes = Array.isArray(board?.runeInk) ? board.runeInk.length : 0
  return { nodes, edges, strokes }
}

export function formatSummary(summary) {
  const nodes = summary?.nodes ?? 0
  const edges = summary?.edges ?? 0
  const strokes = summary?.strokes ?? 0
  return `${nodes} 节点 · ${edges} 连线` + (strokes ? ` · ${strokes} 笔迹` : '')
}

export function formatHistoryTime(savedAt, now = Date.now()) {
  const ts = Number(savedAt)
  if (!Number.isFinite(ts) || ts <= 0) return '未知时间'
  const d = new Date(ts)
  const cur = new Date(now)
  const pad = n => String(n).padStart(2, '0')
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  const sameDay = d.getFullYear() === cur.getFullYear() &&
    d.getMonth() === cur.getMonth() &&
    d.getDate() === cur.getDate()
  const diff = Math.max(0, Math.floor((now - ts) / 1000))
  const exact = sameDay
    ? clock
    : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (diff < 60) return `${exact} · 刚刚`
  if (diff < 3600) return `${exact} · ${Math.floor(diff / 60)} 分钟前`
  if (sameDay) return `${exact} · ${Math.floor(diff / 3600)} 小时前`
  return exact
}

function fnvPair(text) {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code ^ (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

export function hashDocKey(key) {
  return fnvPair(String(key ?? ''))
}

export function fingerprintBoard(board) {
  const raw = JSON.stringify(board ?? {})
  return `${raw.length.toString(16)}-${fnvPair(raw)}`
}

export function makeEntry(board, source = 'manual', now = Date.now()) {
  const snapshot = structuredClone(board ?? {})
  return {
    id: `${now}-${++entrySeq}`,
    savedAt: now,
    source: SOURCE_LABELS[source] ? source : 'manual',
    summary: summarizeBoard(snapshot),
    hash: fingerprintBoard(snapshot),
    board: snapshot,
  }
}

export function normalizeEntries(raw, limit = MAX_HISTORY) {
  if (!Array.isArray(raw)) return []
  const items = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !item.id || !item.board || typeof item.board !== 'object') continue
    items.push({
      id: String(item.id),
      savedAt: Number(item.savedAt) || 0,
      source: SOURCE_LABELS[item.source] ? item.source : 'manual',
      summary: item.summary && typeof item.summary === 'object'
        ? {
            nodes: Number(item.summary.nodes) || 0,
            edges: Number(item.summary.edges) || 0,
            strokes: Number(item.summary.strokes) || 0,
          }
        : summarizeBoard(item.board),
      hash: typeof item.hash === 'string' && item.hash ? item.hash : fingerprintBoard(item.board),
      board: item.board,
    })
    if (items.length >= limit) break
  }
  return items
}

export function appendHistory(list, entry, limit = MAX_HISTORY) {
  const current = Array.isArray(list) ? list : []
  if (current[0]?.hash === entry.hash) {
    return { entries: current, added: false }
  }
  return {
    entries: [entry, ...current].slice(0, Math.max(1, limit)),
    added: true,
  }
}

/** 浏览器端历史记录存储：优先 IndexedDB，受限或测试环境降级到内存。 */
export function createBrowserHistoryStore(dbName = 'rune-canvas-history', limit = MAX_HISTORY) {
  const storeName = 'snapshots'
  const fallback = new Map()
  const queues = new Map()
  let dbPromise = null

  function openDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null)
    if (!dbPromise) {
      dbPromise = new Promise(resolve => {
        try {
          const req = indexedDB.open(dbName, 1)
          req.onupgradeneeded = () => {
            const db = req.result
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName, { keyPath: 'docKey' })
            }
          }
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      })
    }
    return dbPromise
  }

  async function readRaw(docKey) {
    const db = await openDb()
    if (!db) return normalizeEntries(fallback.get(docKey), limit)
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readonly')
        const req = tx.objectStore(storeName).get(docKey)
        req.onsuccess = () => resolve(normalizeEntries(req.result?.entries, limit))
        req.onerror = () => resolve(normalizeEntries(fallback.get(docKey), limit))
      } catch {
        resolve(normalizeEntries(fallback.get(docKey), limit))
      }
    })
  }

  async function writeRaw(docKey, entries) {
    fallback.set(docKey, entries)
    const db = await openDb()
    if (!db) return
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readwrite')
        const store = tx.objectStore(storeName)
        if (entries.length) store.put({ docKey, entries })
        else store.delete(docKey)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  function serialize(docKey, task) {
    const prev = queues.get(docKey) || Promise.resolve()
    const next = prev.then(task, task)
    queues.set(docKey, next.finally(() => {
      if (queues.get(docKey) === next) queues.delete(docKey)
    }))
    return next
  }

  return {
    list(docKey) {
      return serialize(docKey, () => readRaw(docKey))
    },
    record(docKey, board, source = 'manual', now = Date.now()) {
      return serialize(docKey, async () => {
        const current = await readRaw(docKey)
        const entry = makeEntry(board, source, now)
        const { entries, added } = appendHistory(current, entry, limit)
        if (added) await writeRaw(docKey, entries)
        return { entries, added, entry: added ? entry : current[0] }
      })
    },
    remove(docKey, id) {
      return serialize(docKey, async () => {
        const current = await readRaw(docKey)
        const entries = current.filter(item => item.id !== id)
        await writeRaw(docKey, entries)
        return entries
      })
    },
    clear(docKey) {
      return serialize(docKey, async () => {
        await writeRaw(docKey, [])
        return []
      })
    },
  }
}
