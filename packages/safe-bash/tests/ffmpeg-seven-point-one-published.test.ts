import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const filter of ["aformat=sample_fmts=dblp:channel_layouts=5.1", "aresample=ochl=5.1:osf=dblp"]) {
  test(`bundled ffmpeg converts named 7.1 to 5.1 with ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    // One isolated frame per speaker: FL, FR, FC, LFE, BL, BR, SL, SR.
    const input = Buffer.alloc(8 * 8 * 8);
    const expected = Buffer.alloc(8 * 6 * 8);
    for (let speaker = 0; speaker < 8; speaker++) {
      input.writeDoubleLE(0.125, (speaker * 8 + speaker) * 8);
      expected.writeDoubleLE(speaker < 6 ? 0.125 : 0.125 * Math.SQRT1_2,
        (speaker * 6 + (speaker < 6 ? speaker : speaker - 2)) * 8);
    }
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -y -f f64le -ar 8000 -ac 8 -channel_layout 7.1 -i /in -af ${filter} -f f64le /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
