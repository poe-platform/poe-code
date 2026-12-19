import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/h264-rgb24.json" with { type: "json" };

// Two lossless 16x16 H.264 frames, limited range: Y=57/181, U=V=128.
// Pinned FFmpeg 7.0.2 scalar RGB24 math gives 46/190; x86 SIMD gives 47/192.
// The bundled portable runtime uses scalar conversion. The old decoder's
// AArch64-style RGBA conversion gave 48/192, which is wrong for either RGB24 path.
test("bundled FFmpeg converts decoded H.264 directly to RGB24 across containers", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, "/in", input);
  const expectedRgb = Buffer.concat([Buffer.alloc(256 * 3, 46), Buffer.alloc(256 * 3, 190)]);

  for (const container of ["mp4", "mov", "3gp", "3g2", "matroska", "flv", "mpegts"]) {
    const path = container === "mp4" ? "/in" : `/${container}`;
    if (container !== "mp4") {
      const copied = await shell.exec(`ffmpeg -v error -i /in -c:v copy -f ${container} ${path}`);
      assert.equal(copied.exitCode, 0, copied.stderr);
    }
    const result = await shell.exec(`ffmpeg -v error -f ${container} -i ${path} -pix_fmt rgb24 -fps_mode passthrough -f rawvideo /${container}.rgb`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${container}.rgb`)), expectedRgb, container);
  }

  // Check the native planes and the runtime's existing RGBA conversion separately.
  for (const format of ["yuv420p", "rgba"]) {
    const result = await shell.exec(`ffmpeg -v error -i /in -pix_fmt ${format} -fps_mode passthrough -f rawvideo /${format}`);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Buffer.concat([0, 1].map(frame => format === "yuv420p"
      ? Buffer.concat([Buffer.alloc(256, frame ? 181 : 57), Buffer.alloc(128, 128)])
      : Buffer.from(Array.from({ length: 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : frame ? 190 : 46))));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${format}`)), expected);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
