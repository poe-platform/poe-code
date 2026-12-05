import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {digest, evalSyncChecksum} from "./index.js";
import {RustHash} from "./hash.js";

const cases = readFileSync(new URL("../tests/fixtures/numeric.txt", import.meta.url), "utf8")
  .trim().split("\n").filter(line => !line.startsWith("#"))
  .map(line => line.split(" ").map(Number));
const algorithms = ["crc", "crc32b", "bsd", "sysv"] as const;

test("SysV retains coreutils accumulator overflow behavior through WASM", () => {
  const hash = new RustHash("sysv");
  try {
    const block = new Uint8Array(65536).fill(255);
    for (let i = 0; i < 258; i++) hash.update(block);
    assert.equal(new DataView(hash.digest().buffer).getUint32(0), 254);
  } finally { hash.destroy(); }
});

test("numeric Rust/WASM checksums match coreutils and zlib", () => {
  for (const [length, ...expected] of cases) {
    const input = Uint8Array.from({length: length!}, (_, i) => (i * 197 + 11) & 255);
    for (const [index, algorithm] of algorithms.entries()) {
      for (const size of [63, 64, 65, 65536, 200003]) {
        const hash = new RustHash(algorithm);
        try {
          for (let i = 0; i < input.length; i += size) {
            hash.update(input.subarray(i, i + size));
            hash.update(new Uint8Array());
          }
          assert.equal(new DataView(hash.digest().buffer).getUint32(0), expected[index], `${algorithm}/${length}/${size}`);
        } finally { hash.destroy(); }
      }
    }
  }
});

test("numeric streaming and synchronous commands preserve decimal formatting and byte counts", async () => {
  for (const [length, ...expected] of cases) {
    const input = Uint8Array.from({length: length!}, (_, i) => (i * 197 + 11) & 255);
    for (const [index, algorithm] of algorithms.entries()) {
      const value = String(expected[index]).padStart(algorithm === "bsd" ? 5 : 0, "0");
      const source = (async function* () {
        for (let i = 0; i < input.length; i += 997) yield input.subarray(i, i + 997);
      })();
      assert.deepEqual(await digest(source, algorithm, new AbortController().signal), {hex: value, length: BigInt(input.length)});
      const count = algorithm === "bsd" ? String(Math.ceil(input.length / 1024)).padStart(5, " ")
        : algorithm === "sysv" ? String(Math.ceil(input.length / 512)) : String(input.length);
      assert.equal(evalSyncChecksum("cksum", input, ["-a", algorithm]), input.length > 16384 ? undefined : `${value} ${count}\n`);
    }
  }
});
