const assert = require('node:assert/strict');

// Recorded Node 26.15.0 results; all inputs and expectations stay in memory.
for (const [name, value, args, expected] of [
  ['boxed UTF-8', new String('café'), [], [99, 97, 102, 195, 169]],
  ['boxed hex', new String('ff01'), ['hex'], [255, 1]],
  ['valueOf string', {valueOf() { return 'ff01'; }}, ['hex'], [255, 1]],
  ['valueOf empty string', {length: 1, 0: 99, valueOf() { return ''; }}, [], []],
  ['valueOf array', {valueOf() { return [257, -1]; }}, [], [1, 255]],
  ['valueOf Buffer', {valueOf() { return Buffer.from([7, 8]); }}, [], [7, 8]],
  ['valueOf numeric view', {valueOf() { return new Uint16Array([257, 65535]); }}, [], [1, 255]],
  ['valueOf indexed object', {valueOf() { return {0: 42, length: 1}; }}, [], [42]],
  ['valueOf Buffer JSON', {valueOf() { return {type: 'Buffer', data: [257, -1]}; }}, [], [1, 255]],
  ['recursive valueOf', {valueOf() { return {valueOf() { return new String('ff01'); }}; }}, ['hex'], [255, 1]],
  ['self fallback', {0: 42, length: 1, valueOf() { return this; }}, [], [42]],
  ['valueOf before indexed', {0: 42, length: 1, valueOf() { return [7]; }}, [], [7]],
  ['valueOf before JSON', {type: 'Buffer', data: [42], valueOf() { return [7]; }}, [], [7]],
  ['invalid converted object', {0: 42, length: 1, valueOf() { return {}; }}, [], 'TypeError'],
  ['non-callable valueOf', {0: 42, length: 1, valueOf: 1}, [], 'TypeError'],
  ['primitive string', {[Symbol.toPrimitive]() { return 'ff01'; }}, ['hex'], [255, 1]],
  ['recursive primitive', {valueOf() { return {[Symbol.toPrimitive]() { return 'ff01'; }}; }}, ['hex'], [255, 1]],
  ['primitive array rejected', {[Symbol.toPrimitive]() { return [42]; }}, [], 'TypeError'],
  ['primitive boxed string rejected', {[Symbol.toPrimitive]() { return new String('a'); }}, [], 'TypeError'],
  ['primitive number rejected', {[Symbol.toPrimitive]() { return 42; }}, [], 'TypeError'],
  ['non-callable primitive', {[Symbol.toPrimitive]: 'a'}, [], 'TypeError'],
  ['primitive input rejected', 42, [], 'TypeError'],
  ['function hooks ignored', Object.assign(() => {}, {valueOf() { return 'a'; }}), [], 'TypeError'],
]) {
  let actual;
  try { actual = Array.from(Buffer.from(value, ...args)); }
  catch (error) { actual = error.name; }
  assert.deepEqual(actual, expected, name);
}

for (const ignored of [undefined, null, 0, 42, false, true, 1n, Symbol('ignored'), () => {}]) {
  assert.deepEqual(Array.from(Buffer.from({0: 42, length: 1, valueOf() { return ignored; }})), [42]);
}
for (const valueOf of [undefined, null, false, 0]) {
  assert.deepEqual(Array.from(Buffer.from({0: 42, length: 1, valueOf})), [42]);
}

const calls = [];
const hooked = {
  valueOf() { calls.push(['valueOf', this === hooked]); return this; },
  [Symbol.toPrimitive](hint) { calls.push(['primitive', this === hooked, hint]); return 'ff01'; },
};
assert.deepEqual(Array.from(Buffer.from(hooked, 'hex')), [255, 1]);
assert.deepEqual(calls, [['valueOf', true], ['primitive', true, 'string']]);
for (const value of [{0: 42, length: 1}, {type: 'Buffer', data: [42]}, {length: 0}, {length: '1'}, new DataView(new ArrayBuffer(0))]) {
  Object.defineProperty(value, Symbol.toPrimitive, {get() { throw new Error('ordinary conversion must win'); }});
  assert.deepEqual(Array.from(Buffer.from(value)), value.length === 1 || value.type === 'Buffer' ? [42] : []);
}

const storage = new Uint8Array([90, 1, 2, 91]);
Object.defineProperty(storage.buffer, 'valueOf', {get() { throw new Error('ArrayBuffer must win'); }});
const shared = Buffer.from({valueOf() { return {valueOf() { return storage.buffer; }}; }}, 1, 2);
assert.equal(shared.buffer === storage.buffer, true);
assert.deepEqual(Array.from(shared), [1, 2]);
shared[0] = 73;
assert.deepEqual(Array.from(storage), [90, 73, 2, 91]);
const original = Buffer.from([7, 8]);
const copy = Buffer.from({valueOf() { return original; }});
original[0] = 99;
assert.deepEqual(Array.from(copy), [7, 8]);

const sentinel = new Error('hook failed');
for (const key of ['valueOf', Symbol.toPrimitive]) {
  for (const descriptor of [{get() { throw sentinel; }}, {value() { throw sentinel; }}]) {
    let caught;
    try { Buffer.from(Object.defineProperty({}, key, descriptor)); }
    catch (error) { caught = error; }
    assert.equal(caught === sentinel, true);
  }
}
console.log('ok');
