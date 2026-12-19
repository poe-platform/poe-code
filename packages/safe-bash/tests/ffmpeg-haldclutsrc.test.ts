import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded RGB24 identity cubes from FFmpeg, with red varying fastest.
for (const [level, size, hash] of [
  [2, 8, "265a7a636e60c039f0516c773800ea12675b12274ba1f25b8f851b481567f06b"],
  [3, 27, "9eb7d35baf9a206a8e448a58dfb0b8b3d069cd0482b431e4b60eee7c956c3297"]
] as const) {
  test(`bundled haldclutsrc level ${level} generates a ${size}x${size} identity cube`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    try {
      const args = ["-v", "error", "-y", "-f", "lavfi", "-i", `haldclutsrc=level=${level}:r=1:d=1`,
        "-frames:v", "1", "-pix_fmt", "rgb24", "-bitexact"];
      const result = await createFfmpegCommand().execute({ ...context, args: [...args, "-f", "rawvideo", "/out"] });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const raw = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(raw.length, size * size * 3);
      assert.equal(createHash("sha256").update(raw).digest("hex"), hash);

      const image = await createFfmpegCommand().execute({ ...context,
        args: [...args, "-c:v", "ppm", "-f", "image2pipe", "/out.ppm"] });
      assert.equal(image.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.ppm")),
        Buffer.concat([Buffer.from(`P6\n${size} ${size}\n255\n`), raw]));
    } finally {
      await fs.destroy();
    }
  });
}

test("bundled haldclutsrc retains fractional rate, duration and output frame limits", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    for (const [limit, frames] of [[[], 3], [["-frames:v", "2"], 2]] as const) {
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i",
          "haldclutsrc=level=2:rate=3/2:duration=1.5", ...limit,
          "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const bytes = await readFuseFile(fs, "/out");
      assert.equal(bytes.length, frames * 192);
      for (let frame = 0; frame < frames; frame++) {
        assert.equal(createHash("sha256").update(bytes.subarray(frame * 192, (frame + 1) * 192)).digest("hex"),
          "265a7a636e60c039f0516c773800ea12675b12274ba1f25b8f851b481567f06b");
      }
    }
  } finally {
    await fs.destroy();
  }
});

test("bundled haldclutsrc stops at the output budget and releases memory", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  let outputBytes = 0;
  try {
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 192 } }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "haldclutsrc=level=2:r=1",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write(bytes) { outputBytes += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes("output limit exceeded"), stderr);
    assert.ok(outputBytes <= 192);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
