const assert = require('node:assert/strict');

// Recorded Node 26.15.0 expectations; guest tests need no native oracle.
for (const [name, value, expected] of [
  ['indexed', {0: 257, 1: -1, 2: 1.9, length: 3}, [1, 255, 1]],
  ['empty indexed', {length: 0}, []],
  ['fractional length', {0: 12, 1: 34, 2: 56, length: 2.9}, [12, 34]],
  ['empty DataView', new DataView(new ArrayBuffer(0)), []],
  ['offset DataView', new DataView(new Uint8Array([90, 1, 2, 91]).buffer, 1, 2), []],
  ['empty BigInt64Array', new BigInt64Array(0), []],
  ['empty BigUint64Array', new BigUint64Array(0), []],
  ['nonempty BigInt64Array', new BigInt64Array([1n]), 'TypeError'],
  ['nonempty BigUint64Array', new BigUint64Array([1n]), 'TypeError'],
  ['array', [257, -1, 1.9], [1, 255, 1]],
  ['numeric view', new Uint16Array([257, 65535]), [1, 255]],
  ['Buffer JSON', {type: 'Buffer', data: [257, -1]}, [1, 255]],
  ['plain object', {}, 'TypeError'],
  ['sparse indexed', {1: 257, length: 3}, [0, 1, 0]],
  ['negative length', {length: -1}, []],
  ['NaN length', {length: NaN}, []],
  ['string length', {0: 42, length: '1'}, []],
  ['undefined length', {length: undefined}, 'TypeError'],
  ['indexed iterable', {0: 42, length: 1, *[Symbol.iterator]() { yield 99; }}, [42]],
]) {
  let actual;
  try {
    const bytes = Buffer.from(value);
    assert.equal(Buffer.isBuffer(bytes), true, name);
    actual = Array.from(bytes);
  } catch (error) { actual = error.name; }
  assert.deepEqual(actual, expected, name);
}
console.log('ok');
