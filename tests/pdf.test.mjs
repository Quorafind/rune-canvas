import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { getEventListeners } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { createCanvas } from '@napi-rs/canvas';
import { clearPdfCache, renderPdf } from '../web/pdf.js';

// 直接生成 PDF，包含非零 CropBox、两倍 UserUnit 和四种旋转，按实际像素断言裁剪位置。
function fixture() {
  // 左下同一区域在屏幕上是红色，打印时为绿色。后台绘制必须仍与屏幕一致。
  const stream = '0 0 1 rg 10 20 100 200 re f\n/OC /Screen BDC\n1 0 0 rg 10 20 25 60 re f\nEMC\n' +
    '/OC /Paper BDC\n0 1 0 rg 10 20 25 60 re f\nEMC\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R /OCProperties << /OCGs [9 0 R 10 0 R] /D << /Order [9 0 R 10 0 R] >> >> >>',
    '<< /Type /Pages /Count 4 /Kids [3 0 R 4 0 R 5 0 R 6 0 R] >>',
    ...[0, 90, 180, 270].map(angle => '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Screen 9 0 R /Paper 10 0 R >> >> ' +
      '/MediaBox [0 0 140 240] /CropBox [10 20 110 220] /UserUnit 2 /Rotate ' + angle + ' /Contents 7 0 R >>'),
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    '<< /Type /Action /S /JavaScript /JS (globalThis.pdfActionRan=true) >>',
    '<< /Type /OCG /Name (screen) /Usage << /View << /ViewState /ON >> /Print << /PrintState /OFF >> >> >>',
    '<< /Type /OCG /Name (paper) /Usage << /View << /ViewState /OFF >> /Print << /PrintState /ON >> >> >>',
  ];
  let raw = '%PDF-1.7\n';
  let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    xref += String(raw.length).padStart(10, '0') + ' 00000 n \n';
    raw += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  raw += xref + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + raw.length + '\n%%EOF\n';
  return new TextEncoder().encode(raw).buffer;
}

function target() {
  const root = {
    children: [],
    append(canvas) { this.children.push(canvas); },
    ownerDocument: {
      defaultView: { setTimeout, clearTimeout },
      createElement(name) {
        assert.equal(name, 'canvas');
        return Object.assign(createCanvas(1, 1), {
          setAttribute(name, value) { this[name] = value; },
          remove() { root.children = root.children.filter(child => child !== this); },
        });
      },
    },
  };
  return root;
}

const spec = { type: 'pdf', file: '资料/示意图.pdf', page: 1, rect: null };
function pixel(canvas, x, y) {
  return Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
}

test('离线绘制四个旋转方向、非零 CropBox、UserUnit，宿主缓冲区保持可用', async t => {
  const buffer = fixture(), root = target();
  const readBinary = t.mock.fn(async () => buffer);
  const host = { readBinary };
  t.after(() => clearPdfCache(host));
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('PDF 禁止网络请求'); });
  for (const page of [1, 2, 3, 4]) {
    const view = await renderPdf(root, { ...spec, page }, host, { side: 200 });
    const [canvas] = root.children;
    assert.equal(view.pageCount, 4);
    assert.deepEqual(view.viewBox, [10, 20, 110, 220]);
    assert.equal(view.rotation, (page - 1) * 90);
    assert.deepEqual([view.width, view.height], page % 2 ? [200, 400] : [400, 200]);
    assert.deepEqual([canvas.width, canvas.height], [view.width / 2, view.height / 2]);
    assert.equal(canvas['aria-label'], 'PDF 第 ' + page + ' 页');
    const [x, y] = view.viewport.convertToViewportPoint(20, 40);
    assert.deepEqual(view.viewport.convertToPdfPoint(x, y), [20, 40]);
    assert.deepEqual(pixel(canvas, x / 2, y / 2), [255, 0, 0, 255]);
    assert.deepEqual(pixel(canvas, canvas.width / 2, canvas.height / 2), [0, 0, 255, 255]);
    view.destroy();
    view.destroy();
    assert.deepEqual(root.children, []);
  }
  assert.equal(readBinary.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(globalThis.pdfActionRan, undefined);
  assert.equal(buffer.byteLength, fixture().byteLength);
});

test('逆向拖选、部分越界、旋转后的选区只绘入裁剪画布', async t => {
  const host = { readBinary: async () => fixture() };
  t.after(() => clearPdfCache(host));
  await Promise.all([1, 2, 3, 4].map(async page => {
    const root = target();
    const rect = [35, 80, -5, 0];
    const view = await renderPdf(root, { ...spec, page, rect }, host, { side: 240 });
    const [canvas] = root.children;
    assert.deepEqual([view.width, view.height], page % 2 ? [50, 120] : [120, 50]);
    assert.deepEqual([canvas.width, canvas.height], [view.width * 2, view.height * 2]);
    assert.deepEqual(pixel(canvas, 1, 1), [255, 0, 0, 255]);
    assert.deepEqual(pixel(canvas, canvas.width - 2, canvas.height - 2), [255, 0, 0, 255]);
    view.destroy();
  }));
});

test('窗口已被遮挡或绘制中转入后台，RAF 停止后仍能显示屏幕图层并释放监听器', async t => {
  const root = target(), host = { readBinary: async () => fixture() };
  const doc = root.ownerDocument = Object.assign(new EventTarget(), root.ownerDocument);
  const previous = globalThis.window;
  const pending = new Set();
  let frames = 0;
  globalThis.window = {
    requestAnimationFrame() {
      pending.add(++frames);
      queueMicrotask(() => {
        doc.hidden = true;
        doc.dispatchEvent(new Event('visibilitychange'));
      });
      return frames;
    },
    cancelAnimationFrame(id) { pending.delete(id); },
  };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 3000);
  t.after(() => {
    clearTimeout(timer);
    clearPdfCache(host);
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  for (const hidden of [true, false]) {
    doc.hidden = hidden;
    const view = await renderPdf(root, spec, host, { side: 200, signal: abort.signal });
    assert.deepEqual(pixel(root.children[0], 10, 180), [255, 0, 0, 255]);
    assert.equal(frames, hidden ? 0 : 1);
    assert.equal(pending.size, 0);
    assert.equal(getEventListeners(doc, 'visibilitychange').length, 0);
    view.destroy();
  }
});

test('非法地址和参数在交给宿主前拒绝，越界页码与空裁剪均无残留画布', async t => {
  const root = target(), readBinary = t.mock.fn(async () => fixture());
  const host = { readBinary };
  t.after(() => clearPdfCache(host));
  for (const file of ['https://x/p.pdf', 'file:///c:/p.pdf', '/a.pdf', 'c:\\a.pdf',
    '..\\a.pdf', '../a.pdf', 'media/../a.pdf', 'data:foo.pdf', 'note.md']) {
    await assert.rejects(renderPdf(root, { ...spec, file }, host));
  }
  for (const bad of [{ page: 0 }, { page: 1.5 }, { rect: [0, 1, 2] }, { rect: [1, 2, 3, NaN] }]) {
    await assert.rejects(renderPdf(root, { ...spec, ...bad }, host), RangeError);
  }
  await assert.rejects(renderPdf(root, spec, host, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(readBinary.mock.callCount(), 0);
  await assert.rejects(renderPdf(root, { ...spec, page: 5 }, host), { name: 'RangeError', pageCount: 4 });
  await assert.rejects(renderPdf(root, { ...spec, rect: [320, 50, 340, 60] }, host), RangeError);
  assert.deepEqual(root.children, []);
});

test('同一宿主的并发页共用一次读取，取消某一页不影响另一页', async t => {
  const pending = Promise.withResolvers(), abort = new AbortController();
  const host = { readBinary: t.mock.fn(() => pending.promise) };
  t.after(() => clearPdfCache(host));
  const root = target(), other = target();
  const first = renderPdf(root, spec, host, { signal: abort.signal });
  const second = renderPdf(other, { ...spec, page: 3 }, host, { side: 80 });
  await Promise.resolve();
  abort.abort();
  await assert.rejects(first, { name: 'AbortError' });
  pending.resolve(fixture());
  const view = await second;
  assert.equal(host.readBinary.mock.callCount(), 1);
  assert.equal(root.children.length, 0);
  assert.equal(other.children.length, 1);
  view.destroy();
});

test('绘制进行中被下一次请求打断，取消页从不挂载，仍可重绘同一页', async t => {
  const host = { readBinary: t.mock.fn(async () => fixture()) };
  t.after(() => clearPdfCache(host));
  const root = target(), abort = new AbortController();
  const createElement = root.ownerDocument.createElement;
  root.ownerDocument.createElement = name => {
    queueMicrotask(() => abort.abort());
    return createElement(name);
  };
  await assert.rejects(renderPdf(root, spec, host, { signal: abort.signal }), { name: 'AbortError' });
  assert.equal(root.children.length, 0);
  root.ownerDocument.createElement = createElement;
  const view = await renderPdf(root, spec, host, { side: 64 });
  assert.equal(root.children.length, 1);
  assert.equal(host.readBinary.mock.callCount(), 1);
  view.destroy();
});

test('文档级取消覆盖读文件与排队任务，重新加载不复用迟到结果', async t => {
  const pending = Promise.withResolvers(), root = target();
  const host = { readBinary: t.mock.fn(() => pending.promise) };
  t.after(() => clearPdfCache(host));
  const jobs = Array.from({ length: 5 }, (_, i) => renderPdf(root, { ...spec, file: i + '.pdf' }, host));
  await Promise.resolve();
  assert.equal(host.readBinary.mock.callCount(), 3);
  clearPdfCache(host);
  await Promise.all(jobs.map(job => assert.rejects(job, { name: 'AbortError' })));
  pending.resolve(fixture());
  const image = await renderPdf(root, { ...spec, file: '0.pdf' }, host, { side: 100 });
  assert.equal(host.readBinary.mock.callCount(), 4);
  assert.equal(root.children.length, 1);
  image.destroy();
});

test('文档缓存有界且按宿主隔离，失败读取不会污染同名文件重试', async t => {
  const root = target(), readBinary = t.mock.fn(async () => fixture());
  const a = { readBinary }, b = { readBinary };
  t.after(() => { clearPdfCache(a); clearPdfCache(b); });
  for (const n of [1, 2, 3, 1, 4, 2]) {
    (await renderPdf(root, { ...spec, file: n + '.pdf' }, a, { side: 64 })).destroy();
  }
  assert.equal(readBinary.mock.callCount(), 5);
  readBinary.mock.mockImplementationOnce(() => Promise.reject(new Error('附件不可读')));
  await assert.rejects(renderPdf(root, { ...spec, file: '2.pdf' }, b), /附件不可读/);
  (await renderPdf(root, { ...spec, file: '2.pdf' }, b, { side: 64 })).destroy();
  assert.equal(readBinary.mock.callCount(), 7);
});

test('宿主限定库内相对路径，解析得到的同一附件只读取一次', async t => {
  const wiki = '![[paper.pdf#page=1]]';
  const host = {
    pdfPath(path) {
      if ([wiki, '../paper.pdf', '资料/paper.pdf'].includes(path)) return '资料/paper.pdf';
      throw new Error('附件越界');
    },
    readBinary: t.mock.fn(async () => fixture()),
  };
  t.after(() => clearPdfCache(host));
  const root = target();
  for (const file of [wiki, '../paper.pdf', '资料/paper.pdf']) {
    (await renderPdf(root, { ...spec, file }, host, { side: 48 })).destroy();
  }
  await assert.rejects(renderPdf(root, { ...spec, file: '../../paper.pdf' }, host), /附件越界/);
  assert.deepEqual(host.readBinary.mock.calls.map(call => call.arguments), [['资料/paper.pdf']]);
});

test('内置模块 Worker 通过消息端口解析示例 PDF，加载内置标准字体并释放端口', async t => {
  const { renderPdf, clearPdfCache } = await import('../web/pdf.js?offline');
  const asset = name => readFile(new URL(import.meta.resolve('pdfjs-dist/' + name)));
  const file = await readFile(new URL('../examples/media/pages.pdf', import.meta.url));
  const host = { readBinary: async () => Uint8Array.from(file).buffer };
  const fonts = ['standard_fonts/LiberationSans-Regular.ttf', 'standard_fonts/LiberationSans-Bold.ttf'];
  const files = Object.fromEntries(await Promise.all(fonts.map(async name => [name, (await asset(name)).toString('base64')])));
  const worker = (await asset('legacy/build/pdf.worker.min.mjs')).toString();
  const { Worker: oldWorker, __RUNE_PDF_ASSETS__: oldAssets } = globalThis;
  const closed = Promise.withResolvers();
  let thread;
  t.after(async () => {
    clearPdfCache(host);
    if (thread) await thread.terminate();
    if (oldAssets === undefined) delete globalThis.__RUNE_PDF_ASSETS__;
    else globalThis.__RUNE_PDF_ASSETS__ = oldAssets;
    if (oldWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = oldWorker;
  });
  // Node 的 Worker 只暴露 EventEmitter。适配为浏览器端口后，在独立线程执行与发布包相同的源码。
  const start = `
    import { parentPort, workerData } from 'node:worker_threads';
    const src = Buffer.from(await workerData.text()).toString('base64');
    const { WorkerMessageHandler } = await import('data:text/javascript;base64,' + src);
    WorkerMessageHandler.initializeFromPort(parentPort);
  `;
  const requested = new Set();
  globalThis.__RUNE_PDF_ASSETS__ = JSON.stringify({ worker, files });
  globalThis.Worker = class extends EventTarget {
    constructor(url, options) {
      super();
      assert.equal(options.type, 'module');
      const blob = resolveObjectURL(url);
      assert.equal(blob.type, 'text/javascript');
      thread = new Worker(new URL('data:text/javascript,' + encodeURIComponent(start)), { workerData: blob });
      thread.on('error', error => this.onerror?.(error));
      thread.on('message', data => {
        if (data.action === 'FetchBinaryData') requested.add('standard_fonts/' + data.data.filename);
        this.dispatchEvent(new MessageEvent('message', { data }));
      });
    }
    postMessage(...args) { thread.postMessage(...args); }
    terminate() { thread.terminate().then(closed.resolve, closed.reject); }
  };
  const root = target();
  root.ownerDocument.hidden = true;
  const view = await renderPdf(root, { ...spec, file: 'media/pages.pdf', page: 1 }, host, { side: 300 });
  assert.deepEqual([view.pageCount, view.width, view.height], [3, 600, 400]);
  assert.deepEqual(requested, new Set(fonts));
  view.destroy();
  clearPdfCache(host);
  await closed.promise;
});
