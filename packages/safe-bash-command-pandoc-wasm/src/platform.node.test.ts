import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPandocWorker } from './platform.node.js';

const source = `
const { threadId } = require('node:worker_threads');
const PandocWorker = { async run(start, port) {
  if (start.crash) throw new Error('worker failed');
  if (start.hang) { port.postMessage({ threadId }); while (true) {} }
  port.postMessage({ exitCode: 0, threadId, value: start.value });
  port.close();
} };`;

async function invoke(start: object, script = source): Promise<{ threadId: number; value: string }> {
  let close: (() => Promise<void>) | undefined;
  try {
    return await new Promise((resolve, reject) => {
      close = createPandocWorker(script, start, resolve, reject);
    });
  } finally { await close?.(); }
}

test('sequential invocations reuse worker code without retaining request callbacks', async () => {
  const first = await invoke({ value: 'first' });
  const second = await invoke({ value: 'second' });
  assert.equal(second.threadId, first.threadId);
  assert.equal(first.value, 'first');
  assert.equal(second.value, 'second');
});

test('concurrent invocations use separate workers and retain at most one idle worker', async () => {
  const results = await Promise.all([invoke({ value: 'left' }), invoke({ value: 'right' })]);
  assert.notEqual(results[0]!.threadId, results[1]!.threadId);
  const next = await invoke({ value: 'next' });
  assert.ok(results.some(result => result.threadId === next.threadId));
  const again = await Promise.all([invoke({ value: 'left again' }), invoke({ value: 'right again' })]);
  assert.equal(again.filter(result => results.some(previous => previous.threadId === result.threadId)).length, 1);
});

test('a failed worker is retired before another invocation', async () => {
  const first = await invoke({ value: 'before' });
  await assert.rejects(invoke({ crash: true }), /worker failed/);
  const next = await invoke({ value: 'after' });
  assert.notEqual(next.threadId, first.threadId);
});

test('cached workers are used only for the same immutable source', async () => {
  const first = await invoke({ value: 'first' });
  const different = await invoke({ value: 'different' }, source + '\n// another worker program');
  assert.notEqual(different.threadId, first.threadId);
});

test('an idle worker is retired when its retention timer expires', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = await invoke({ value: 'first' });
  assert.equal((await invoke({ value: 'same' })).threadId, first.threadId);
  t.mock.timers.tick(1000);
  const second = await invoke({ value: 'second' });
  assert.notEqual(second.threadId, first.threadId);
});

test('cancelling active work terminates the reused worker', async () => {
  const first = await invoke({ value: 'before cancellation' });
  const cancelled = await invoke({ hang: true });
  assert.equal(cancelled.threadId, first.threadId);
  const next = await invoke({ value: 'after cancellation' });
  assert.notEqual(next.threadId, cancelled.threadId);
});
