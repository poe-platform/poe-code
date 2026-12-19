import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const header = Buffer.from("00000200000000000000000010000c001800", "hex");
const pixels = Buffer.alloc(16 * 12 * 3, 127);

test("file identifies extensionless Targa images with and without the optional footer", async () => {
  for (const footer of [Buffer.alloc(0), Buffer.concat([Buffer.alloc(8), Buffer.from("TRUEVISION-XFILE.\0")])]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sample", Buffer.concat([header, pixels, footer]));
    for (const [args, expected] of [[[], "Targa image data"], [["--mime-type"], "image/x-tga"]] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
  }
});

test("file closes split Targa input at the existing conclusive prefix", async () => {
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const byte of Buffer.concat([header, pixels]).subarray(0, 33)) yield Uint8Array.of(byte);
      assert.fail("read beyond the conclusive header");
    } finally { closed = true; }
  })();
  const result = await run(["-b", "-"], {}, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Targa image data\n");
  assert.equal(closed, true);
});

test("file respects Targa sniff caps and never guesses from the filename", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", Buffer.concat([header, pixels]));
  for (const maximum of [17, 18]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum === 18 ? "Targa image data\n" : "data\n");
    assert.equal(readBytes, maximum);
  }
  await writeFuseFile(memory, "/sample.tga", Buffer.from("ordinary text\n"));
  const result = await run(["-b", "--mime-type", "/sample.tga"], {}, { fs: memory });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain\n");
});
