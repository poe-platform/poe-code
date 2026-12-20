import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg downmixes named 5.0(side) double audio to stereo", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  // One isolated frame per speaker: FL, FR, FC, SL, SR.
  const input = Buffer.alloc(5 * 5 * 8);
  for (let speaker = 0; speaker < 5; speaker++) input.writeDoubleLE(0.125, (speaker * 5 + speaker) * 8);
  const q = Math.fround(Math.SQRT1_2) * 0.125;
  const expected = [0.125, 0, 0, 0.125, q, q, q, 0, 0, q];
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -y -f f64le -ar 8000 -ac 5 -channel_layout '5.0(side)' -i /in -af aformat=sample_fmts=dblp:channel_layouts=stereo -f f64le /out");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expected.length * 8);
    assert.deepEqual(expected.map((_, index) => output.readDoubleLE(index * 8)), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
