import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interruptImageMagickLoops } from './wasm.js';

const text = (value: string) => [value.length, ...new TextEncoder().encode(value)];
const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes];
function fixture(body: number[]) {
  return Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [2, 96, 0, 1, 124, 96, 0, 0]),
    // Memory before the function makes import indices differ from function indices.
    ...section(2, [2, ...text('env'), ...text('memory'), 2, 1, 1, 1,
      ...text('env'), ...text('emscripten_get_now'), 0, 0]),
    ...section(3, [1, 1]),
    ...section(6, [1, 127, 1, 65, 7, 11]),
    ...section(7, [2, ...text('run'), 0, 1, ...text('existing'), 3, 0]),
    ...section(10, [1, body.length + 1, 0, ...body]),
    ...section(11, [1, 0, 65, 8, 11, 1, 42]),
  ]);
}

for (const [name, body] of [
  ['loop', [3, 64, 12, 0, 11, 11]],
  ['recursion', [16, 1, 11]],
  ['SIMD followed by loop', [253, 12, ...new Array<number>(16).fill(3), 253, 21, 3, 26, 3, 64, 12, 0, 11, 11]],
] as const) test(`cancellation traps ${name} while preserving the original module authority`, async () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const original = fixture([...body]);
  const saved = original.slice();
  const prepared = interruptImageMagickLoops(original);
  let checks = 0;
  const { instance } = await WebAssembly.instantiate(prepared, { env: {
    memory, emscripten_get_now() { checks++; return -1; },
  } });
  assert.throws(() => (instance.exports.run as () => void)(), WebAssembly.RuntimeError);
  assert.equal(checks, 1);
  assert.deepEqual(original, saved);
  assert.deepEqual(Object.keys(instance.exports), ['run', 'existing']);
  assert.equal((instance.exports.existing as WebAssembly.Global).value, 7);
  assert.equal(new Uint8Array(memory.buffer)[8], 42);
  assert.throws(() => memory.grow(1), RangeError);
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(prepared)),
    WebAssembly.Module.imports(new WebAssembly.Module(original)));
});

test('normal checkpoints preserve successful execution and reset their private fuel', async () => {
  let checks = 0;
  const { instance } = await WebAssembly.instantiate(interruptImageMagickLoops(fixture([11])), { env: {
    memory: new WebAssembly.Memory({ initial: 1, maximum: 1 }),
    emscripten_get_now() { checks++; return 123; },
  } });
  for (let count = 0; count < 8192; count++) (instance.exports.run as () => void)();
  assert.equal(checks, 2);
});

test('unknown instructions and a changed clock signature fail closed', () => {
  assert.throws(() => interruptImageMagickLoops(fixture([254, 0, 11])), /Unsupported ImageMagick WASM/);
  const changed = fixture([11]);
  changed[15] = 127; // The clock must return f64, not i32.
  assert.throws(() => interruptImageMagickLoops(changed), /Unsupported ImageMagick WASM/);
});
