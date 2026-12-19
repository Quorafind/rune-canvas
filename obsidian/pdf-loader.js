import { loadPdfJs } from "obsidian";

let library;

/** Obsidian 插件直接复用宿主官方内置的 PDF.js，无需重复打包 6.6 MB 依赖。 */
export function getPdfLibrary() {
  return (library ??= loadPdfJs().then((pdf) => {
    if (!pdf || typeof pdf.getDocument !== "function") {
      throw new Error("Obsidian 内置 PDF 引擎不可用");
    }
    return pdf;
  }));
}

export async function openPdfDocument(entry, bytes, ownerDocument) {
  const pdf = await getPdfLibrary();
  entry.abort.signal.throwIfAborted();
  entry.task = pdf.getDocument({
    data: new Uint8Array(bytes).slice(),
    ownerDocument,
    enableXfa: false,
    canvasMaxAreaInBytes: 64 * 1024 * 1024,
  });
  const doc = await entry.task.promise;
  entry.ready = true;
  return doc;
}
