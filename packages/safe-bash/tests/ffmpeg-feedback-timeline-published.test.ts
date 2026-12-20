import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg completes an enabled feedback loop without losing frames", async () => {
  const input = Buffer.from(Array.from({ length: 96 }, (_, i) => (i * 37) % 256));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format gray -video_size 8x6 "
      + "-framerate 2 -i /in -filter_complex '[0:v][loop]feedback=x=6:y=4:w=3:h=3:enable=1[out][crop];[crop]null[loop]' "
      + "-map '[out]' -frames:v 2 -fps_mode passthrough -pix_fmt gray -f rawvideo /out",
    { signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
