import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const header = Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=False\ncolumns=1 rows=1 depth=8\n\f\n:\x1a\0\0\0");

test("file identifies extensionless MIFF content and rejects unrelated text", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [bytes, description, mime] of [
      [header, "MIFF image data", "image/x-miff"],
      [Buffer.from("id=ImageMagickX\n"), "ASCII text", "text/plain"],
    ] as const) {
      await writeFuseFile(fs, "/sample", bytes);
      for (const [args, expected] of [[[], description], [["--mime-type"], mime]] as const) {
        const result = await run(["-b", ...args, "/sample"], {}, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected + "\n");
      }
    }
  } finally { await fs.destroy(); }
});

test("file closes split MIFF stdin at its conclusive prefix", async () => {
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const byte of header.subarray(0, 33)) yield Uint8Array.of(byte);
      assert.fail("read beyond the conclusive prefix");
    } finally { closed = true; }
  })();
  const result = await run(["-bi", "-"], {}, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "image/x-miff; charset=binary\n");
  assert.equal(closed, true);
});

test("file preserves the caller's MIFF sniff budget", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/sample", header);
    for (const [maximum, expected] of [[14, "text/plain"], [15, "image/x-miff"]] as const) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const bytes = await memory.read(...args);
        readBytes += bytes.length;
        return bytes;
      } });
      const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
        { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
      assert.equal(readBytes, maximum);
    }
  } finally { await memory.destroy(); }
});
