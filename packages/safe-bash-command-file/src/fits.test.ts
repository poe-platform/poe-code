import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Exact 16 x 12 FITS fixture; base signature description and MIME from file 5.45.
const bytes = readFileSync(new URL("./fixtures/sample.fits", import.meta.url));

test("file identifies extensionless FITS bytes with the reference description and MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  for (const [args, expected] of [
    [[], "FITS image data"],
    [["--mime-type"], "image/fits"],
    [["-i"], "image/fits; charset=binary"],
  ] as const) {
    const result = await run(["-b", ...args, "/sample"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file stops after a split FITS header or the sniff cap and closes stdin", async () => {
  for (const maximum of [9, 33, 4096]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive header or sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "FITS image data\n");
    assert.equal(closed, true);
  }
});

test("file respects the caller's sniff cap for FITS", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [8, 9]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum < 9 ? "text/plain\n" : "image/fits\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not infer FITS from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.fits", Buffer.from("ordinary text\n"));
  assert.equal((await run(["-b", "/sample.fits"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-b", "--mime-type", "/sample.fits"], {}, { fs })).stdout, "text/plain\n");
});
