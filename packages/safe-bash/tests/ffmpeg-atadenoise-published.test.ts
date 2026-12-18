import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg drains a retained YUV444 frame with atadenoise p=0", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = new Uint8Array([80, 80, 80, 80, 128, 128, 128, 128, 128, 128, 128, 128]);
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await shell.exec("ffmpeg -v info -f rawvideo -pixel_format yuv444p -video_size 2x2 -framerate 4 -i /in.raw -vf atadenoise=s=5:p=0,showinfo -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), input);
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
    const frames = result.stderr.split("\n").filter(line => line.includes("pts_time:"));
    assert.equal(frames.length, 1);
    assert.equal(Number(frames[0]!.split("pts:")[1]!.trim().split(" ")[0]), 0);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
