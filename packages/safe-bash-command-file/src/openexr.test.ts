import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const bytes = readFileSync(new URL("./fixtures/sample.exr", import.meta.url));

test("file identifies an extensionless OpenEXR fixture by description and MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  for (const [args, expected] of [
    [[], "OpenEXR image data"],
    [["--mime-type"], "image/x-exr"],
    [["-i"], "image/x-exr; charset=binary"],
  ] as const) {
    const result = await run(["-b", ...args, "/sample"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file closes split OpenEXR input at the conclusive prefix or sniff cap", async () => {
  for (const maximum of [4, 33, 4096]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive header or sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "OpenEXR image data\n");
    assert.equal(closed, true);
  }
});

test("file never raises the caller's OpenEXR sniff cap", async () => {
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
    assert.equal(result.stdout, maximum === 4 ? "image/x-exr\n" : "text/plain\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not infer OpenEXR from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.exr", Buffer.from("ordinary text\n"));
  for (const [args, expected] of [[[], "ASCII text"], [["--mime-type"], "text/plain"]] as const) {
    const result = await run(["-b", ...args, "/sample.exr"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});
