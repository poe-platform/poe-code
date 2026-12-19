import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

for (const maxDurationSeconds of [0.01, 0.1]) {
  test(`bundled ffmpeg enforces PCM WAV duration ${maxDurationSeconds}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { maxDurationSeconds } }));
    try {
      await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
        channels: [new Float64Array(800).fill(1000 / 32768)] }));
      await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
      const result = await shell.exec("ffmpeg -y -i /in.wav -af volume=0.5 -f s16le /out.raw");
      const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
      if (maxDurationSeconds < 0.1) {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.match(result.stderr, /maxDurationSeconds/);
        assert.equal(output.toString(), "KEEP");
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(output, Buffer.alloc(1600, Buffer.from([244, 1])));
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
