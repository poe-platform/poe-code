import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const header = Buffer.from("8a4d4e470d0a1a0a0000001c4d484452000000100000000c000003e8000000010000000100000001000000018251303d", "hex");

test("file identifies extensionless MNG content through the public command", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", header);
    for (const [args, expected] of [
      [[], "MNG video data, 16 x 12"], [["--mime-type"], "video/x-mng"],
      [["-i"], "video/x-mng; charset=binary"],
    ] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
    await writeFuseFile(fs, "/sample.mng", Buffer.from("ordinary text\n"));
    assert.equal((await run(["-b", "--mime-type", "/sample.mng"], {}, { fs })).stdout, "text/plain\n");
  } finally { await fs.destroy(); }
});

test("file closes split MNG input at its conclusive prefix or sniff cap", async () => {
  for (const maximum of [24, 33, 4096]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of header.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive prefix or sniff cap");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "MNG video data, 16 x 12\n");
    assert.equal(closed, true);
  }
});

test("file retains caller MNG read budgets and partial-header descriptions", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/sample", header);
    for (const [maximum, expected] of [
      [3, "data"], [4, "MNG video data,"], [19, "MNG video data,"],
      [20, "MNG video data, 16 x"], [24, "MNG video data, 16 x 12"],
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
