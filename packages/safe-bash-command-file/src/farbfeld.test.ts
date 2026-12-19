import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const bytes = readFileSync(new URL("./fixtures/sample.farbfeld", import.meta.url));

test("file reports the reference farbfeld description without a suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", bytes);
    for (const [args, expected] of [
      [[], "farbfeld image data, 16x12"], [["--mime-type"], "application/octet-stream"],
      [["-i"], "application/octet-stream; charset=binary"],
    ] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
  } finally { await fs.destroy(); }
});

test("file closes split farbfeld input at its conclusive prefix or sniff cap", async () => {
  for (const maximum of [16, 33, 4096]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive prefix or sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "farbfeld image data, 16x12\n");
    assert.equal(closed, true);
  }
});

test("file never raises the caller's farbfeld sniff cap", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/sample", bytes);
    for (const [maximum, expected] of [
      [7, "ASCII text, with no line terminators"], [8, "farbfeld image data,"],
      [12, "farbfeld image data, 16x"], [15, "farbfeld image data, 16x"], [16, "farbfeld image data, 16x12"],
    ] as const) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const chunk = await memory.read(...args);
        readBytes += chunk.length;
        return chunk;
      } });
      const result = await run(["-b", "-P", "bytes=1000", "/sample"],
        { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
      assert.equal(readBytes, maximum);
    }
  } finally { await memory.destroy(); }
});

test("file does not infer farbfeld from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample.farbfeld", Buffer.from("ordinary text\n"));
    for (const [args, expected] of [[[], "ASCII text"], [["--mime-type"], "text/plain"]] as const) {
      const result = await run(["-b", ...args, "/sample.farbfeld"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
  } finally { await fs.destroy(); }
});
