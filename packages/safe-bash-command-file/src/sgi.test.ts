import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Exact 16 x 12 SGI image; file 5.45 has no MIME annotation for its magic.
const bytes = readFileSync(new URL("./fixtures/sample.sgi", import.meta.url));

test("file identifies an extensionless SGI fixture by description and MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  for (const [args, expected] of [
    [[], "SGI image data"],
    [["--mime-type"], "application/octet-stream"],
    [["-i"], "application/octet-stream; charset=binary"],
  ] as const) {
    const result = await run(["-b", ...args, "/sample"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file closes split SGI input at the conclusive prefix or sniff cap", async () => {
  for (const maximum of [2, 33, 4096]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive header or sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "SGI image data\n");
    assert.equal(closed, true);
  }
});

test("file never raises the caller's SGI sniff cap", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [1, 2]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum === 2 ? "SGI image data\n" : "very short file (no magic)\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not infer SGI from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.sgi", Buffer.from("ordinary text\n"));
  for (const [args, expected] of [[[], "ASCII text"], [["--mime-type"], "text/plain"]] as const) {
    const result = await run(["-b", ...args, "/sample.sgi"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});
