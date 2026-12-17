import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCompression } from "./sync.js";
import { boundedCodec } from "./bounded-codec.js";
import { CodecReader } from "./codec.js";
import { createOptionsParser, formats, parseOptions } from "./options.js";

for (const option of ["--no-check", "--stream-size=1", "--content-size", "--no-content-size", "--size-hint=100", "--long=11", "--memory=1", "--zstd=wlog=11", "--compress-literals", "--row-match-finder"]) {
  test(`synchronous Zstandard defers ${option} before reading operands`, () => {
    const plain = Buffer.alloc(100, 97);
    const encoded = evalSyncCompression("zstd", plain, ["-c"]);
    assert.ok(encoded);
    assert.deepEqual(evalSyncCompression("zstd", encoded, ["-dc"]), new Uint8Array(plain));
    assert.equal(evalSyncCompression("zstd", plain, ["-c", option]), undefined);
    assert.equal(evalSyncCompression("zstd", encoded, ["-dc", option]), undefined);
    let reads = 0;
    assert.equal(evalSyncCompression("zstd", undefined, ["-c", option, "input"], () => {
      reads++;
      return plain;
    }), undefined);
    assert.equal(reads, 0);
  });
}

test("deferred codec options preserve checksum and memory policies", async () => {
  const plain = Buffer.alloc(100, 97);
  const parseXz = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz"] }]);
  async function transform(command: string, args: string[], input = plain) {
    assert.equal(evalSyncCompression(command, input, args), undefined);
    const options = command === "xz" ? parseXz(command, args) : parseOptions(command, args);
    assert.ok(options.format !== "gzip");
    const signal = new AbortController().signal;
    const reader = new CodecReader((async function* () { yield input; })(), signal);
    const chunks: Uint8Array[] = [];
    try {
      for await (const chunk of boundedCodec(reader, { ...options, format: options.format }, signal)) chunks.push(chunk);
      return Buffer.concat(chunks);
    } finally { await reader.close(); }
  }
  const unchecked = await transform("zstd", ["-c", "--no-check"]);
  assert.equal(unchecked[4]! & 4, 0);
  assert.deepEqual(evalSyncCompression("zstd", unchecked, ["-dc"]), new Uint8Array(plain));
  await assert.rejects(transform("zstd", ["-c", "--stream-size=1"]), /codec|size|corrupt/i);
  await assert.rejects(transform("xz", ["-c", "--memlimit-compress=1"]), /memory limit/);
  const xz = Buffer.from(evalSyncCompression("xz", plain, ["-0c"])!);
  // The CRC64 precedes the index and stream footer in this single-block frame.
  xz[xz.length - 24]! ^= 1;
  assert.equal(evalSyncCompression("xz", xz, ["-dc"]), undefined);
  assert.deepEqual(await transform("xz", ["-dc", "--ignore-check"], xz), plain);
});

for (const option of ["--no-adjust", "--ignore-check"]) {
  test(`synchronous XZ defers ${option}`, () => {
    const plain = Buffer.from("xz checksum policy\n");
    const encoded = evalSyncCompression("xz", plain, ["-0c"]);
    assert.ok(encoded);
    assert.deepEqual(evalSyncCompression("xz", encoded, ["-dc"]), new Uint8Array(plain));
    assert.equal(evalSyncCompression("xz", plain, ["-c", option]), undefined);
    assert.equal(evalSyncCompression("xz", encoded, ["-dc", option]), undefined);
  });
}
