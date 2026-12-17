import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";
import { createCodec, trainZstdDictionary } from "./codec-loader.js";

const dictionary = new TextEncoder().encode("shared dictionary content with repeated structured fields and values ".repeat(100));

test("Zstandard dictionary, patch, and training options retain their arguments", () => {
  assert.equal(parseOptions("zstd", ["-Ddict", "-c"]).zstdDictionary, "dict");
  assert.equal(parseOptions("unzstd", ["-D", "dict", "-c"]).zstdDictionary, "dict");
  assert.equal(parseOptions("zstd", ["--patch-from=base", "-c"]).zstdPatchFrom, "base");
  const training = parseOptions("zstd", ["--train", "--maxdict=1024", "--dictID=42", "sample"]);
  assert.equal(training.zstdTrain, true);
  assert.equal(training.zstdDictSize, 1024);
  assert.equal(training.zstdDictID, 42);
});

test("Zstandard raw dictionaries are required to decode their compressed matches", async () => {
  async function transform(input: Uint8Array, decompress: boolean, dict?: Uint8Array) {
    const codec = await createCodec({ format: "zstd", decompress, level: 3,
      zstd: { check: true, literals: 0, row: 0, window: 0, sizeHint: 0, ...(dict ? { dictionary: dict } : {}) },
    }, new AbortController().signal);
    const output = new Uint8Array(65536);
    try {
      const result = codec.step(input, output, true);
      assert.equal(result.status, "end");
      return output.slice(0, result.produced);
    } finally { codec.close(); }
  }
  const input = dictionary.slice(100, 500);
  const encoded = await transform(input, false, dictionary);
  await assert.rejects(transform(encoded, true));
  assert.deepEqual(await transform(encoded, true, dictionary), input);
  assert.deepEqual(await transform(await transform(input, false), true), input);
});


test("Zstandard trains an identified dictionary and rejects insufficient samples", async () => {
  const samples = Array.from({ length: 64 }, (_, index) => new TextEncoder().encode(JSON.stringify({
    name: `sample ${index}`, category: index % 4, message: "shared structured event payload with some different values", values: [index, index * 3, index + 7],
  })));
  const signal = new AbortController().signal;
  const dictionary = await trainZstdDictionary(samples, 1024, 42, signal);
  assert.deepEqual([...dictionary.subarray(0, 8)], [0x37, 0xa4, 0x30, 0xec, 42, 0, 0, 0]);
  assert.ok(dictionary.length <= 1024);
  await assert.rejects(trainZstdDictionary([new Uint8Array(1)], 1024, 0, signal), /representative samples/);
  await assert.rejects(trainZstdDictionary(samples, 33 * 1024 * 1024, 0, signal), /limit/);
  await assert.rejects(trainZstdDictionary(samples, 1024, 0, AbortSignal.abort()), { name: "AbortError" });
});

test("dictionary options reject missing, conflicting, and malformed arguments", () => {
  for (const args of [["-D"], ["--patch-from"], ["-Ddict", "--patch-from=base"], ["--train", "-d"], ["--maxdict=0"], ["--dictID=4294967296"]]) {
    assert.throws(() => parseOptions("zstd", args));
  }
});
