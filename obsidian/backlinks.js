// 反向链接汇总只读取 Obsidian 已解析的链接索引，不主动扫描或改写库内文件。

const kindOf = path => /\.canvas$/i.test(path) ? "canvas"
  : /\.base$/i.test(path) ? "base"
  : /\.(md|markdown)$/i.test(path) ? "note"
  : "file";

const describe = path => ({
  path,
  title: path.split("/").pop().replace(/\.(md|markdown|canvas|base)$/i, ""),
  kind: kindOf(path),
});

/**
 * 汇总指向目标文件的反链，以及目标文件自身链接到的文件。
 * @param {Record<string, Record<string, number>>} resolvedLinks metadataCache.resolvedLinks
 * @param {string} targetPath 目标文件的库内路径
 * @param {string} selfPath 当前画布路径，用于排除画板对自身的引用
 */
export function collectBacklinks(resolvedLinks, targetPath, selfPath = "") {
  if (!targetPath || !resolvedLinks || typeof resolvedLinks !== "object") {
    return { incoming: [], outgoing: [] };
  }
  const incoming = [];
  for (const [source, targets] of Object.entries(resolvedLinks)) {
    if (!targets || typeof targets !== "object" || !targets[targetPath]) continue;
    if (source === targetPath || source === selfPath) continue;
    incoming.push(source);
  }
  const outgoing = Object.keys(resolvedLinks[targetPath] || {}).filter((path) => path !== selfPath);
  const unique = (list) => [...new Set(list)].sort((a, b) => a.localeCompare(b, "zh")).slice(0, 120).map(describe);
  return { incoming: unique(incoming), outgoing: unique(outgoing) };
}
