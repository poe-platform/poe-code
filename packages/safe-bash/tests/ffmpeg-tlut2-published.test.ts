import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete raw-output SHA-256 recordings from FFmpeg 7.0.2. Each input frame
// contains a 200-valued rectangle starting at (4 + frame, 4), ending four
// pixels from the right and bottom edges. The first frame only primes tlut2.
for (const [width, height, frames, expected] of [
  [32, 32, 4, "518adaa8dff8194d7aca5e2c2a59494c1599fd9df030dc61675c633d8060b149"],
  [64, 48, 4, "008230aed7957d838b3739eb079867e27707394241aab5bdc0ab9bf10f8e227d"],
  [64, 48, 8, "5484b49c29b3b9985d97487f69ea23e44b66cb726ac9001681f6ef31fbdf8347"]
] as const) {
  it(`bundled tlut2 matches native adjacent-frame differences for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let frame = 0; frame < frames; frame++) {
      for (let y = 4; y < height - 4; y++) {
        const row = (frame * height + y) * width;
        input.fill(200, row + 4 + frame, row + width - 4);
      }
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const filter of ["null", "tlut2=c0=abs(x-y)"]) {
        let stderr = "", reserved = 0, peak = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(peak > 0);
        assert.equal(reserved, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (filter === "null") assert.deepEqual(output, input);
        else {
          assert.equal(output.length, width * height * (frames - 1));
          assert.equal(createHash("sha256").update(output).digest("hex"), expected);
        }
      }
    } finally { await fs.destroy(); }
  });
}
