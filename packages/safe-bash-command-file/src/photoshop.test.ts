import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

for (const extension of ["psd", "psb"]) {
  const bytes = readFileSync(new URL(`./fixtures/sample.${extension}`, import.meta.url));
  // Recorded file 5.45 output for these 16 x 12 RGB fixtures.
  const description = `Adobe Photoshop Image${extension === "psb" ? " (PSB)" : ""}, 16 x 12, RGB, 3x 8-bit channels`;

  test(`file identifies extensionless ${extension} bytes with the reference description and MIME`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sample", bytes);
    for (const [args, expected] of [
      [[], description],
      [["--mime-type"], "image/vnd.adobe.photoshop"],
      [["-i"], "image/vnd.adobe.photoshop; charset=binary"],
    ] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
  });

  test(`file stops after a split ${extension} signature without reading pixels`, async () => {
    for (const maximum of [26, 33, 4096]) {
      let closed = false;
      const stdin = (async function* () {
        try {
          for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
          assert.fail("read beyond the conclusive header or sniff cap");
        } finally { closed = true; }
      })();
      const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, description + "\n");
      assert.equal(closed, true);
    }
  });

  test(`file respects the caller's sniff cap for ${extension}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/sample", bytes);
    for (const maximum of [21, 22, 26]) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const chunk = await memory.read(...args);
        readBytes += chunk.length;
        return chunk;
      } });
      const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
        { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, maximum < 22 ? "application/octet-stream\n" : "image/vnd.adobe.photoshop\n");
      assert.equal(readBytes, maximum);
    }
  });
}

test("file does not infer Photoshop from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.psd", Buffer.from("ordinary text\n"));
  assert.equal((await run(["-b", "/sample.psd"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-b", "--mime-type", "/sample.psd"], {}, { fs })).stdout, "text/plain\n");
});
