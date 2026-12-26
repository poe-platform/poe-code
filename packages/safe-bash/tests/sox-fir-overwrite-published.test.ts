import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/index.js";
import { soxCommands } from "../src/commands/sox/index.js";

for (const frames of [8000, 40000]) {
  test(`Shell FIR replaces large destinations with ${frames} frames`, async () => {
    // Recorded SoX 14.4.2 impulse response: [.25,.5,.25] produces
    // [0,2000,4000,2000,0,...] from PCM16 [0,0,8000,0,...].
    const input = Buffer.alloc(44 + frames * 2);
    Buffer.from("524946463400000057415645666d74201000000001000100401f0000803e0000020010006461746110000000", "hex").copy(input);
    input.writeUInt32LE(input.length - 8, 4);
    input.writeUInt32LE(frames * 2, 40);
    input.writeInt16LE(8000, 48);
    const expected = Buffer.alloc(frames * 4);
    expected.writeInt32LE(2000 * 65536, 4);
    expected.writeInt32LE(4000 * 65536, 8);
    expected.writeInt32LE(2000 * 65536, 12);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
      await writeFuseFile(fs, "/in.wav", input);
      for (const previousBytes of [65536, 65537]) {
        await writeFuseFile(fs, "/out.wav", Buffer.alloc(previousBytes, 0x5a));
        for (let run = 0; run < 2; run++) {
          const result = await shell.exec("sox -R -D in.wav -b 32 out.wav fir .25 .5 .25");
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "");
          const output = Buffer.from(await readFuseFile(fs, "/out.wav"));
          assert.equal(output.length, 80 + expected.length);
          assert.equal(output.toString("ascii", 72, 76), "data");
          assert.equal(output.readUInt32LE(76), expected.length);
          assert.deepEqual(output.subarray(80), expected);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
        }
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
