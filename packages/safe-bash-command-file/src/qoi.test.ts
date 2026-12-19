import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Recorded file 5.45 output for this 16 x 12 RGB QOI image: qoif / image/x-qoi.
const bytes = Buffer.from("716f6966000000100000000c0300fed71e19c6fe06dc2dc63fc60ec63fc60ec63fc60ec63fc60ec63fc60ec6fe1e32bec6fef7dc19c63bc615c63bc615c63bc615c63bc615c63bc615c60000000000000001", "hex");

test("file identifies extensionless QOI bytes with the reference description and MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  for (const [args, expected] of [
    [[], "qoif"], [["--mime-type"], "image/x-qoi"], [["-i"], "image/x-qoi; charset=binary"],
  ] as const) {
    const result = await run(["-b", ...args, "/sample"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file recognizes split QOI magic and closes stdin at the sniff cap or conclusive prefix", async () => {
  for (const maximum of [4, 33, 4096]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive prefix or sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "--mime-type", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "image/x-qoi\n");
    assert.equal(closed, true);
  }
});

test("file respects the QOI sniff cap even when the bytes parameter is larger", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [3, 4]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum < 4 ? "text/plain\n" : "image/x-qoi\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not infer QOI from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.qoi", Buffer.from("ordinary text\n"));
  assert.equal((await run(["-b", "/sample.qoi"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-b", "--mime-type", "/sample.qoi"], {}, { fs })).stdout, "text/plain\n");
});
