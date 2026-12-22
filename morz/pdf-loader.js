import { getMorzContext, tr } from "./context.js";

const loaderByContext = new WeakMap();

async function getPdfService() {
  const ctx = getMorzContext();
  if (typeof ctx?.render?.pdf !== "function") {
    throw new Error(tr(ctx, "pdf.unavailable", "Morz host PDF service requires v0.3.21+", "当前 Morz 宿主版本不支持 PDF 渲染服务（需要 0.3.21+）"));
  }
  let cached = loaderByContext.get(ctx);
  if (!cached) {
    cached = Promise.resolve(ctx.render.pdf()).then((service) => {
      if (!service || typeof service.open !== "function") {
        throw new Error(tr(ctx, "pdf.invalidService", "Morz host PDF service is unavailable", "Morz 内置 PDF 引擎不可用"));
      }
      return service;
    });
    cached.catch(() => {
      if (loaderByContext.get(ctx) === cached) loaderByContext.delete(ctx);
    });
    loaderByContext.set(ctx, cached);
  }
  return cached;
}

function wrapPage(page, pageNumber) {
  return {
    pageNumber: page.pageNumber ?? pageNumber,
    getViewport(opts) {
      return page.getViewport(opts);
    },
    render(opts = {}) {
      const canvasContext = opts.canvasContext ?? opts.canvas?.getContext?.("2d");
      return page.render(canvasContext ? { ...opts, canvasContext } : opts);
    },
    cleanup() {
      return page.cleanup?.();
    },
  };
}

function wrapDocument(doc) {
  return {
    get numPages() {
      return doc.numPages;
    },
    async getPage(pageNumber) {
      const page = await doc.getPage(pageNumber);
      return wrapPage(page, pageNumber);
    },
    getOptionalContentConfig(opts) {
      if (typeof doc.getOptionalContentConfig === "function") {
        return doc.getOptionalContentConfig(opts);
      }
      return Promise.resolve({
        [Symbol.iterator]: function* () {},
        setVisibility() {},
      });
    },
    destroy() {
      return Promise.resolve(doc.destroy?.());
    },
  };
}

/** 复用 Morz 宿主内置 PDF.js（自动配置 worker 与 CMap），无需重复打包 6.6 MB 依赖。 */
export async function getPdfLibrary() {
  const service = await getPdfService();
  return {
    AnnotationMode: service.AnnotationMode ?? { DISABLE: 0, ENABLE: 1 },
  };
}

export async function openPdfDocument(entry, bytes, ownerDocument) {
  const service = await getPdfService();
  entry.abort.signal.throwIfAborted();
  const data = new Uint8Array(bytes).slice();
  const doc = await service.open(data, { ownerDocument, enableXfa: false });
  if (entry.abort.signal.aborted) {
    await Promise.resolve(doc?.destroy?.()).catch(() => {});
    entry.abort.signal.throwIfAborted();
  }
  const wrapped = wrapDocument(doc);
  entry.task = {
    destroy: () => wrapped.destroy(),
  };
  entry.ready = true;
  return wrapped;
}
