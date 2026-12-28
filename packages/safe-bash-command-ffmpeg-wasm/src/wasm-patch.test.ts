import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { restoreWasm } from './wasm-patch.js';

function patch(size: number, controls: number[], differences: number[], literals: number[]) {
  const header = Buffer.alloc(12 + controls.length * 4);
  header.writeUInt32LE(size, 0);
  header.writeUInt32LE(controls.length * 4, 4);
  header.writeUInt32LE(differences.length, 8);
  controls.forEach((value, index) => header.writeInt32LE(value, 12 + index * 4));
  return gzipSync(Buffer.concat([header, Buffer.from(differences), Buffer.from(literals)]));
}

test('restores exact executable Wasm bytes with differences and inserted bytes', async () => {
  const expected = Buffer.from('AGFzbQEAAAABBQFgAAF/AwIBAAcKAQZhbnN3ZXIAAAoGAQQAQSoL', 'base64');
  const base = Buffer.from(expected.subarray(0, -2));
  const original = Uint8Array.from(base);
  base[8] = base[8]! + 1;
  const differences = Array(base.length).fill(0) as number[];
  differences[8] = 255;
  const restored = await restoreWasm(base, patch(expected.length, [base.length, 2, 0], differences, [...expected.slice(-2)]));
  assert.deepEqual(restored, Uint8Array.from(expected));
  assert.equal(base[8], original[8]! + 1, 'the shared base is immutable');
  const module = await WebAssembly.compile(restored);
  assert.equal((new WebAssembly.Instance(module).exports.answer as () => number)(), 42);
});

test('supports backward base seeks and zero-filled differences outside the base', async () => {
  const restored = await restoreWasm(Uint8Array.of(10, 20), patch(6,
    [2, 1, -3, 3, 0, 0], [1, 2, 7, 8, 9], [99]));
  assert.deepEqual(restored, Uint8Array.of(11, 22, 99, 7, 18, 29));
});

test('rejects malformed lengths and incomplete output', async () => {
  for (const bytes of [
    gzipSync(Buffer.alloc(4)),
    patch(1, [2, 0, 0], [0, 0], []),
    patch(1, [-1, 0, 0], [], []),
    patch(2, [1, 0, 0], [0], []),
    patch(1, [0, 1, 0], [], []),
  ]) await assert.rejects(restoreWasm(Uint8Array.of(42), bytes), /Invalid Wasm patch/);
});
