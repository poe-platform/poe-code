import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync, gzipSync } from "node:zlib";
import { RustInflater } from "safe-bash-byte-codec-engine";
import { evalSyncCompression } from "./sync.js";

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

test("synchronous gzip stops Rust decoding as soon as the output cap is exceeded", t => {
  const input = gzipSync(Buffer.alloc(1024 * 1024, 97));
  const push = RustInflater.prototype.push;
  let decoded = 0;
  t.mock.method(RustInflater.prototype, "push", function(this: RustInflater, ...args: Parameters<RustInflater["push"]>) {
    const result = push.apply(this, args);
    decoded += result.written;
    return result;
  });
  assert.equal(evalSyncCompression("gzip", input, ["-dc"]), undefined);
  assert.ok(decoded <= 131073, `decoded ${decoded} bytes before refusing the fast path`);
});

// Memory-limited XZ must use the asynchronous codec, which admits dictionaries
// before output and reports adjustment diagnostics.
test("synchronous XZ defers hard memory limits instead of bypassing them", () => {
  const plain = Buffer.from("threadless xz\n");
  const encoded = evalSyncCompression("xz", plain, ["-0c"]);
  assert.ok(encoded);
  for (const args of [["-M1"], ["--memlimit=1"], ["--memlimit-compress=1"], ["--memlimit-decompress=1"]]) {
    assert.equal(evalSyncCompression("xz", plain, ["-c", ...args]), undefined);
    assert.equal(evalSyncCompression("xz", encoded, ["-dc", ...args]), undefined);
  }
});

test("synchronous compression defers benchmarks to the asynchronous command", () => {
  assert.equal(evalSyncCompression("zstd", new Uint8Array([97]), ["-b3i0", "-c", "-"]), undefined);
});
