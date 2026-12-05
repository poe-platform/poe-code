import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {adler32} from "./adler32.js";

test("Rust Adler-32 preserves zlib seeds, split inputs and offset views", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/adler32.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [length, seed, expected] = line.split(" ").map(Number) as [number, number, number];
    const buffer = new Uint8Array(length + 19);
    const input = buffer.subarray(7, 7 + length);
    for (let i = 0; i < length; i++) input[i] = i * 197 + 11;
    const copy = buffer.slice();
    assert.equal(adler32(input, seed), expected);
    let value = adler32(new Uint8Array(), seed);
    for (let offset = 0; offset < input.length; offset += 997) {
      value = adler32(input.subarray(offset, offset + 997), value);
    }
    assert.equal(value, expected);
    if (seed === 1) assert.equal(adler32(input), expected);
    assert.deepEqual(buffer, copy);
  }
});
