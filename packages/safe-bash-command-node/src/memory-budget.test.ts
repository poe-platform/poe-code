import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reservations: number[] = [];
  let live = 0, released = 0, stdout = '', stderr = '';
  let deny = Infinity;
  let reason: unknown = new Error('owner memory refused');
  const context = {
    command: 'node', args: ['-e', 'console.log("ok")'], fs, cwd: '/', env: {},
    signal: controller.signal, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      reservations.push(bytes);
      if (reservations.length === deny) throw reason;
      live += bytes;
      let active = true;
      return () => { assert.ok(active); active = false; live -= bytes; released++; };
    } }
  };
  return { context, controller, reservations,
    deny(at: number, error: unknown) { deny = at; reason = error; },
    get live() { return live; }, get released() { return released; },
    get stdout() { return stdout; }, get stderr() { return stderr; } };
}

test('admits initial Wasm memory and each actual growth before allocation, then releases it', async t => {
  const f = await fixture();
  const grow = WebAssembly.Memory.prototype.grow;
  const dispose = QuickJSAsyncContext.prototype.dispose;
  let disposed = false;
  t.mock.method(QuickJSAsyncContext.prototype, 'dispose', function(this: QuickJSAsyncContext) {
    assert.equal(f.live, allocated);
    dispose.call(this);
    disposed = true;
  });
  const reserve = f.context.memoryBudget.reserve;
  f.context.memoryBudget.reserve = bytes => {
    const release = reserve(bytes);
    return () => { assert.ok(disposed); release(); };
  };
  let growths = 0, allocated = 0;
  t.mock.method(WebAssembly.Memory.prototype, 'grow', function(this: WebAssembly.Memory, pages: number) {
    assert.equal(f.live, this.buffer.byteLength + pages * 65536);
    const result = grow.call(this, pages);
    growths++;
    allocated = this.buffer.byteLength;
    return result;
  });
  f.context.args = ['-e', 'const a = new Uint8Array(72 * 1024 * 1024); a[a.length-1] = 42; console.log(a[a.length-1]);'];
  f.context.stdout.write = async bytes => {
    assert.equal(f.live, allocated);
    assert.equal(new TextDecoder().decode(bytes), '42\n');
  };
  try {
    assert.deepEqual(await createNodeCommand().execute(f.context), { exitCode: 0 });
    assert.ok(growths > 0);
    assert.equal(f.reservations[0], 16 * 1024 * 1024);
    assert.equal(f.reservations.reduce((sum, bytes) => sum + bytes, 0), allocated);
    assert.equal(f.released, f.reservations.length);
    assert.equal(f.live, 0);
  } finally { await f.context.fs.destroy(); }
});

for (const at of [1, 2]) for (const reason of [new RangeError('memory refusal'), undefined]) {
  test(`preserves ${String(reason)} on reservation ${at} despite guest catches and allocator retries`, async () => {
    const f = await fixture();
    f.deny(at, reason);
    f.context.args = ['-e', 'try { new Uint8Array(72 * 1024 * 1024); } catch {} console.log("escaped");'];
    try {
      await assert.rejects(Promise.resolve(createNodeCommand().execute(f.context)), error => error === reason);
      assert.equal(f.stdout, '');
      assert.equal(f.stderr, '');
      assert.equal(f.reservations.length, at);
      assert.equal(f.released, at - 1);
      assert.equal(f.live, 0);
    } finally { await f.context.fs.destroy(); }
  });
}

for (const outcome of ['error', 'cancel']) test(`releases actual guest memory after ${outcome}`, async () => {
  const f = await fixture();
  const reason = new Error('cancel memory');
  f.context.args = ['-e', 'const a = new Uint8Array(72 * 1024 * 1024); console.log("ready"); throw new Error("guest");'];
  f.context.stdout.write = async () => {
    assert.ok(f.live > 72 * 1024 * 1024);
    if (outcome === 'cancel') f.controller.abort(reason);
  };
  try {
    const result = Promise.resolve(createNodeCommand().execute(f.context));
    if (outcome === 'cancel') await assert.rejects(result, error => error === reason);
    else assert.deepEqual(await result, { exitCode: 1 });
    assert.equal(f.live, 0);
    assert.equal(f.released, f.reservations.length);
  } finally { await f.context.fs.destroy(); }
});

test('releases a failed native growth reservation before the allocator retries', async t => {
  const f = await fixture();
  const grow = WebAssembly.Memory.prototype.grow;
  let failures = 0;
  t.mock.method(WebAssembly.Memory.prototype, 'grow', function(this: WebAssembly.Memory, pages: number) {
    assert.equal(f.live, this.buffer.byteLength + pages * 65536);
    if (!failures++) throw new RangeError('native growth failed');
    return grow.call(this, pages);
  });
  f.context.args = ['-e', 'console.log(new Uint8Array(72 * 1024 * 1024).length);'];
  try {
    assert.deepEqual(await createNodeCommand().execute(f.context), { exitCode: 0 });
    assert.ok(failures > 1);
    assert.equal(f.live, 0);
    assert.equal(f.released, f.reservations.length);
  } finally { await f.context.fs.destroy(); }
});

test('omitting the owner memory budget retains the native loader allocation path', async t => {
  const f = await fixture();
  const grow = WebAssembly.Memory.prototype.grow;
  let growths = 0;
  t.mock.method(WebAssembly.Memory.prototype, 'grow', function(this: WebAssembly.Memory, pages: number) {
    assert.equal(Object.hasOwn(this, 'grow'), false);
    growths++;
    return grow.call(this, pages);
  });
  const { memoryBudget: ignoredMemoryBudget, ...context } = f.context;
  try {
    assert.deepEqual(await createNodeCommand().execute({ ...context,
      args: ['-e', 'console.log(new Uint8Array(72 * 1024 * 1024).length);']
    }), { exitCode: 0 });
    assert.ok(growths > 0);
    assert.equal(f.reservations.length, 0);
  } finally { await f.context.fs.destroy(); }
});
