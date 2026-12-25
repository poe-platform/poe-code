import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import node22 from './fixtures/buffer-bigint-node22.json' with { type: 'json' };

// Recorded with Node 22.22.0; reference commands never run in the test suite.
function probe() {
  const rows: unknown[] = [];
  for (const suffix of ['UInt64LE', 'UInt64BE', 'Int64LE', 'Int64BE']) {
    const read = 'readBig' + suffix, write = 'writeBig' + suffix;
    for (const value of [0n, 1n, -1n, 2n ** 53n + 1n, -(2n ** 53n + 1n), -(2n ** 63n), 2n ** 63n - 1n, 2n ** 63n + 1n, 2n ** 64n - 1n, -(2n ** 63n) - 1n, 2n ** 64n]) {
      const storage = Buffer.alloc(12, 127), view = storage.subarray(2, 11);
      try {
        const end = Reflect.apply(Reflect.get(view, write), view, [value, 1]);
        const restored = Reflect.apply(Reflect.get(view, read), view, [1]);
        rows.push([suffix, String(value), end, typeof restored, String(restored), storage.toString('hex')]);
      } catch (error) {
        const failure = error as Error & { code?: string };
        rows.push([suffix, String(value), failure.name, failure.code ?? null, storage.toString('hex')]);
      }
    }
    for (const value of [undefined, null, true, 1, 1.5, NaN, Infinity, '1', {}, Symbol('value'), Object(1n)]) {
      const bytes = Buffer.alloc(8, 127);
      try {
        const end = Reflect.apply(Reflect.get(bytes, write), bytes, [value]);
        rows.push([write, String(value), end, String(Reflect.apply(Reflect.get(bytes, read), bytes, [])), bytes.toString('hex')]);
      } catch (error) {
        const failure = error as Error & { code?: string };
        rows.push([write, String(value), failure.name, failure.code ?? null, bytes.toString('hex')]);
      }
    }
    for (const method of [read, write]) {
      for (const [length, offset] of [[8, undefined], [8, 0], [9, 1], [8, 1], [8, -1], [8, 0.5], [8, NaN], [8, Infinity], [8, -Infinity], [8, '0'], [8, null], [8, 0n], [0, 0], [7, 0], [7, -1], [7, 0.5], [7, '0']] as const) {
        const storage = Buffer.alloc(12, 127), bytes = storage.subarray(2, 2 + length);
        try {
          const value = Reflect.apply(Reflect.get(bytes, method), bytes, method === write ? [1n, offset] : [offset]);
          rows.push([method, length, String(offset), typeof value, String(value), storage.toString('hex')]);
        } catch (error) {
          const failure = error as Error & { code?: string };
          rows.push([method, length, String(offset), failure.name, failure.code ?? null, storage.toString('hex')]);
        }
      }
    }
    // Validation must not partially mutate the selected bytes, even with multiple bad arguments.
    for (const [value, offset] of [[1, 1], [1n << 65n, '0'], [undefined, -1], [1n, null]]) {
      const bytes = Buffer.alloc(8, 127);
      try { Reflect.apply(Reflect.get(bytes, write), bytes, [value, offset]); rows.push('accepted'); }
      catch (error) {
        const failure = error as Error & { code?: string };
        rows.push([write, String(value), String(offset), failure.name, failure.code ?? null, bytes.toString('hex')]);
      }
    }
  }
  for (const endian of ['LE', 'BE']) {
    const bytes = Buffer.alloc(8);
    rows.push(Reflect.get(Buffer.prototype, 'readBigUint64' + endian) === Reflect.get(Buffer.prototype, 'readBigUInt64' + endian));
    rows.push(Reflect.get(Buffer.prototype, 'writeBigUint64' + endian) === Reflect.get(Buffer.prototype, 'writeBigUInt64' + endian));
    rows.push(Reflect.apply(Reflect.get(bytes, 'writeBigUint64' + endian), bytes, [2n ** 64n - 1n]));
    rows.push(String(Reflect.apply(Reflect.get(bytes, 'readBigUint64' + endian), bytes, [])));
  }
  return rows;
}

for (const profile of ['quickjs', 'safejs']) {
  test(`Buffer BigInt reads and writes match recorded Node 22 semantics in ${profile}`, async () => {
    let command = createNodeCommand();
    if (profile === 'safejs') {
      const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
      const { createNodeCommand } = await import('./commands/node/index.js');
      command = createNodeCommand({ runtime: { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) } });
    }
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      const result = await command.execute({
        command: 'node', args: ['-e', `console.log(JSON.stringify((${probe.toString()})()));`], fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      const actual = JSON.parse(stdout);
      assert.equal(actual.length, node22.length);
      for (let i = 0; i < node22.length; i++) assert.deepEqual(actual[i], node22[i], `row ${i}`);
    } finally { await fs.destroy(); }
  });
}
