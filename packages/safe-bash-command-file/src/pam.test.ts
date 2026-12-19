import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Exact 16 x 12 RGB fixture; expected output recorded with file 5.45.
const bytes = Buffer.concat([
  Buffer.from("P7\nWIDTH 16\nHEIGHT 12\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"),
  Buffer.from(("d71e19".repeat(8) + "06dc2d".repeat(8)).repeat(6)
    + ("1e32be".repeat(8) + "f7dc19".repeat(8)).repeat(6), "hex"),
]);

test("file identifies extensionless PAM bytes with the reference description and MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  for (const [args, expected] of [
    [[], "Netpbm PAM image file, size = 16 x 12"],
    [["--mime-type"], "image/x-portable-arbitrarymap"],
    [["-i"], "image/x-portable-arbitrarymap; charset=binary"],
  ] as const) {
    const result = await run(["-b", ...args, "/sample"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file recognizes a split PAM header and closes stdin at the sniff cap", async () => {
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const byte of bytes.subarray(0, 22)) yield Uint8Array.of(byte);
      assert.fail("read beyond the sniff cap");
    } finally { closed = true; }
  })();
  const result = await run(["-b", "-"], { limits: { maxSniffBytes: 22 } }, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Netpbm PAM image file, size = 16 x 12\n");
  assert.equal(closed, true);
});

test("file never reads PAM bytes past the caller's sniff cap", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [7, 8, 259]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum < 8 ? "text/plain\n" : "image/x-portable-arbitrarymap\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not infer PAM from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.pam", Buffer.from("ordinary text\n"));
  assert.equal((await run(["-b", "/sample.pam"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-b", "--mime-type", "/sample.pam"], {}, { fs })).stdout, "text/plain\n");
});
