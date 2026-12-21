import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: RGB24 source patches black/white, target white/black.
for (const [width, height, count, hash] of [
  [8, 8, 4, "cbd19a5c7aacb3c0a41346c750c63a631ac29f117a93c52b4223fc52c2f019b4"],
  [32, 24, 4, "3516a4e26a02477cec3aa3a0e452cd3e2c110356a5da4662fa40809381c4c1f2"],
  [32, 24, 12, "dedc6603a320c6a63d562f33d333aea7ed322e7d608757c1665637a604b7af3e"]
] as const) test(`bundled colormap matches ${width}x${height}/${count} recorded frames`, async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const main = Buffer.alloc(width * height * count * 3);
    for (let t = 0; t < count; t++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const offset = ((t * height + y) * width + x) * 3;
      main[offset] = 85 * ((x + t) % 4);
      main[offset + 1] = 85 * ((y + t) % 4);
      main[offset + 2] = 85 * ((x + y + t) % 4);
    }
    const source = Buffer.from("000000ffffff".repeat(count), "hex");
    const target = Buffer.from("ffffff000000".repeat(count), "hex");
    for (const [path, bytes] of [["/in", main], ["/in2", source], ["/in3", target]] as const) {
      await writeFuseFile(fs, path, bytes);
    }
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", ...["/in", "/in2", "/in3"].flatMap((path, index) => [
        "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", index === 0 ? `${width}x${height}` : "2x1",
        "-framerate", "4", "-i", path]),
      "-filter_complex", "[0:v][1:v][2:v]colormap=patch_size=1x1:nb_patches=2[out]", "-map", "[out]",
      "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, width * height * count * 3);
    assert.deepEqual(Buffer.from(output), main.map(value => 255 - value));
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    for (const [path, bytes] of [["/in", main], ["/in2", source], ["/in3", target]] as const) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), bytes);
    }
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
