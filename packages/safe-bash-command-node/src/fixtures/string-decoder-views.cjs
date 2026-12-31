const assert = require('node:assert/strict');
const { StringDecoder } = require('node:string_decoder');

// Recorded with Node 22.24.0, Node 24.24.0 and Bun 1.4.2, independently
// checked with Python codecs. Columns: empty, empty with prefix, eight bytes,
// eight bytes with prefix. All view types and both input routes agree.
const references = [
  ['utf8', ['', '\ufffd', '\ufffd\ufffdA\u0000\ufffd\ufffdB\u0000', '\u20acA\u0000\ufffd\ufffdB\u0000']],
  ['utf16le', ['', '', '\uac82A\ufffbB', '\u82e2\u41ac\ufb00\u42ff']],
  ['base64', ['', '4g==', 'gqxBAPv/QgA=', '4oKsQQD7/0IA']],
  ['base64url', ['', '4g', 'gqxBAPv_QgA', '4oKsQQD7_0IA']],
  ['ascii', ['', 'b', '\u0002,A\u0000{\u007fB\u0000', 'b\u0002,A\u0000{\u007fB\u0000']],
  ['latin1', ['', '\u00e2', '\u0082\u00acA\u0000\u00fb\u00ffB\u0000', '\u00e2\u0082\u00acA\u0000\u00fb\u00ffB\u0000']],
  ['hex', ['', 'e2', '82ac4100fbff4200', 'e282ac4100fbff4200']],
];
const kinds = [Buffer, Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array,
  Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array,
  BigInt64Array, BigUint64Array, DataView];
let count = 0;
for (const [encoding, expected] of references) {
  for (const Kind of kinds) {
    for (const size of [0, 8]) {
      for (const prefix of [false, true]) {
        for (const method of ['write', 'end']) {
          const storage = new ArrayBuffer(32);
          const bytes = new Uint8Array(storage);
          bytes.fill(90);
          bytes.set([0x82, 0xac, 65, 0, 0xfb, 0xff, 66, 0], 8);
          const original = Array.from(bytes);
          const view = Kind === Buffer ? Buffer.from(storage, 8, size)
            : Kind === DataView ? new DataView(storage, 8, size)
              : new Kind(storage, 8, size / Kind.BYTES_PER_ELEMENT);
          const decoder = new StringDecoder(encoding);
          const head = prefix ? decoder.write(Buffer.from([0xe2])) : '';
          assert.equal(decoder.write(new DataView(storage, 8, 0)), '');
          const value = head + (method === 'write'
            ? decoder.write(view) + decoder.end() : decoder.end(view));
          const label = [encoding, Kind.name, size, prefix, method].join('/');
          assert.equal(value, expected[(size ? 2 : 0) + Number(prefix)], label);
          assert.equal(decoder.end(), '', label + '/repeated-end');
          assert.equal(decoder.end(new DataView(storage, 8, 0)), '', label + '/empty-end');
          assert.equal(decoder.end(view), expected[size ? 2 : 0], label + '/reuse');
          assert.deepEqual(Array.from(bytes), original, label + '/unchanged');
          count++;
        }
      }
    }
  }
}
console.log(count + ' cases passed');
