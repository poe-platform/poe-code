import assert from "node:assert/strict";
import test from "node:test";
import {crc32 as zlibCrc32} from "node:zlib";
import {crc32} from "./crc32.js";

test("Rust CRC32 preserves seeded, chunked and offset-view zlib checksums", () => {
  for (const length of [0, 1, 63, 64, 65, 65535, 65536, 65537, 131073]) {
    const buffer = Uint8Array.from({length: length + 19}, (_, i) => i * 197 + 11);
    const input = buffer.subarray(7, 7 + length);
    const copy = buffer.slice();
    for (const seed of [0, 0x12345678, 0xffffffff]) {
      const expected = zlibCrc32(input, seed);
      assert.equal(crc32(input, seed), expected);
      let value = seed;
      for (let offset = 0; offset < input.length; offset += 997) {
        value = crc32(input.subarray(offset, offset + 997), value);
        assert.equal(crc32(new Uint8Array(), value), value);
      }
      assert.equal(value, expected);
    }
    assert.deepEqual(buffer, copy);
  }
});
