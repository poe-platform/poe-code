import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

function probe(large = true) {
  const rows: unknown[] = [];
  for (const length of [0, 1, 3, 31, ...(large ? [65535, 65536, 65537] : [257])]) {
    const storage = Buffer.alloc(length + 7, 120);
    const a = storage.subarray(3, length + 3);
    const b = new Uint8Array(length + 9).subarray(5, length + 5);
    b.fill(120);
    rows.push(a.equals(b), a.equals(a), a.equals(Buffer.alloc(length + 1, 120)));
    for (const index of new Set([0, length - 1, 65535, 65536])) {
      if (index < 0 || index >= length) continue;
      b[index] = 121;
      rows.push(a.equals(b));
      b[index] = 120;
    }
    rows.push(a[0] ?? null, b[0] ?? null, storage[2], storage[length + 3]);
  }
  for (const other of [undefined, null, [], {}, 'x', 1, new Int8Array(0), new Uint8ClampedArray(0), new DataView(new ArrayBuffer(0)), new ArrayBuffer(0)]) {
    try { rows.push(Reflect.apply(Buffer.prototype.equals, Buffer.alloc(0), [other])); }
    catch (error) { rows.push((error as Error).name); }
  }
  const a = Buffer.from([1, 2, 3]);
  // Native equality ignores user-overridden iteration and serialization hooks.
  for (const name of ['every', 'toJSON', 'subarray', Symbol.iterator]) {
    Object.defineProperty(a, name, { value() { throw new Error('unexpected hook'); } });
  }
  rows.push(a.equals(Buffer.from([1, 2, 3])), a.equals(Buffer.alloc(0)), a.equals(a));
  const hidden = Buffer.alloc(257, 120), copy = Buffer.from(hidden);
  for (const name of ['length', 'byteLength', 'buffer', 'byteOffset', 'constructor']) {
    Object.defineProperty(hidden, name, { get() { throw new Error('unexpected property read'); } });
  }
  rows.push(hidden.equals(copy), hidden.equals(hidden));
  const empty = Buffer.alloc(0);
  Object.defineProperty(empty, 'buffer', { get() { throw new Error('empty buffer read'); } });
  rows.push(empty.equals(Buffer.alloc(0)));
  return rows;
}

for (const profile of ['quickjs', 'safejs']) {
  for (const scenario of ['native semantics', 'no per-byte callbacks']) {
    test(`Buffer.equals: ${scenario} in ${profile}`, async () => {
      let command = createNodeCommand();
      if (profile === 'safejs') {
        const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
        const { createNodeCommand } = await import('./commands/node/index.js');
        command = createNodeCommand({ runtime: { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) }, limits: { maxSteps: 10000000 } });
      }
      const fs = createMemoryFuseFileSystem();
      let stdout = '', stderr = '';
      try {
        const source = scenario === 'native semantics' ? `console.log(JSON.stringify((${probe.toString()})(${profile === 'quickjs'})));` : `
          const a = Buffer.alloc(${profile === 'quickjs' ? 65536 : 256}, 120), b = Buffer.from(a);
          let callbacks = 0;
          const every = Uint8Array.prototype.every;
          Uint8Array.prototype.every = function(callback) {
            return every.call(this, (value, index) => { callbacks++; return callback(value, index); });
          };
          const equal = a.equals(b);
          Uint8Array.prototype.every = every;
          console.log(JSON.stringify({equal, callbacks}));
        `;
        const result = await command.execute({
          command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(JSON.parse(stdout), scenario === 'native semantics' ? probe(profile === 'quickjs') : { equal: true, callbacks: 0 });
      } finally { await fs.destroy(); }
    });
  }
}

for (const failure of ['budget', 'abort', 'output']) {
  test(`Buffer.equals releases guest resources after ${failure} failure`, async t => {
    const fs = createMemoryFuseFileSystem();
    const release = t.mock.method(fs, 'release');
    const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
    const controller = new AbortController();
    const reason = new Error(failure);
    let started = false, checks = 0, stdout = '', stderr = '';
    try {
      const execution = Promise.resolve(createNodeCommand({ limits: { outputBytes: 64 } }).execute({
        command: 'node', args: ['-e', `
          require('fs').openSync('/retained', 'w');
          setTimeout(() => console.log('late'), 10000);
          process.on('exit', () => console.log('exit'));
          const a = Buffer.alloc(262144, 120), b = Buffer.from(a);
          console.log('started');
          ${failure === 'output' ? "if (!a.equals(b)) throw Error('mismatch'); console.log('x'.repeat(65));" : "while (a.equals(b)) {}"}
          console.log('finished');
        `], fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
        ...{ checkBudget() {
          if (!started || ++checks < 20 || failure === 'output') return;
          if (failure === 'abort') controller.abort(reason);
          else throw reason;
        } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); started = true; } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }));
      if (failure === 'output') {
        assert.equal((await execution).exitCode, 1);
        assert.match(stderr, /output limit exceeded/);
      } else {
        await assert.rejects(execution, error => error === reason);
        assert.equal(stderr, '');
      }
      assert.equal(stdout, 'started\n');
      assert.equal(release.mock.callCount(), 1);
      assert.equal(dispose.mock.callCount(), 1);
      const vm = dispose.mock.calls[0]!.this;
      assert.ok(vm instanceof QuickJSAsyncContext);
      assert.equal(vm.alive, false);
    } finally { controller.abort(); await fs.destroy(); }
  });
}

test('Buffer.equals copies bounded binary chunks and releases every host view', async t => {
  const getArrayBuffer = QuickJSAsyncContext.prototype.getArrayBuffer;
  const lengths: number[] = [];
  const views: ReturnType<typeof getArrayBuffer>[] = [];
  t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer', function (this: QuickJSAsyncContext, ...args: Parameters<typeof getArrayBuffer>) {
    const view = getArrayBuffer.apply(this, args);
    lengths.push(view.value.length);
    views.push(view);
    return view;
  });
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `
        const a = Buffer.alloc(131075, 120), b = Buffer.from(a);
        const stringify = JSON.stringify, from = Array.from, call = Function.prototype.call;
        JSON.stringify = Array.from = Function.prototype.call = () => { throw Error('unexpected conversion'); };
        let equal;
        try { equal = a.equals(b); }
        finally { JSON.stringify = stringify; Array.from = from; Function.prototype.call = call; }
        console.log(equal, a[0], b[0], typeof globalThis.__bufferEquals);
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'true 120 120 undefined\n');
    assert.deepEqual(lengths, [65536, 65536, 65536, 65536, 3, 3]);
    assert.ok(views.every(view => !view.alive));
  } finally { await fs.destroy(); }
});

for (const mismatch of [false, true]) {
  test(`Buffer.equals ${mismatch ? 'short-circuits a first-byte mismatch' : 'enforces the host operation quota'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      const result = await createNodeCommand({ limits: { operations: 8 } }).execute({
        command: 'node', args: ['-e', `
          const a = Buffer.alloc(1048576, 120), b = Buffer.from(a);
          ${mismatch ? 'b[0] = 121;' : ''}
          try { console.log(a.equals(b)); } catch {}
        `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, mismatch ? 0 : 1, stderr);
      assert.equal(stdout, mismatch ? 'false\n' : '');
      if (mismatch) assert.equal(stderr, '');
      else assert.match(stderr, /operations limit exceeded/);
    } finally { await fs.destroy(); }
  });
}
