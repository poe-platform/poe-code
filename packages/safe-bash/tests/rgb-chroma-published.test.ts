import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

it("bundled FFmpeg uses bicubic vertical chroma filtering across a saturated RGB edge", async () => {
  const input = Buffer.from("ff0000".repeat(16 * 8) + "0000ff".repeat(16 * 8), "hex");
  // Independent FFmpeg 5.1.4 scalar reference: complete Y, U and V planes.
  const expected = Buffer.from([
    ...Array<number>(128).fill(81), ...Array<number>(128).fill(41),
    ...[90, 90, 88, 100, 230, 242, 240, 240].flatMap(value => Array<number>(8).fill(value)),
    ...[240, 240, 242, 232, 118, 108, 110, 110].flatMap(value => Array<number>(8).fill(value))
  ]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x16",
        "-framerate", "1", "-i", "/in", "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
});

// Recorded from independent @ffmpeg/core 0.12.10 (FFmpeg 5.1.4), three complete frames.
for (const [size, format, length, hash] of [
  ["64x48", "yuv420p", 13824, "d0d01166bfeb4bbd2bbc1db07e355b37de5f5ad8fac791f0f86de31e4d44b488"],
  ["128x72", "yuv420p", 41472, "6ad694432b63f6ebd8825a267d0514ca75809f14be28d0e583a80d9901c416a9"],
  ["64x48", "rgb24", 27648, "687f2720de6ecc8e33261f85b2e3a663c18f00515999d3dd0e227526488e4008"],
  ["128x72", "rgb24", 82944, "ec2ea6fab330b5d20d25216f58be3f75a2a5f469510f6f45032f4eeff94f4951"]
] as const) {
  it(`bundled FFmpeg matches every testsrc ${size} ${format} byte`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      let diagnostic = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "lavfi", "-i", `testsrc=s=${size}:r=5:d=0.6`,
          "-frames:v", "3", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    } finally { await fs.destroy(); }
  });
}

it("bundled RGB24 to YUV420P conversion preserves constant-color rounding", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.from("a22880".repeat(4), "hex"));
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "2x2",
        "-framerate", "1", "-i", "/in", "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    // Native FFmpeg 7.0.2's complete constant-color output.
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), "5a5a5a5a95af");
  } finally { await fs.destroy(); }
});
