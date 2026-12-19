import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Complete RGB24 outputs from two unequal-frequency GBRP frames, recorded with
// FFmpeg 5.1.4 WebAssembly; rounding also checked against vf_histogram.c 7.0.2.
const input = Buffer.from("2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c", "hex");

for (const [mode, options, hash] of [
  ["linear", ["", "m=linear", "levels_mode=linear"], "f25403ad4b47880246477d7657d37ff05484bfd01b06244e5efd961030933999"],
  ["logarithmic", ["levels_mode=logarithmic", "m=logarithmic"], "9c5c83271e2a637770fc5af47e7fd23915f6697b13bfc5bf18a9bcb1a32197c8"]
] as const) {
  test(`bundled histogram ${mode} spellings preserve complete native output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      for (const option of options) {
        const filter = `histogram${option ? `=${option}` : ""}`;
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format gbrp -video_size 4x4 -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt rgb24 -f rawvideo /out`);
        assert.equal(result.exitCode, 0, `${filter}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 2 * 256 * 636 * 3);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash, filter);
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

test("bundled logarithmic histogram retains ties-to-even rounding and empty bins", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    // Counts 1 and 3 put the first bar at half height: 50.5 -> 50, 51.5 -> 52.
    await writeFuseFile(fs, "/in", new Uint8Array([10, 10, 10, 20, 20, 20, 20, 20, 20, 20, 20, 20]));
    for (const [height, start] of [[101, 50], [103, 52]] as const) {
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format rgb24 -video_size 4x1 -i /in -vf histogram=level_height=${height}:scale_height=0:m=logarithmic -pix_fmt rgb24 -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 256 * height * 3 * 3);
      for (let channel = 0; channel < 3; channel++) {
        for (let y = 0; y < height; y++) {
          for (const [x, value] of [[0, 0], [10, y < start ? 0 : 255], [20, 255], [255, 0]] as const) {
            const offset = ((channel * height + y) * 256 + x) * 3;
            assert.deepEqual(output.subarray(offset, offset + 3), new Uint8Array([value, value, value]));
          }
        }
      }
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
