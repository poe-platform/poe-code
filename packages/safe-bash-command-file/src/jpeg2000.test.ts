import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// FILE5_45 magic/Magdir/jpeg: JP2 signature/major brand and raw SOC/SIZ markers.
for (const [hex, minimum, description, mime] of [
  ["0000000c6a5020200d0a870a00000014667479706a703220000000006a703220", 24, "JPEG 2000 Part 1 (JP2)", "image/jp2"],
  ["ff4fff510029000000000001000000010000000000000000000000010000000100000000000000000001070101", 4, "JPEG 2000 codestream", "image/x-jp2-codestream"],
] as const) {
  const bytes = Buffer.concat([Buffer.from(hex, "hex"), Buffer.alloc(64)]);

  test(`file identifies extensionless ${mime} with bounded reads`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/sample", bytes);
    for (const maximum of [minimum - 1, minimum, 4096]) {
      for (const [args, expected] of [[[], description], [["--mime-type"], mime]] as const) {
        let readBytes = 0;
        const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
          const chunk = await memory.read(...args);
          readBytes += chunk.length;
          return chunk;
        } });
        const result = await run(["-b", ...args, "-P", "bytes=10000", "/sample"],
          { limits: { maxSniffBytes: maximum } }, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        if (maximum >= minimum) assert.equal(result.stdout, expected + "\n");
        else assert.notEqual(result.stdout, expected + "\n");
        assert.ok(readBytes <= maximum);
      }
    }
  });

  test(`file closes split ${mime} stdin at the conclusive prefix or cap`, async () => {
    for (const maximum of [minimum, 33, 4096]) {
      let closed = false;
      const stdin = (async function* () {
        try {
          for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
          assert.fail("read beyond the conclusive prefix or sniff cap");
        } finally { closed = true; }
      })();
      const result = await run(["-b", "--mime-type", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, mime + "\n");
      assert.equal(closed, true);
    }
  });
}
