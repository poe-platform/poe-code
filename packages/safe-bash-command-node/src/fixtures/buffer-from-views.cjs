const assert = require('node:assert/strict');

// Recorded Node 22.22.0 bytes; no reference executable is needed by the guest tests.
const values = [0, 127, 128, 255, 256, -1, 257, 1.9, -1.9, 0x1234, NaN, Infinity, -Infinity];
const numeric = [0, 127, 128, 255, 0, 255, 1, 1, 255, 52, 0, 0, 0];
const clamped = [0, 127, 128, 255, 255, 0, 255, 2, 0, 255, 0, 255, 0];
for (const Type of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array]) {
  for (const length of [0, values.length]) {
    const storage = new Type(length + 4).fill(42);
    const view = storage.subarray(2, 2 + length);
    if (length) view.set(values);
    const bytes = Buffer.from(view);
    const expected = length ? (Type === Uint8ClampedArray ? clamped : numeric) : [];
    assert.deepEqual(Array.from(bytes), expected, Type.name);
    assert.equal(Buffer.isBuffer(bytes), true);
    assert.equal(bytes instanceof Uint8Array, true);
    assert.equal(bytes.buffer === view.buffer, false);
    if (length) {
      view[0] = 73;
      assert.deepEqual(Array.from(bytes), expected);
      bytes[1] = 91;
      assert.equal(view[1], 127);
    }
    assert.equal(storage[0], 42);
    assert.equal(storage[storage.length - 1], 42);
  }
}
assert.deepEqual(Array.from(Buffer.from(new Uint16Array([0x1234, 0x5678]))), [0x34, 0x78]);
for (const Type of [BigInt64Array, BigUint64Array]) {
  let error;
  try { Buffer.from(new Type([1n])); } catch (caught) { error = caught; }
  assert.equal(error instanceof TypeError, true);
}
const storage = new Uint8Array([90, 1, 2, 91]);
const shared = Buffer.from(storage.buffer, 1, 2);
storage[1] = 73;
assert.deepEqual(Array.from(shared), [73, 2]);
shared[1] = 74;
assert.deepEqual(Array.from(storage), [90, 73, 74, 91]);
assert.equal(shared.buffer, storage.buffer);
for (const Type of [Int8Array, Uint8ClampedArray, Uint16Array, Float64Array]) {
  let error;
  try { Buffer.alloc(0).equals(new Type(0)); } catch (caught) { error = caught; }
  assert.equal(error instanceof TypeError, true);
}
console.log('ok');
