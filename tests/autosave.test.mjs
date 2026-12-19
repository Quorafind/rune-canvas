import './env.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autosave } from '../obsidian/autosave.js';

function setup(t, mode = 'idle', delay = 5) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved = [];
  const studio = {
    revision: 0, disk: 0, recording: false, allowed: true,
    isDirty() { return this.revision !== this.disk; },
    isRecording() { return this.recording; },
    canAutoSave() { return this.allowed; },
    async saveAuto() {
      const mark = this.revision;
      saved.push(mark);
      const ok = await (this.write?.() ?? true);
      if (ok) this.disk = mark;
      return ok;
    },
  };
  const view = {
    plugin: { preferences: { saveMode: mode, saveDelay: delay } },
    document: { source: { file: { path: 'test.canvas' } } },
    studio, isReady() { return this.studio != null; },
  };
  const task = autosave(view);
  t.after(() => task.destroy());
  const edit = () => { studio.revision++; task.changed(); };
  async function tick(ms = 0) {
    t.mock.timers.tick(ms);
    // 在下一轮时间推进前完成模拟宿主的异步写入。
    await new Promise(resolve => setImmediate(resolve));
  }
  return { task, view, studio, edit, saved, tick };
}

test('既有未保存草稿和未命名画布不触发自动写入，偏好变更不追溯旧编辑', async t => {
  const { task, view, studio, saved, edit, tick } = setup(t, 'blur');
  studio.revision++;
  task.leave();
  await tick();
  studio.allowed = false;
  edit();
  task.leave();
  await tick(120_000);
  view.plugin.preferences.saveMode = 'idle';
  task.reset();
  studio.allowed = true;
  await tick(120_000);
  const source = view.document.source;
  view.document.source = null;
  edit();
  view.document.source = source;
  await tick(120_000);
  view.plugin.preferences.saveMode = 'manual';
  edit();
  task.leave();
  await tick(120_000);
  assert.deepEqual(saved, []);
});

test('末次编辑开始计算空闲时间，切页不抢跑，撤销至干净版本取消待保存任务', async t => {
  const { task, studio, saved, edit, tick } = setup(t);
  edit();
  await tick(4900);
  edit();
  task.leave();
  await tick(4999);
  assert.deepEqual(saved, []);
  await tick(1);
  assert.deepEqual(saved, [2]);
  edit();
  studio.revision = studio.disk;
  task.changed();
  await tick(5000);
  assert.deepEqual(saved, [2]);
});

test('等待时间按 2 至 120 秒限制，异常值回到 5 秒', async t => {
  const { view, edit, saved, tick } = setup(t);
  for (const [delay, wait] of [[0, 2000], [1000, 120_000], [NaN, 5000]]) {
    view.plugin.preferences.saveDelay = delay;
    const before = saved.length;
    edit();
    await tick(wait - 1);
    assert.equal(saved.length, before);
    await tick(1);
    assert.equal(saved.length, before + 1);
  }
});

test('离开画布只保存一次，繁忙、录音和输入中均等待，完成后不重复保存', async t => {
  const { view, task, studio, saved, edit, tick } = setup(t, 'blur');
  edit(); edit();
  await tick(120_000);
  assert.deepEqual(saved, []);
  view.busy = true;
  task.leave(); task.leave();
  await tick(5000);
  view.busy = false;
  studio.recording = true;
  await tick(5000);
  studio.recording = false;
  studio.allowed = false;
  await tick(5000);
  assert.deepEqual(saved, []);
  studio.allowed = true;
  await tick(5000);
  task.leave();
  await tick(5000);
  assert.deepEqual(saved, [2]);
});

test('保存期间后续编辑仍按各自空闲时间写入，一个视图同时至多一次写入', async t => {
  const { studio, saved, edit, tick } = setup(t);
  const held = Promise.withResolvers();
  studio.write = () => held.promise;
  edit();
  await tick(5000);
  edit(); edit();
  await tick(15_000);
  assert.deepEqual(saved, [1]);
  held.resolve(true);
  await tick();
  await tick();
  assert.deepEqual(saved, [1, 3]);
  assert.equal(studio.isDirty(), false);
  const next = Promise.withResolvers();
  studio.write = () => next.promise;
  edit();
  await tick(5000);
  edit();
  next.resolve(true);
  await tick(4999);
  assert.deepEqual(saved, [1, 3, 4]);
  await tick(1);
  assert.deepEqual(saved, [1, 3, 4, 5]);
});

test('保存进行中撤销到旧磁盘版本，旧写入结束后仍能保存撤销结果', async t => {
  const { task, studio, saved, edit, tick } = setup(t);
  const held = Promise.withResolvers();
  studio.write = () => held.promise;
  edit();
  await tick(5000);
  studio.revision = 0;
  task.changed();
  held.resolve(true);
  await tick();
  await tick(5000);
  assert.deepEqual(saved, [1, 0]);
});

test('冲突、异常都暂停自动写入，保存期间的编辑也不会循环触发失败', async t => {
  const { task, studio, saved, edit, tick } = setup(t, 'blur');
  const held = Promise.withResolvers();
  studio.write = () => held.promise;
  edit(); task.leave();
  await tick();
  edit(); task.leave();
  await tick();
  held.resolve(false);
  await tick();
  edit(); task.leave();
  await tick(120_000);
  assert.deepEqual(saved, [1]);
  task.reset();
  studio.write = async () => { throw new Error('测试写入失败'); };
  edit(); task.leave();
  await tick();
  task.leave();
  await tick(120_000);
  assert.deepEqual(saved, [1, 4]);
  task.reset();
  studio.write = null;
  edit(); task.leave();
  await tick();
  assert.deepEqual(saved, [1, 4, 5]);
});

test('身份失效、切换模式、手动保存和销毁均取消排队，不能将旧操作写到新文档', async t => {
  const { view, task, edit, saved, tick } = setup(t);
  edit();
  view.document = { source: view.document.source };
  await tick(5000);
  edit();
  view.document.source.file = { path: 'test.canvas' };
  await tick(5000);
  edit();
  view.plugin.preferences.saveMode = 'manual';
  await tick(5000);
  view.plugin.preferences.saveMode = 'idle';
  edit();
  task.reset();
  await tick(5000);
  edit();
  task.destroy();
  edit(); task.leave();
  await tick(120_000);
  assert.deepEqual(saved, []);
});

test('重置之前发出的异步写入失败不会暂停新文档的保存', async t => {
  const { view, task, studio, edit, saved, tick } = setup(t);
  const held = Promise.withResolvers();
  studio.write = () => held.promise;
  edit();
  await tick(5000);
  task.reset();
  view.document = { source: { file: { path: '另一份.canvas' } } };
  studio.write = null;
  edit();
  await tick(5000);
  held.resolve(false);
  await tick();
  await tick();
  assert.deepEqual(saved, [1, 2]);
});

test('离开后等待中的画布关闭，迟到的保存结果不会再次写入已销毁的视图', async t => {
  const { view, task, studio, edit, saved, tick } = setup(t, 'blur');
  const held = Promise.withResolvers();
  studio.write = () => held.promise;
  edit(); task.leave();
  await tick();
  edit(); task.leave();
  await tick();
  task.destroy();
  view.studio = null;
  held.resolve(true);
  await tick();
  await tick(120_000);
  assert.deepEqual(saved, [1]);
});

test('当前画布快速设置覆盖自动保存开关与间隔时优先于全局偏好', async t => {
  const { task, studio, edit, saved, tick } = setup(t, 'manual', 5);
  let current = { saveMode: 'idle', saveDelay: 3 };
  studio.preferences = () => current;
  edit();
  await tick(2999);
  assert.deepEqual(saved, []);
  await tick(1);
  assert.deepEqual(saved, [1]);

  current = { saveMode: 'manual', saveDelay: 3 };
  task.reset();
  edit();
  await tick(120_000);
  assert.deepEqual(saved, [1]);
});
