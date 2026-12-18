import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { diff3DefaultLimits } from './behavior.js';
import { StoredWork } from './stored.js';

for (const clockStep of [0, 1, 16]) test(`work checkpoints yield each quantum with clock step ${clockStep}`, async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(Date, 'now', () => now);
  const immediate = Object.getOwnPropertyDescriptor(globalThis, 'setImmediate')!;
  Reflect.deleteProperty(globalThis, 'setImmediate');
  t.after(() => Object.defineProperty(globalThis, 'setImmediate', immediate));
  const turns = t.mock.method(globalThis, 'setTimeout');
  const work = new StoredWork({ command: 'diff3', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } }, diff3DefaultLimits);
  try {
    for (let quantum = 1; quantum <= 4; quantum++) {
      work.step(4095);
      assert.equal(work.checkpoint(), undefined);
      assert.equal(turns.mock.callCount(), quantum - 1);
      work.step();
      await work.checkpoint();
      assert.equal(turns.mock.callCount(), quantum);
      assert.equal(work.checkpoint(), undefined);
      now += clockStep;
    }
    assert.equal(work.work, 16384);
  } finally { await work.close(); }
});

for (const reason of [false, 0, '', null]) test(`frozen-clock work observes queued cancellation after its first yield: ${JSON.stringify(reason)}`, async t => {
  t.mock.method(performance, 'now', () => 0);
  t.mock.method(Date, 'now', () => 0);
  const immediate = Object.getOwnPropertyDescriptor(globalThis, 'setImmediate')!;
  Reflect.deleteProperty(globalThis, 'setImmediate');
  t.after(() => Object.defineProperty(globalThis, 'setImmediate', immediate));
  const controller = new AbortController();
  const work = new StoredWork({ command: 'diff3', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } }, diff3DefaultLimits);
  let abort: ReturnType<typeof setTimeout> | undefined;
  try {
    work.step(4096);
    await work.checkpoint();
    abort = setTimeout(() => controller.abort(reason), 0);
    await assert.rejects(async () => {
      while (work.work < 16384) {
        work.step(4096);
        await work.checkpoint();
      }
    }, error => error === reason);
    assert.equal(work.work, 8192);
    assert.throws(() => work.checkpoint(), error => error === reason);
  } finally { clearTimeout(abort); await work.close(); }
});
