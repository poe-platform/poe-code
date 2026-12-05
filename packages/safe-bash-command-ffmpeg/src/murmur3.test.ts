import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { murmur3 } from "./murmur3.js";
import { RustHash } from "safe-bash-checksum-engine";

// FFmpeg 7.0.2: -f u8 -ar 8000 -ac 1 -i pipe:0 -c:a copy -f streamhash -hash murmur3 -
const vectors = readFileSync(new URL("../../safe-bash-checksum-engine/tests/fixtures/murmur3.txt", import.meta.url), "utf8")
  .trim().split("\n").filter(line => !line.startsWith("#")).map(line => {
    const [length, expected] = line.split(" ");
    return {length: Number(length), expected: expected!};
  });

it("matches native Murmur3 for empty input, every tail length, and packet boundaries", () => {
  for (const {length, expected} of vectors) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) % 256);
    for (const size of [1, 7, 16, 17, 1024, Math.max(1, length)]) {
      const chunks: Uint8Array[] = [new Uint8Array()];
      for (let i = 0; i < length; i += size) chunks.push(bytes.subarray(i, i + size));
      chunks.push(new Uint8Array());
      assert.equal(bytesToHex(murmur3(chunks, new MediaBudgetTracker())), expected,
        `length ${length}, chunk size ${size}`);
    }
  }
});

it("checks the CPU budget and releases Rust state while hashing a large packet", t => {
  const destroyed: RustHash[] = [], destroy = RustHash.prototype.destroy;
  t.mock.method(RustHash.prototype, "destroy", function(this: RustHash) {
    destroy.call(this);
    destroyed.push(this);
  });
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 3) throw new Error("CPU budget exceeded");
  };
  assert.throws(() => murmur3([new Uint8Array(65536)], budget), /CPU budget exceeded/);
  assert.equal(checks, 3);
  assert.equal(destroyed.length, 1);
  assert.throws(() => destroyed[0]!.update(new Uint8Array()), /finalized or destroyed/);
});
