import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./helpers.js";

const bytes = Buffer.from("474946383761010001008000004c6971ff00002c00000000010001000002024c01003b", "hex");

test("file describes an extensionless GIF87a and retains MIME output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input", bytes);
    for (const [args, expected] of [
      [[], "GIF image data, version 87a, 1 x 1"],
      [["--mime-type"], "image/gif"], [["-i"], "image/gif; charset=binary"],
    ] as const) {
      const result = await run(["-b", ...args, "/input"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n");
    }
  } finally { await fs.destroy(); }
});

test("file describes GIF89a and closes split stdin at the existing 33-byte prefix", async () => {
  const header = Buffer.from(bytes);
  header.write("89a", 3, "ascii");
  header.writeUInt16LE(256, 6);
  header.writeUInt16LE(3, 8);
  for (const chunkSize of [1, 7, 33]) {
    for (const [args, expected] of [
      [[], "GIF image data, version 89a, 256 x 3"], [["-i"], "image/gif; charset=binary"],
    ] as const) {
      let closed = false;
      const stdin = (async function* () {
        try {
          for (let offset = 0; offset < 33; offset += chunkSize) {
            yield header.subarray(offset, Math.min(offset + chunkSize, 33));
          }
          assert.fail("read beyond the conclusive GIF prefix");
        } finally { closed = true; }
      })();
      const result = await run(["-b", ...args, "-"], {}, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n");
      assert.equal(closed, true);
    }
  }
});
