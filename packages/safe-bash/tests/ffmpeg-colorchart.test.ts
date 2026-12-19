import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 reference/skintones tables expanded into 6x4 rectangles.
// Square controls also match FFmpeg 5.1.4; its rectangular-height bug is excluded.
const cases = [
  ["colorchart=patch_size=2x3:preset=reference:r=1:d=1", 12, 12, "037bdd83234197ad92a74355e9d5f9cf64da85a04d01dda6f4f4fa34ad850f99"],
  ["colorchart=patch_size=4x2:preset=reference:r=1:d=1", 24, 8, "c8ca0074ae6d6d11404260cea002416ffd72788f1cb8c837e1c3d068c9f0e7fc"],
  ["colorchart=patch_size=2x3:preset=skintones:r=1:d=1", 12, 12, "c44d723276fef8cab50b0ee5bc5cdec8881a5b7630c43bb047148f256fe8e4a1"],
  ["colorchart=patch_size=4x2:preset=skintones:r=1:d=1", 24, 8, "5b50a0fc268328e4e94895da7f747de61da78c4cd0e047b7aad7e00e7da2b4a8"],
  ["colorchart=patch_size=2x2:preset=reference:r=1:d=1", 12, 8, "002e6d56e403d39adfd8132f4bb203ee594aee58e97060b23d8f50cb81b0ccdd"],
  ["colorchart=patch_size=3x3:preset=skintones:r=1:d=1", 18, 12, "167160e90580f168ca36c6b5e82e5e3b755ea0d250577992b38834afcaa25950"]
] as const;

for (const [source, width, height, hash] of cases) {
  it(`renders exact bundled colorchart dimensions and RGB24 pixels for ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    try {
      const args = ["-v", "error", "-y", "-f", "lavfi", "-i", source,
        "-frames:v", "1", "-pix_fmt", "rgb24", "-bitexact"];
      const result = await createFfmpegCommand().execute({ ...context, args: [...args, "-f", "rawvideo", "/out"] });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const raw = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(raw.length, width * height * 3);
      assert.equal(createHash("sha256").update(raw).digest("hex"), hash);

      const image = await createFfmpegCommand().execute({ ...context,
        args: [...args, "-c:v", "ppm", "-f", "image2pipe", "/out.ppm"] });
      assert.equal(image.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.ppm")),
        Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), raw]));
    } finally {
      await fs.destroy();
    }
  });
}

it("bundled colorchart preserves fractional source timing and output frame limits", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    for (const [limit, frames] of [[[], 3], [["-frames:v", "2"], 2]] as const) {
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i",
          "colorchart=patch_size=2x3:rate=3/2:duration=1.5", ...limit,
          "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const bytes = await readFuseFile(fs, "/out");
      assert.equal(bytes.length, frames * 432);
      for (let frame = 0; frame < frames; frame++) {
        assert.equal(createHash("sha256").update(bytes.subarray(frame * 432, (frame + 1) * 432)).digest("hex"), cases[0][3]);
      }
    }
  } finally {
    await fs.destroy();
  }
});

it("bundled colorchart stops at the output budget and releases memory", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  let outputBytes = 0;
  try {
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 432 } }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "colorchart=patch_size=2x3:r=1",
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
    assert.ok(outputBytes <= 432);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
