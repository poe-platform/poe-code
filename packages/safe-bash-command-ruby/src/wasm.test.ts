import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limitRubyMemory } from './wasm.js';

const header = [0, 97, 115, 109, 1, 0, 0, 0];
const memoryExport = [7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0];

test('the WASM memory itself refuses growth beyond the configured limit', async () => {
  const bytes = Uint8Array.from([...header, 5, 3, 1, 0, 1, ...memoryExport]);
  const { instance } = await WebAssembly.instantiate(limitRubyMemory(bytes, 2 * 65536));
  const memory = instance.exports.memory as WebAssembly.Memory;
  assert.equal(memory.grow(1), 1);
  assert.throws(() => memory.grow(1), RangeError);
  assert.equal(bytes[11], 0, 'input bytes remain owned by the caller');
});

test('an existing tighter maximum is preserved', async () => {
  const bytes = Uint8Array.from([...header, 5, 4, 1, 1, 1, 1, ...memoryExport]);
  const { instance } = await WebAssembly.instantiate(limitRubyMemory(bytes, 2 * 65536));
  assert.throws(() => (instance.exports.memory as WebAssembly.Memory).grow(1), RangeError);
});

test('invalid or insufficient memory bounds fail before instantiation', () => {
  const bytes = Uint8Array.from([...header, 5, 3, 1, 0, 2]);
  for (const limit of [0, Infinity, 65535, 65536]) assert.throws(() => limitRubyMemory(bytes, limit));
  assert.throws(() => limitRubyMemory(Uint8Array.from(header), 65536));
});
