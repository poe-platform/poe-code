import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-monochrome-size.json" with { type: "json" };

// Three frames per case, recorded with FFmpeg 7.0.2.
for (const fixture of reference.cases) {
  test(`bundled FFmpeg matches ${fixture.filter} at ${fixture.size}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    try {
      const input = Buffer.from(reference.inputs[fixture.size as keyof typeof reference.inputs], "base64");
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixture.size,
          "-framerate", "4", "-i", "/in", "-vf", fixture.filter, "-fps_mode", "passthrough",
          "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(fixture.expected, "base64"));
      assert.equal(output.length, input.length);
      const [width, height] = fixture.size.split("x").map(Number);
      const pixels = width! * height!;
      assert.equal(output.length, pixels * 3 * 3);
      for (let frame = 0; frame < 3; frame++) {
        assert.ok(output.subarray(frame * pixels * 3 + pixels, (frame + 1) * pixels * 3)
          .every(value => value === 128), "both chroma planes are neutral");
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak > input.length, "accounts for runtime and output memory");
      assert.ok(checks > 1, "checks the execution budget while running");
      assert.equal(reserved, 0, "releases runtime memory");
    } finally { await fs.destroy(); }
  });
}
