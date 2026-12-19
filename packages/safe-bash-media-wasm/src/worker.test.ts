import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from './worker.js';

test('worker startup preserves HOME and TMPDIR supplied by the shell', async t => {
  const host = globalThis as typeof globalThis & { __mediaCreate?: unknown };
  const original = host.__mediaCreate;
  t.after(() => { host.__mediaCreate = original; });
  for (const env of [{ HOME: '/home/user', TMPDIR: '/scratch' }, {}]) {
    const runtime = { ENV: {} };
    host.__mediaCreate = async (options: { preRun: ((module: typeof runtime) => void)[] }) => {
      for (const prepare of options.preRun) prepare(runtime);
      throw new Error('stop after environment initialization');
    };
    const messages: unknown[] = [];
    await run({ module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
      source: '', threaded: false, shared: new SharedArrayBuffer(65552), args: [], command: 'jq',
      cwd: '/work', env, memoryBytes: 32 * 1024 * 1024 },
    { postMessage(value) { messages.push(value); }, close() {} });
    assert.deepEqual(messages, [{ error: 'stop after environment initialization' }]);
    assert.deepEqual(runtime.ENV, { HOME: env.HOME ?? '/work', TMPDIR: env.TMPDIR ?? '/work' });
  }
});
