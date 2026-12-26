import assert from "node:assert/strict";
import test from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, helloMember, run } from "./test-helpers.js";

// RFC 1952 FHCRC covers the fixed header, XLEN/extra, and terminated name/comment.
const valid = Buffer.from("1f8b081e000000000003020041426e616d6500636f6d6d656e7400e6b6cb48cdc9c9e7020020303a3606000000", "hex");
const corrupt = Buffer.from(valid);
corrupt[25]! ^= 1;
const row = "                 45                   6 -33.3% stdout\n";

for (const fragmented of [false, true]) for (const flags of ["-ql", "-qlN"]) {
  const source = (bytes: Uint8Array) => chunks(...(fragmented ? Array.from(bytes, byte => Uint8Array.of(byte)) : [bytes]));
  test(`gzip ${flags} validates optional header CRC (${fragmented ? "byte fragments" : "whole member"})`, async () => {
    const good = await run("gzip", [flags], source(valid));
    assert.equal(good.exitCode, 0, good.stderr);
    assert.equal(good.stderr, "");
    assert.equal(good.stdout.toString(), flags === "-qlN" ? row.replace("stdout", "name") : row);
    const bad = await run("gzip", [flags], source(corrupt));
    assert.equal(bad.exitCode, 1);
    assert.equal(bad.stderr, "gzip: stdin: header crc mismatch\n");
    assert.equal(bad.stdout.length, 0);
  });

  test(`gzip ${flags} rejects truncated header CRC (${fragmented ? "byte fragments" : "whole member"})`, async () => {
    for (const end of [25, 26]) {
      const result = await run("gzip", [flags], source(valid.subarray(0, end)));
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "gzip: stdin: unexpected end of file\n");
      assert.equal(result.stdout.length, 0);
    }
  });
}

test("gzip list continues after a named operand with a bad header CRC", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bad.gz", corrupt);
  await writeFuseFile(fs, "/good.gz", valid);
  const result = await run("gzip", ["-ql", "bad.gz", "good.gz"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "gzip: /bad.gz: header crc mismatch\n");
  assert.equal(result.stdout.toString(), row.replace("stdout", "good"));
});

test("gzip list yields during checksummed optional headers and closes its source once", async () => {
  const controller = new AbortController();
  const reason = new Error("stop checksummed listing");
  const fixed = Buffer.from(helloMember.subarray(0, 10));
  fixed[3] = 18;
  const header = Buffer.concat([fixed, Buffer.alloc(8192, 65), Buffer.from([0])]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc32(header) & 0xffff);
  const member = Buffer.concat([header, checksum, helloMember.subarray(10)]);
  let closed = 0;
  const source = (async function* () {
    try { yield member; } finally { closed++; }
  })();
  const pending = run("gzip", ["-l"], source, { signal: controller.signal });
  const rejected = assert.rejects(pending, error => error === reason);
  const task = setImmediate(() => controller.abort(reason));
  try { await rejected; } finally { clearImmediate(task); }
  assert.equal(closed, 1);
});
