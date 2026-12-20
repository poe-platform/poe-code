import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const filter of ["aformat=sample_fmts=dblp:channel_layouts=5.1", "aresample=ochl=5.1:osf=dblp"]) {
  test(`bundled ffmpeg converts named 6.1 to 5.1 with ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const input = Buffer.alloc(7 * 8);
    input.writeDoubleLE(0.125, 3 * 8); // Retain LFE while splitting BC into BL/BR.
    input.writeDoubleLE(-0.125, 4 * 8);
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -y -f f64le -ar 8000 -ac 7 -channel_layout 6.1 -i /in -af ${filter} -f f64le /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 6 * 8);
      assert.deepEqual(Array.from({ length: 6 }, (_, channel) => output.readDoubleLE(channel * 8)),
        [0, 0, 0, 0.125, -0.125 * Math.SQRT1_2, -0.125 * Math.SQRT1_2]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
