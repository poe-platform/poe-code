import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createTypstCommand } from '../dist/index.js';

function context(fs: CommandContext['fs'], overrides: Partial<CommandContext> = {}): CommandContext {
  return { command: 'typst', args: ['compile', '-', '/document.pdf'], fs, cwd: '/', env: {},
    stdin: toByteSource('#set document(date: none)\nA short document'), stdout: { async write() {} }, stderr: { async write() {} },
    signal: AbortSignal.timeout(5000), ...overrides };
}

for (const failure of ['write', 'cancel'] as const) test(`discards staged output on ${failure} and preserves the primary failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error('primary failure'), cleanup = new Error('release failure');
  let written = 0, discarded: boolean | undefined;
  const staged = new Proxy(fs, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key === 'write') return async (...args: Parameters<NonNullable<typeof fs.write>>) => {
      if (written) throw reason;
      const count = await fs.write!(args[0], args[1], args[2], args[3].subarray(0, 40), args[4]);
      written += count;
      if (failure === 'cancel') controller.abort(reason);
      return count;
    };
    if (key === 'release') return async (...args: Parameters<typeof fs.release>) => {
      discarded = args[2]?.discard;
      await fs.release(...args);
      throw cleanup;
    };
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await assert.rejects(async () => createTypstCommand().execute(context(staged, { signal: controller.signal })), error => error === reason);
    assert.equal(written, 40);
    assert.equal(discarded, true, 'staged files publish on release unless explicitly discarded');
  } finally { await fs.destroy(); }
});

test('charges accepted short writes once and publishes successful output', async () => {
  const fs = createMemoryFuseFileSystem(), output: Uint8Array[] = [];
  let releasedWithDiscard: boolean | undefined, writes = 0;
  try {
    const first = await createTypstCommand().execute(context(fs, { args: ['compile', '-', '-'],
      stdout: { async write(bytes) { output.push(bytes.slice()); } } }));
    assert.equal(first.exitCode, 0);
    const expected = Buffer.concat(output);
    const short = new Proxy(fs, { get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'write') return async (...args: Parameters<NonNullable<typeof fs.write>>) => {
        writes++;
        return fs.write!(args[0], args[1], args[2], args[3].subarray(0, 1000), args[4]);
      };
      if (key === 'release') return async (...args: Parameters<typeof fs.release>) => {
        releasedWithDiscard = args[2]?.discard;
        return fs.release(...args);
      };
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const result = await createTypstCommand({ limits: { outputBytes: expected.length } }).execute(context(short));
    assert.equal(result.exitCode, 0);
    assert.ok(writes > 1);
    assert.notEqual(releasedWithDiscard, true);
    assert.deepEqual(await readFuseFile(fs, '/document.pdf'), new Uint8Array(expected));
  } finally { await fs.destroy(); }
});

test('cancels asset reads before releasing memory and retries after cancellation',
  { skip: process.versions.bun ? 'Bun cannot synchronize mocked builtin ESM exports' : false }, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel asset read');
  const command = createTypstCommand();
  let reserved = 0, loading = false, loadSignal: AbortSignal | undefined;
  let finish!: () => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const settled = new Promise<void>(resolve => { finish = resolve; });
  const original = promises.readFile;
  const mocked = mock.method(promises, 'readFile', async (_url: unknown, options?: { signal?: AbortSignal }) => {
    loading = true; loadSignal = options?.signal; began();
    await settled;
    loading = false;
    loadSignal?.throwIfAborted();
    return new Uint8Array();
  });
  syncBuiltinESMExports();
  let releasedWhileLoading = false;
  try {
    const execution = command.execute(context(fs, { signal: controller.signal,
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { releasedWhileLoading = loading; reserved -= bytes; }; } } }));
    const rejected = assert.rejects(async () => execution, error => error === reason);
    await started;
    controller.abort(reason);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loadSignal?.aborted, true);
    assert.ok(reserved > 0, 'admission must cover outstanding read cleanup');
    finish();
    await rejected;
    assert.equal(releasedWhileLoading, false);
    assert.equal(reserved, 0);
    mocked.mock.restore(); syncBuiltinESMExports();
    assert.equal(promises.readFile, original);
    const result = await command.execute(context(fs));
    assert.equal(result.exitCode, 0, 'cancelled loads must not poison the cache');
  } finally { finish(); mocked.mock.restore(); syncBuiltinESMExports(); await fs.destroy(); }
});

test('compiles WASM inside the disposable worker', async () => {
  const fs = createMemoryFuseFileSystem();
  const compile = mock.method(WebAssembly, 'compile', () => { throw new Error('compilation escaped worker'); });
  try {
    const result = await createTypstCommand().execute(context(fs));
    assert.equal(result.exitCode, 0);
    assert.equal(compile.mock.callCount(), 0);
  } finally { compile.mock.restore(); await fs.destroy(); }
});


test('reports the deadline when it cancels an asset read',
  { skip: process.versions.bun ? 'Bun cannot synchronize mocked builtin ESM exports' : false }, async () => {
  const fs = createMemoryFuseFileSystem();
  const read = mock.method(promises, 'readFile', async (_url: unknown, options?: { signal?: AbortSignal }) => {
    await new Promise<void>((_resolve, reject) => {
      const abort = () => reject(new DOMException('The operation was aborted', 'AbortError'));
      if (options!.signal!.aborted) abort();
      else options!.signal!.addEventListener('abort', abort, { once: true });
    });
    return new Uint8Array();
  });
  syncBuiltinESMExports();
  try {
    let stderr = '';
    const result = await createTypstCommand({ limits: { timeoutMs: 10 } }).execute(context(fs, {
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }));
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, 'typst: Typst execution deadline exceeded\n');
  } finally { read.mock.restore(); syncBuiltinESMExports(); await fs.destroy(); }
});
