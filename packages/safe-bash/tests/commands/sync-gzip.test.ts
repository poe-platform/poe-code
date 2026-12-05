import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync, gzipSync } from "node:zlib";
import { evalSyncCompression } from "../../src/commands/bytes/compression/index.js";

test("synchronous gzip encoding preserves zlib bytes and the portable OS header", () => {
  for (const level of [1, 6, 9]) for (const body of [Buffer.alloc(0), Buffer.from("archive member\n".repeat(2000))]) {
    const expected = gzipSync(body, {level});
    expected[9] = 255;
    assert.deepEqual(evalSyncCompression("gzip", body, ["-c", `-${level}`]), new Uint8Array(expected));
  }
});

test("synchronous gzip decodes empty and bounded output across codec buffers", () => {
  for (const size of [0, 65536, 131072]) {
    const body = Buffer.alloc(size, 97);
    assert.deepEqual(evalSyncCompression("gzip", gzipSync(body), ["-dc"]), new Uint8Array(body));
  }
  assert.equal(evalSyncCompression("gzip", gzipSync(Buffer.alloc(131073, 97)), ["-dc"]), undefined);
});

test("synchronous gzip defers corrupt, concatenated, padded, and non-gzip input", () => {
  const compressed = gzipSync("archive member\n");
  const badCrc = Buffer.from(compressed);
  badCrc[badCrc.length - 8]! ^= 1;
  const badSize = Buffer.from(compressed);
  badSize[badSize.length - 4]! ^= 1;
  for (const input of [badCrc, badSize, compressed.subarray(0, -1), Buffer.concat([compressed, compressed]), Buffer.concat([compressed, Buffer.alloc(4)]), deflateSync("archive member\n")]) {
    assert.equal(evalSyncCompression("gzip", input, ["-dc"]), undefined);
  }
});

test("synchronous gzip preserves ordered operands and repeated stdin refusal", () => {
  const first = gzipSync("first\n");
  const second = gzipSync("second\n");
  assert.deepEqual(evalSyncCompression("gzip", first, ["-dc", "-", "next.gz"], name => name === "next.gz" ? second : undefined), new TextEncoder().encode("first\nsecond\n"));
  assert.equal(evalSyncCompression("gzip", first, ["-dc", "-", "-"]), undefined);
});
