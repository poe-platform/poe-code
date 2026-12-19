import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Complete two-frame RGB24 outputs recorded with FFmpeg 5.1.4 WebAssembly.
// FFmpeg 7.0.2 retains the same histogram geometry and drawing rules.
const input = Buffer.from("2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f1105675001f3e5d7c9bba001f3e5d7c9bba001f486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d73921d3c5b7a99b8d71d3c5b7a99b8d71d3c", "hex");

for (const [filter, width, height, expected] of [
  ["histogram=level_height=64", 256, 228,
    "f5e471ed65c8cbb42df49b6d3c0ccaff4ad11784b62cbb2d08379e06ca2d181c"],
  ["histogram=scale_height=0", 256, 600,
    "7249e3f77b9acf0b8062b2981b256f2060ca3f450ed6e1c1e39110fac8d11c74"],
  ["histogram=level_height=50:scale_height=5", 256, 165,
    "f48c937c51fa8a446a80e0b6aec4b3c4567d3215ab9af24707b356c01eeff538"],
  ["histogram=display_mode=overlay", 256, 212,
    "0474e040269bb9d12a98b01ae909ef83c1fa8efdf03ef26c17a2fff37d60089a"],
  ["histogram=display_mode=parade", 768, 212,
    "0438684dafbc016c41a8bbe3b57da3a1862892059e8fca2abee0040d14af2323"],
  ["histogram=d=stack", 256, 636,
    "f25403ad4b47880246477d7657d37ff05484bfd01b06244e5efd961030933999"],
  ["histogram=level_height=200:scale_height=12:d=stack:m=linear:c=7:l=whiteonblack", 256, 636,
    "f25403ad4b47880246477d7657d37ff05484bfd01b06244e5efd961030933999"]
] as const) {
  test(`bundled ${filter} matches native panel dimensions and pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format gbrp -video_size 4x4 -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt rgb24 -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 2 * width * height * 3);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const [filter, width, height] of [
  ["histogram=level_height=2048:scale_height=40:d=overlay", 256, 2088],
  ["histogram=level_height=50:scale_height=0:d=parade", 768, 50]
] as const) {
  test(`bundled ${filter} accepts panel bounds and display aliases`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format gbrp -video_size 4x4 -framerate 4 -i /in -vf ${filter} -frames:v 1 -f framemd5 /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      assert.ok(output.includes(`#dimensions 0: ${width}x${height}\n`), output);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const option of ["level_height=49", "level_height=2049", "scale_height=-1", "scale_height=41", "d=3", "d=invalid"]) {
  test(`bundled histogram rejects invalid ${option}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format gbrp -video_size 4x4 -i /in -vf histogram=${option} -f null -`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes("histogram"), result.stderr);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
