import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from './worker.js';
import { sendReply } from './transport.js';

test('hard-link import forwards intact paths to SafeFS and preserves errno failures', async t => {
  const host = globalThis as typeof globalThis & { __mediaCreate?: unknown };
  const original = host.__mediaCreate;
  t.after(() => { host.__mediaCreate = original; });
  const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
  const imports = { env: { safe_fs_link: (_from: number, _to: number) => -52 } };
  const paths = ['source/../file', 'out/link', '/absolute/file', ''];
  const runtime = { SYSCALLS: { getStr: (pointer: number) => paths[pointer] },
    FS: { cwd: () => '/work', getStream() { throw new Error('stop before mounting'); } } };
  host.__mediaCreate = async (options: { instantiateWasm: (imports: WebAssembly.Imports, receive: () => void) => void }) => {
    options.instantiateWasm(imports, () => {});
    return runtime;
  };
  const shared = new SharedArrayBuffer(65552);
  const requests: unknown[] = [];
  let code: string | undefined;
  await run({ module, source: '', threaded: false, shared, args: [], command: '7zz',
    cwd: '/work', env: {}, memoryBytes: 32 * 1024 * 1024 }, {
    postMessage(value: any) {
      if (!value.op) return;
      requests.push(value);
      void sendReply(new Int32Array(shared, 0, 4), new Uint8Array(shared, 16), undefined,
        code ? { code, message: code } : undefined);
    }, close() {},
  });
  assert.equal(imports.env.safe_fs_link(0, 1), 0);
  assert.deepEqual(requests.pop(), { op: 'link', args: ['/work/source/../file', '/work/out/link'] });
  assert.equal(imports.env.safe_fs_link(2, 1), 0);
  assert.deepEqual(requests.pop(), { op: 'link', args: ['/absolute/file', '/work/out/link'] });
  for (const [error, number] of [['EEXIST', 20], ['EMLINK', 34], ['ENOENT', 44], ['EROFS', 69], ['EXDEV', 75], ['ENOTSUP', 138]] as const) {
    code = error;
    assert.equal(imports.env.safe_fs_link(3, 1), -number);
    assert.deepEqual(requests.pop(), { op: 'link', args: ['', '/work/out/link'] });
  }
});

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

test('Wasm clock checkpoints observe cancellation without calling the runtime clock', async t => {
  const host = globalThis as typeof globalThis & { __mediaCreate?: unknown };
  const original = host.__mediaCreate;
  t.after(() => { host.__mediaCreate = original; });
  const shared = new SharedArrayBuffer(65552);
  const control = new Int32Array(shared, 0, 4);
  let calls = 0;
  host.__mediaCreate = async (options: { instantiateWasm(imports: WebAssembly.Imports, receive: () => void): void }) => {
    const imports = { env: { emscripten_get_now() { calls++; return 123; } } };
    options.instantiateWasm(imports, () => {});
    assert.equal(imports.env.emscripten_get_now(), 123);
    Atomics.store(control, 1, 1);
    assert.equal(imports.env.emscripten_get_now(), -1);
    assert.equal(calls, 1);
    throw new Error('checkpoint verified');
  };
  const messages: unknown[] = [];
  await run({ module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
    source: '', threaded: false, shared, args: [], command: 'magick', cwd: '/', env: {}, memoryBytes: 32 * 1024 * 1024 },
  { postMessage(value) { messages.push(value); }, close() {} });
  assert.deepEqual(messages, [{ error: 'checkpoint verified' }]);
});
