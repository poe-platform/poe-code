import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 7.0.2 and FFmpeg 5.1.4 WASM agree on this matrix.
// The default center mix level is a float option, including for double output.
const centerGain = Math.fround(Math.SQRT1_2);

for (const frames of [65, 257, 1025]) {
  test(`bundled ffmpeg downmixes ${frames} isolated-speaker 3.1 frames to double stereo`, async () => {
    const input = Buffer.alloc(frames * 4 * 8);
    const expected = Buffer.alloc(frames * 2 * 8);
    for (let frame = 0; frame < frames; frame++) {
      const channel = frame % 4;
      const sample = (frame % 2 === 0 ? -1 : 1) / 8;
      input.writeDoubleLE(sample, (frame * 4 + channel) * 8);
      expected.writeDoubleLE(channel === 0 ? sample : channel === 2 ? sample * centerGain : 0, frame * 16);
      expected.writeDoubleLE(channel === 1 ? sample : channel === 2 ? sample * centerGain : 0, frame * 16 + 8);
    }
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec("ffmpeg -v error -y -f f64le -ar 8000 -ac 4 -channel_layout '3.1' -i /in " +
        "-af aformat=sample_fmts=dblp:channel_layouts=stereo -f f64le /out");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frames * 2 * 8);
      assert.deepEqual(output, expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
