import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ffprobe preserves raw precision only for wide integer AU audio", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    // Recorded native fields: signed PCM24/32 expose raw precision; PCM16 and floats omit it.
    for (const [encoding, bits, rawBits] of [
      [3, 16, undefined], [4, 24, "24"], [5, 32, "32"],
      [6, 32, undefined], [7, 64, undefined]
    ] as const) {
      const bytes = new Uint8Array(32 + 8 * bits / 8);
      const header = new DataView(bytes.buffer);
      [0x2e736e64, 32, bytes.length - 32, encoding, 8000, 1]
        .forEach((value, index) => header.setUint32(index * 4, value));
      await writeFuseFile(fs, "/input.au", bytes);
      for (const input of ["/input.au", "pipe:0"]) {
        const result = await shell.exec(`ffprobe -v error -show_streams -of json ${input}`, { stdin: bytes });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const stream = JSON.parse(result.stdout).streams[0];
        assert.equal(stream.bits_per_sample, bits);
        assert.equal(stream.bits_per_raw_sample, rawBits, `encoding ${encoding} via ${input}`);
        assert.equal(Object.hasOwn(stream, "bits_per_raw_sample"), rawBits !== undefined);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
