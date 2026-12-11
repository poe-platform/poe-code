import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPythonWasmSource } from './default-wasm.js';

const bound = new Function(`return (${defaultPythonWasmSource})`)() as (bytes: Uint8Array) => Uint8Array<ArrayBuffer>;
const text = (value: string) => [value.length, ...new TextEncoder().encode(value)];
const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes];
function fixture(body: number[]) {
  return Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [2, 96, 0, 1, 127, 96, 0, 0]),
    ...section(2, [1, ...text('wasi_snapshot_preview1'), ...text('sched_yield'), 0, 0]),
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
] as const) test(`Wasm checkpoints interrupt ${name} and preserve data and memory limits`, async () => {
  let checks = 0;
  const reason = new Error('cancelled');
  const { instance } = await WebAssembly.instantiate(bound(fixture([...body])), {
    wasi_snapshot_preview1: { sched_yield() { checks++; throw reason; } },
  });
  assert.throws(() => (instance.exports.run as () => void)(), error => error === reason);
  assert.equal(checks, 1);
  const memory = instance.exports.memory as WebAssembly.Memory;
  assert.equal(new Uint8Array(memory.buffer)[8], 42);
  assert.throws(() => memory.grow(4096), RangeError);
});

test('Wasm instrumentation rejects unsupported instructions instead of skipping checkpoints', () => {
  assert.throws(() => bound(fixture([0xfd, 12, ...new Array<number>(16).fill(0), 26, 11])), /Unsupported Python WASI/);
});
