import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg desaturates 16-bit YUV without reducing luma precision", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  // 5x3 YUV420: fifteen Y words followed by six U and six V words per frame.
  const input = Buffer.alloc(54 * 3);
  for (let sample = 0; sample < input.length / 2; sample++) {
    input.writeUInt16LE((sample * 9419 + 1) % 65536, sample * 2);
  }
  const expected = Buffer.from(input);
  for (let frame = 0; frame < 3; frame++) {
    for (let offset = frame * 54 + 30; offset < (frame + 1) * 54; offset += 2) {
      expected.writeUInt16LE(32768, offset);
    }
  }
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format yuv420p16le -video_size 5x3 -framerate 4 -i /in.raw -vf hue=s=0 -fps_mode passthrough -pix_fmt yuv420p16le -f rawvideo /out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
  } finally {
    await fs.destroy();
  }
});
