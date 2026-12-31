const assert = require('node:assert/strict');
const util = require('node:util');

// Text and Uint8Array strings recorded with Node 22.22.0.
const cases = [
  [[], '', ''],
  [[65, 66], 'AB', '65,66'],
  [[0, 1, 255], '\0\x01�', '0,1,255'],
  [[0xe2, 0x82, 0xac], '€', '226,130,172'],
  [[0xf0, 0x9f, 0x99, 0x82], '🙂', '240,159,153,130'],
  [[0xe0, 0x80], '��', '224,128'],
  [[10, 13, 9, 37, 115], '\n\r\t%s', '10,13,9,37,115'],
  [[0xc3, 0xa9, 0, 65], 'é\0A', '195,169,0,65'],
];
let count = 0;
for (const format of [util.format, util.formatWithOptions.bind(null, { colors: false })]) {
  for (const [bytes, text, arrayText] of cases) {
    const parent = Buffer.from([17, ...bytes, 19]);
    const subclass = Object.setPrototypeOf(Buffer.from(bytes), (class Bytes extends Buffer {}).prototype);
    const custom = Buffer.from(bytes);
    custom.toString = () => 'custom';
    for (const [value, expected] of [
      [Buffer.from(bytes), text], [parent.subarray(1, 1 + bytes.length), text],
      [subclass, text], [custom, 'custom'], [Uint8Array.from(bytes), arrayText],
      [{ toString() { return 'custom'; } }, 'custom'],
    ]) {
      assert.equal(format('%s', value), expected);
      assert.equal(format('[%s]', value), '[' + expected + ']');
      assert.equal(format('%s|%s', value, value), expected + '|' + expected);
      assert.equal(format('%s %% %d', value, 7), expected + ' % 7');
      assert.equal(format('%s %j', value, { a: 1 }), expected + ' {"a":1}');
      count += 5;
    }
    assert.deepEqual(Array.from(parent), [17, ...bytes, 19]);
    assert.deepEqual(Array.from(subclass), bytes);
    assert.equal(String(subclass), text);
  }
  const buffer = Buffer.from('12');
  assert.equal(format('%d %i %f %j', buffer, buffer, buffer, buffer), '12 12 12 {"type":"Buffer","data":[49,50]}');
  assert.equal(format('%s %O %o', { a: 1 }, { b: 2 }, { c: 3 }), '{ a: 1 } { b: 2 } { c: 3 }');
  assert.equal(format('%% %s %d', buffer, 7, { a: 1 }), '% 12 7 { a: 1 }');
  // Non-string placeholders and extra arguments must still inspect Buffers.
  assert.equal(format('%O', buffer), util.inspect(buffer));
  assert.equal(format('extra', buffer), 'extra ' + util.inspect(buffer));
  assert.equal(format('%%'), '%%');
}
console.log(count + ' cases passed');
const buffer = Buffer.from('AB');
console.log(JSON.stringify(util.format('%s', buffer)));
console.log('%s', buffer);
console.log(JSON.stringify(String(buffer)));
console.error('%s', buffer);
