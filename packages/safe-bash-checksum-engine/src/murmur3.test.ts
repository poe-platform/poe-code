import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createHasher} from "./hash.js";

test("Murmur3 clones preserve full blocks, partial tails and offset input views", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/murmur3.txt", import.meta.url), "utf8");
  const murmur3 = createHasher("murmur3");
  assert.equal(murmur3.outputLen, 16);
  assert.equal(murmur3.blockLen, 16);
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [size, expected] = line.split(" ");
    const buffer = new Uint8Array(Number(size) + 19), input = buffer.subarray(7, 7 + Number(size));
    for (let i = 0; i < input.length; i++) input[i] = i * 37 + 11;
    const before = buffer.slice();
    assert.equal(Buffer.from(murmur3(input)).toString("hex"), expected);
    for (const split of [0, Math.min(16, input.length), Math.max(0, input.length - 1)]) {
      const hash = murmur3.create().update(input.subarray(0, split)), copy = hash.clone();
      try {
        assert.equal(Buffer.from(hash.update(input.subarray(split)).digest()).toString("hex"), expected);
        const output = new Uint8Array(16);
        copy.update(input.subarray(split)).digestInto(output);
        assert.equal(Buffer.from(output).toString("hex"), expected);
      } finally { hash.destroy(); copy.destroy(); }
    }
    assert.deepEqual(buffer, before);
  }
});
