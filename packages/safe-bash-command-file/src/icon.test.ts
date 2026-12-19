import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const icon = Buffer.from(
  "00000100010001010000010018003000000016000000280000000100000002000000"
  + "0100180000000000000000000000000000000000000000000000000000000000ff0000000000", "hex");
const directory = Buffer.from(
  "00000100030010100000010018003000000036000000"
  + "20200000010020003000000066000000"
  + "30300000010008003000000096000000", "hex");

test("file describes ICO virtual paths and split stdin with unchanged MIME output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [bytes, description] of [
      [icon, "MS Windows icon resource - 1 icon, 1x1, 24 bits/pixel"],
      [directory, "MS Windows icon resource - 3 icons, 16x16, 24 bits/pixel, 32x32, 32 bits/pixel"],
    ] as const) {
      await writeFuseFile(fs, "/input", bytes);
      for (const [args, expected] of [[[], description], [["--mime-type"], "image/vnd.microsoft.icon"],
        [["--mime"], "image/vnd.microsoft.icon; charset=binary"]] as const) {
        const named = await run(["-b", ...args, "/input"], {}, { fs });
        assert.equal(named.exitCode, 0);
        assert.equal(named.stderr, "");
        assert.equal(named.stdout, expected + "\n");
        for (const size of [1, 17, 64]) {
          const stdin = (async function* () {
            for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
          })();
          const streamed = await run(["-b", ...args, "-"], {}, { stdin });
          assert.equal(streamed.exitCode, 0);
          assert.equal(streamed.stderr, "");
          assert.equal(streamed.stdout, expected + "\n");
        }
      }
    }
  } finally { await fs.destroy(); }
});

test("file keeps ICO short-prefix fallback, read caps and stream cleanup", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/input", directory);
    for (const [maximum, expected] of [[21, "data"], [22, "MS Windows icon resource - 3 icons, 16x16, 24 bits/pixel"],
      [30, "MS Windows icon resource - 3 icons, 16x16, 24 bits/pixel, 32x32, 32 bits/pixel"]] as const) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const chunk = await memory.read(...args);
        readBytes += chunk.length;
        return chunk;
      } });
      const named = await run(["-b", "/input"], { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(named.exitCode, 0, named.stderr);
      assert.equal(named.stdout, expected + "\n");
      assert.equal(readBytes, maximum);
      let closed = false;
      const stdin = (async function* () {
        try {
          for (const byte of directory.subarray(0, maximum)) yield Uint8Array.of(byte);
          assert.fail("read beyond the ICO sniff cap");
        } finally { closed = true; }
      })();
      const streamed = await run(["-b", "-P", `bytes=${maximum}`, "-"], {}, { stdin });
      assert.equal(streamed.exitCode, 0, streamed.stderr);
      assert.equal(streamed.stdout, expected + "\n");
      assert.equal(closed, true);
    }
  } finally { await memory.destroy(); }
});

test("file preserves external cancellation during ICO stream cleanup", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel ICO inspection");
  const stdin = (async function* () {
    try { yield directory; }
    finally { controller.abort(reason); }
  })();
  await assert.rejects(run(["-b", "-"], { limits: { maxSniffBytes: 30 } }, {
    stdin, signal: controller.signal,
  }), error => error === reason);
});
