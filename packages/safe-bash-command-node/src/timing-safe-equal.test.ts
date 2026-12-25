import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}, module = false) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: [...(module ? ['--input-type=module'] : []), '-e', source],
      fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('crypto.timingSafeEqual reproduces Node byte comparisons and length errors', async () => {
  const result = await run(`
    const c = require('crypto');
    console.log(c.timingSafeEqual(Buffer.from('abc'), Buffer.from('abc')),
      c.timingSafeEqual(Buffer.from('abc'), Buffer.from('abd')));
    try { c.timingSafeEqual(Buffer.from('a'), Buffer.from('bb')); }
    catch (e) { console.log(e.code); }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true false\nERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH\n');
});

test('timingSafeEqual accepts byte views, offsets and empty inputs and rejects invalid types', async () => {
  const result = await run(`
    const { timingSafeEqual: equal } = require('node:crypto'), a = require('assert');
    a.strictEqual(equal, require('crypto').timingSafeEqual);
    const bytes = new Uint8Array([0, 255, 128, 65, 0, 0, 0, 0]);
    for (const Type of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
      Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView]) {
      const storage = new Uint8Array(24); storage.fill(99); storage.set(bytes, 8);
      const view = Type === DataView ? new DataView(storage.buffer, 8, 8)
        : new Type(storage.buffer, 8, 8 / Type.BYTES_PER_ELEMENT);
      a.strictEqual(equal(view, bytes.buffer), true);
      a.strictEqual(equal(new Type(new ArrayBuffer(0)), new ArrayBuffer(0)), true);
      storage[15] = 1;
      a.strictEqual(equal(view, bytes), false);
      a.strictEqual(storage[7], 99); a.strictEqual(storage[16], 99);
    }
    a.strictEqual(equal(new Float64Array([0]), new Float64Array([-0])), false);
    for (const value of [undefined, null, 1, 'abc', [], {}, {byteLength:0},
      Object.create(Uint8Array.prototype), Object.create(ArrayBuffer.prototype), new Proxy(bytes, {})]) {
      for (const args of [[value, bytes], [bytes, value], [new Uint8Array(0), value]]) {
        a.throws(() => equal(...args), {name:'TypeError', code:'ERR_INVALID_ARG_TYPE'});
      }
    }
    a.throws(() => equal(bytes, new Uint8Array(1)), {name:'RangeError', code:'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH'});
    console.log('ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ok\n');
});

test('timingSafeEqual is available through named and default ES module imports', async () => {
  const result = await run(`
    import { timingSafeEqual } from 'node:crypto';
    import crypto from 'crypto';
    console.log(timingSafeEqual === crypto.timingSafeEqual,
      timingSafeEqual(new Uint8Array(0), new ArrayBuffer(0)));
  `, {}, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true true\n');
});

test('timingSafeEqual ignores mutable conversion hooks and preserves invocation-owned bytes', async () => {
  const result = await run(`
    const equal = require('crypto').timingSafeEqual;
    const storage = new Uint8Array(65545); storage.fill(120);
    const left = new DataView(storage.buffer, 3, 65537), right = new Uint8Array(65537); right.fill(120);
    for (const value of [left, right]) for (const key of ['length','buffer','byteOffset','byteLength','constructor',Symbol.iterator])
      Object.defineProperty(value, key, {get() { throw Error('mutable property'); }});
    const stringify = JSON.stringify, from = Array.from, set = Uint8Array.prototype.set;
    const prototype = Object.getPrototypeOf(Uint8Array.prototype);
    const length = Object.getOwnPropertyDescriptor(prototype, 'length');
    Object.defineProperty(prototype, 'length', {get() { throw Error('mutable length'); }, configurable:true});
    JSON.stringify = Array.from = Uint8Array.prototype.set = () => { throw Error('conversion'); };
    Object.defineProperty(Uint8Array, Symbol.species, {get() { throw Error('species'); }, configurable:true});
    let result;
    try { result = equal(left, right); }
    finally { JSON.stringify = stringify; Array.from = from; Uint8Array.prototype.set = set; delete Uint8Array[Symbol.species]; Object.defineProperty(prototype, 'length', length); }
    console.log(result, storage[3], right[0]);
    right[0] = 0; console.log(equal(left, right));
    right[0] = 120; right[65536] = 0; console.log(equal(left, right));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true 120 120\nfalse\nfalse\n');
});

for (const mismatch of [false, true]) {
  test(`timingSafeEqual enforces byte and operation limits with mismatch=${mismatch}`, async () => {
    const source = `
      const equal = require('crypto').timingSafeEqual, a = new Uint8Array(65537), b = new Uint8Array(65537);
      ${mismatch ? 'b[0] = 1;' : ''}
      try { equal(a, b); } catch {}
      console.log('success');
    `;
    for (const [program, limits] of [
      [source, {fileBytes:65536}],
      [source.replace('try { equal(a, b); }', 'try { for (let i = 0; i < 100; i++) equal(a, b); }'), {operations:20}],
    ] as const) {
      const result = await run(program, {limits});
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /limit exceeded/);
    }
    const result = await run(source, {limits:{operations:20, fileBytes:65537}});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'success\n');
  });
}
