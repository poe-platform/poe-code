import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

for (const maxSamplesPerTrack of [0, 2]) {
  test(`bundled ffmpeg enforces PCM WAV packet limit ${maxSamplesPerTrack}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { maxSamplesPerTrack } }));
    try {
      await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
        channels: [new Float64Array(800).fill(1000 / 32768)] }));
      await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
      const result = await shell.exec("ffmpeg -y -i /in.wav -af volume=0.5 -f s16le /out.raw");
      const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
      if (maxSamplesPerTrack === 0) {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.match(result.stderr, /maxSamplesPerTrack/);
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
