import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-maskedthreshold.json" with { type: "json" };

// FFmpeg 7.0.2 recordings qualify these textures and equal-rate, equal-length streams.
for (const fixture of cases) {
  test(`bundled ffmpeg matches native ${fixture.name}`, async t => {
    const { width, height, frameCount } = fixture;
    const input = Buffer.alloc(width * height * frameCount);
    const reference = Buffer.alloc(input.length);
    for (let frame = 0; frame < frameCount; frame++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = (frame * height + y) * width + x;
          input[index] = (13 * x + 29 * y + 37 * frame) % 256;
          reference[index] = (61 * x + 17 * y + 43 * frame) % 256;
        }
      }
    }
    const mode = fixture.name.split("/").at(-1);
    const control = fixture.name.startsWith("null/");
    const expected = input.map((a, index) => {
      const b = reference[index]!;
      return control ? a : mode === "abs" ? Math.abs(a - b) <= 32 ? a : b : b - a <= 32 ? Math.max(b - 32, 0) : a;
    });
    assert.equal(createHash("sha256").update(expected).digest("hex"), fixture.sha256);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", reference);
    const raw = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`, "-framerate", "4"];
    let stderr = "";
    let reserved = 0, reservations = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", ...raw, "-i", "/in",
        ...(control ? ["-vf", "null"] : [...raw, "-i", "/in2", "-filter_complex",
          `[0:v][1:v]maskedthreshold=threshold=32:mode=${mode}[out]`, "-map", "[out]"]),
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(reservations > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
