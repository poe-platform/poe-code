import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// A 1x1 DIB cursor with zero hotspots and its image at directory offset 22.
const cursor = Buffer.from(
  "00000200010001010000000000003000000016000000"
  + "28000000010000000200000001002000000000000800000000000000000000000000000000000000"
  + "000000ff00000000", "hex");

test("file distinguishes extensionless CUR and ICO through its public command", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [type, description, mime] of [
      [2, "MS Windows cursor resource", "image/x-win-bitmap"],
      [1, "MS Windows icon resource - 1 icon, 1x1, 32 bits/pixel", "image/vnd.microsoft.icon"],
    ] as const) {
      const bytes = Buffer.from(cursor);
      bytes[2] = type;
      if (type === 1) { bytes.writeUInt16LE(1, 10); bytes.writeUInt16LE(32, 12); }
      await writeFuseFile(fs, "/sample", bytes);
      for (const [args, expected] of [[[], description], [["--mime-type"], mime]] as const) {
        const result = await run(["-b", ...args, "/sample"], {}, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected + "\n");
      }
    }
    await writeFuseFile(fs, "/sample.cur", Buffer.from("ordinary text\n"));
    assert.equal((await run(["-b", "--mime-type", "/sample.cur"], {}, { fs })).stdout, "text/plain\n");
  } finally { await fs.destroy(); }
});

test("file honors CUR sniff budgets and closes capped streaming input", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/sample", cursor);
    for (const maximum of [25, 26, 33]) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const chunk = await memory.read(...args);
        readBytes += chunk.length;
        return chunk;
      } });
      const expected = maximum < 26 ? "data\n" : "MS Windows cursor resource\n";
      const result = await run(["-b", "/sample"], { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(readBytes, maximum);
      let closed = false;
      const stdin = (async function* () {
        try {
          for (const byte of cursor.subarray(0, maximum)) yield Uint8Array.of(byte);
          assert.fail("read beyond the sniff cap");
        } finally { closed = true; }
      })();
      const streamed = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
      assert.equal(streamed.exitCode, 0, streamed.stderr);
      assert.equal(streamed.stdout, expected);
      assert.equal(closed, true);
    }
  } finally { await memory.destroy(); }
});
