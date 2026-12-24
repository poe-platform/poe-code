import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interruptTypstLoops, limitTypstMemory } from './wasm.js';

const header = [0, 97, 115, 109, 1, 0, 0, 0];
const memoryExport = [7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0];

test('the WASM memory itself refuses growth beyond the configured limit', async () => {
  const bytes = Uint8Array.from([...header, 5, 3, 1, 0, 1, ...memoryExport]);
  const { instance } = await WebAssembly.instantiate(limitTypstMemory(bytes, 2 * 65536));
  const memory = instance.exports.memory as WebAssembly.Memory;
  assert.equal(memory.grow(1), 1);
  assert.throws(() => memory.grow(1), RangeError);
  assert.equal(bytes[11], 0, 'input bytes remain owned by the caller');
});

test('an existing tighter maximum is preserved', async () => {
  const bytes = Uint8Array.from([...header, 5, 4, 1, 1, 1, 1, ...memoryExport]);
  const { instance } = await WebAssembly.instantiate(limitTypstMemory(bytes, 2 * 65536));
  assert.throws(() => (instance.exports.memory as WebAssembly.Memory).grow(1), RangeError);
});

test('invalid or insufficient memory bounds fail before instantiation', () => {
  const bytes = Uint8Array.from([...header, 5, 3, 1, 0, 2]);
  for (const limit of [0, Infinity, 65535, 65536]) assert.throws(() => limitTypstMemory(bytes, limit));
  assert.throws(() => limitTypstMemory(Uint8Array.from(header), 65536));
});

const text = (value: string) => [value.length, ...new TextEncoder().encode(value)];
const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes];
function fixture(body: number[]) {
  return Uint8Array.from([
    ...header,
    ...section(1, [2, 96, 1, 127, 1, 127, 96, 0, 0]),
    ...section(2, [1, ...text('wbg'), ...text('__wbg___wbindgen_is_undefined_f6b95eab589e0269'), 0, 0]),
    ...section(3, [1, 1]),
    ...section(5, [1, 0, 1]),
    ...section(7, [2, ...text('run'), 0, 1, ...text('memory'), 2, 0]),
    ...section(10, [1, body.length + 1, 0, ...body]),
    ...section(11, [1, 0, 65, 8, 11, 1, 42]),
  ]);
}

for (const [name, body] of [
  ['loop', [3, 64, 12, 0, 11, 11]],
  ['recursion', [16, 1, 11]],
] as const) test(`private WASM checkpoints interrupt ${name} without changing data or exports`, async () => {
  let checks = 0;
  const reason = new Error('cancelled');
  const { instance } = await WebAssembly.instantiate(interruptTypstLoops(fixture([...body])), {
    wbg: { __wbg___wbindgen_is_undefined_f6b95eab589e0269(clock: number) {
      assert.equal(clock, -1);
      checks++; throw reason;
    } },
  });
  assert.throws(() => (instance.exports.run as () => void)(), error => error === reason);
  assert.equal(checks, 1);
  assert.deepEqual(Object.keys(instance.exports), ['run', 'memory']);
  assert.equal(new Uint8Array((instance.exports.memory as WebAssembly.Memory).buffer)[8], 42);
});

test('Typst SIMD constants preserve vector immediates while instrumenting loops', async () => {
  const bytes = fixture([0xfd, 12, ...new Array<number>(16).fill(3), 26, 3, 64, 12, 0, 11, 11]);
  const reason = new Error('cancelled');
  const { instance } = await WebAssembly.instantiate(interruptTypstLoops(bytes), {
    wbg: { __wbg___wbindgen_is_undefined_f6b95eab589e0269() { throw reason; } },
  });
  assert.throws(() => (instance.exports.run as () => void)(), error => error === reason);
});

test('Typst exception tables retain their block and catch immediates', async () => {
  const bytes = fixture([0x1f, 0x40, 0, 0x0b, 3, 64, 12, 0, 11, 11]);
  const reason = new Error('cancelled');
  const { instance } = await WebAssembly.instantiate(interruptTypstLoops(bytes), {
    wbg: { __wbg___wbindgen_is_undefined_f6b95eab589e0269() { throw reason; } },
  });
  assert.throws(() => (instance.exports.run as () => void)(), error => error === reason);
});

for (const mib of [128, 256, 512]) test(`prepared loop checks preserve the ${mib} MiB memory cap`, async () => {
  const bytes = fixture([3, 64, 12, 0, 11, 11]);
  const maxBytes = mib * 1024 * 1024;
  const prepared = limitTypstMemory(interruptTypstLoops(bytes), maxBytes);
  assert.deepEqual(prepared, interruptTypstLoops(limitTypstMemory(bytes, maxBytes)));
  const reason = new Error('cancelled');
  const { instance } = await WebAssembly.instantiate(prepared, {
    wbg: { __wbg___wbindgen_is_undefined_f6b95eab589e0269() { throw reason; } },
  });
  const memory = instance.exports.memory as WebAssembly.Memory;
  assert.equal(memory.grow(maxBytes / 65536 - 1), 1);
  assert.throws(() => memory.grow(1), RangeError);
  assert.throws(() => (instance.exports.run as () => void)(), error => error === reason);
});
