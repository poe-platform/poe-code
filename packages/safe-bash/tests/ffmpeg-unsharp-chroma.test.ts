import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three 4x4 YUV420 frames and exact @ffmpeg/core 0.12.10 reference output.
const input = Buffer.from(
  "003c86de44b83aca6814ce966c5042424783cd258eca146c1d59a3fb61d557e78531ebb3896d5f5f64a0ea42abe731893a76c0187ef27404a24e08d0a68a7c7c81bd075fc8044ea6", "hex");
const expected = Buffer.from(
  "003c86de44b83aca6814ce966c504242259bff009cf200691d59a3fb61d557e78531ebb3896d5f5f42b8ff0fb9ff00863a76c0187ef27404a24e08d0a68a7c7c8fe5005cff002bd3", "hex");

for (const options of [
  "la=0:cx=3:cy=3:ca=1",
  "luma_amount=0:chroma_msize_x=3:chroma_msize_y=3:chroma_amount=1"
]) {
  test(`bundled ffmpeg sharpens chroma independently with ${options}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format yuv420p -video_size 4x4 -framerate 4 -i /in -vf unsharp=${options} -fps_mode passthrough -pix_fmt yuv420p -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
