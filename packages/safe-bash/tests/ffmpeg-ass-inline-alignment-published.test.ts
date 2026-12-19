import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4/libass, DejaVu Sans, 128x96: HELLO occupies
// x=5..59/y=7..20 with {\an7}, versus x=37..91/y=75..88 without it.
// Check placement separately from font rasterization and antialiasing.
const captions = `[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
Style: TopLeft,DejaVu Sans,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\\an7}HELLO
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,HELLO
Dialogue: 0,0:00:02.00,0:00:03.00,TopLeft,,0,0,0,,HELLO
`;

for (const pixelFormat of ["rgb24", "rgba"]) {
  test(`bundled ASS inline alignment applies only to its event (${pixelFormat})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const channels = pixelFormat === "rgba" ? 4 : 3;
    const frameBytes = 128 * 96 * channels;
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(4 * frameBytes));
      await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(captions));
      await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
        "./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
          "-video_size", "128x96", "-framerate", "1", "-i", "/in",
          "-vf", "ass=filename=/captions.ass:alpha=1:fontsdir=/", "-frames:v", "4",
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans"), stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 4 * frameBytes);
      for (const frame of [0, 1]) {
        let minX = 128, maxX = -1, minY = 96, maxY = -1;
        for (let pixel = 0; pixel < 128 * 96; pixel++) {
          const offset = frame * frameBytes + pixel * channels;
          if (!output.subarray(offset, offset + 3).some(value => value > 0)) continue;
          minX = Math.min(minX, pixel % 128);
          maxX = Math.max(maxX, pixel % 128);
          minY = Math.min(minY, Math.floor(pixel / 128));
          maxY = Math.max(maxY, Math.floor(pixel / 128));
        }
        assert.ok(maxX >= minX && maxY >= minY, "active caption is visible");
        if (frame === 0) {
          assert.ok(maxX < 64 && maxY < 48, "inline override puts HELLO in the top-left quadrant");
        } else {
          assert.ok(minX < 64 && maxX > 64 && minY > 48, "plain event stays bottom-center");
        }
      }
      assert.deepEqual(output.subarray(0, frameBytes), output.subarray(2 * frameBytes, 3 * frameBytes),
        "inline alignment matches the top-left style control without displaying override text");
      assert.ok(output.subarray(3 * frameBytes).every(value => value === 0), "expired events leave the frame unchanged");
    } finally { await fs.destroy(); }
  });
}
