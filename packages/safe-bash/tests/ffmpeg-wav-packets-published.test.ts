import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const packets of [1, 2]) {
  test(`bundled ffmpeg selects PCM WAV packet count ${packets}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
        channels: [new Float64Array(800).fill(1000 / 32768)] }));
      await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
      const result = await shell.exec(`ffmpeg -y -v error -i /in.wav -af volume=0.5,asetnsamples=n=80:p=0 -frames:a ${packets} -f s16le /out.raw`);
      const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(output, Buffer.alloc(160 * packets, Buffer.from([244, 1])));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
