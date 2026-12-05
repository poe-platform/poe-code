import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {crc32Be} from "./crc32-be.js";

test("Rust non-reflected CRC32 matches MPEG-2 and seeded zlib vectors across transfer boundaries", () => {
  assert.equal(crc32Be(new TextEncoder().encode("123456789"), 0xffffffff), 0x0376e6e7);
  assert.equal(crc32Be(new TextEncoder().encode("123456789")), 0x89a1897f);
  const vectors = readFileSync(new URL("../tests/fixtures/crc32-be.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#"));
  for (const line of vectors) {
    const [length, seed, expected] = line.split(" ").map(Number) as [number, number, number];
    const backing = Uint8Array.from({length: length + 19}, (_, i) => (i - 7) * 197 + 11);
    const input = backing.subarray(7, 7 + length), copy = backing.slice();
    assert.equal(crc32Be(input, seed), expected);
    let value = seed;
    for (let offset = 0; offset < input.length; offset += 997) {
      value = crc32Be(input.subarray(offset, offset + 997), value);
      assert.equal(crc32Be(new Uint8Array(), value), value);
    }
    assert.equal(value, expected);
    assert.deepEqual(backing, copy);
  }
});
