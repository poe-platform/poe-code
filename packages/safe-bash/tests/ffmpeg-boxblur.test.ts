import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 WASM references: four textured YUV444 frames at 4 fps.
for (const [width, hash] of [
  [8, "5f708ff59ce9e054c79f9913c987aeb7bb525a2a241927cf4082925ee8d68617"],
  [12, "50635a8d6a8a9d14e96a7b103e7850b4889193ccaed1143db2c35242cce39bea"]
] as const) {
  test(`bundled boxblur preserves native YUV444 samples for ${width}x8 frames`, async () => {
    const frameSize = width * 8 * 3;
    const input = Buffer.from(Array.from({ length: frameSize * 4 }, (_, i) => {
      const frame = Math.floor(i / frameSize);
      const plane = Math.floor(i % frameSize / (width * 8));
      const y = Math.floor(i % (width * 8) / width);
      const x = i % width;
      return (x * 17 + y * 33 + plane * 61 + frame * 7) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format yuv444p -video_size ${width}x8 -framerate 4 -i /in -vf boxblur=1:1 -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
