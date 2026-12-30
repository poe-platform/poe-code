import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { NativeHttpEventHistory } = createRequire(import.meta.url)('../dist/tiny-http-mcp-server-rust.node');

test('event history accepts an omitted response cap while retaining its count bound', () => {
  const history = new NativeHttpEventHistory(1, undefined);
  const first = history.record('session', 'first');
  const second = history.record('session', 'second');
  assert.equal(typeof first.frame, 'string');
  assert.deepEqual(history.replay('session', 0), [second.frame]);
  history.remove('session');
  assert.deepEqual(history.replay('session', 0), []);
});

test('event history enforces the complete UTF8 frame cap before retention', () => {
  const frame = 'id: 1\ndata: 🦊\n\n';
  const bytes = Buffer.byteLength(frame);
  const exact = new NativeHttpEventHistory(2, bytes);
  assert.deepEqual(exact.record('session', '🦊'), { frame });
  assert.deepEqual(exact.replay('session', 0), [frame]);
  assert.deepEqual(exact.record('session', '🦊x'), { destroy: true });
  assert.deepEqual(exact.replay('session', 0), [frame]);
  const short = new NativeHttpEventHistory(2, bytes - 1);
  assert.deepEqual(short.record('session', '🦊'), { destroy: true });
  assert.deepEqual(short.replay('session', 0), []);
});
