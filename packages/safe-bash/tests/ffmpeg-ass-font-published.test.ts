import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4/libass: IIII spans 18 pixels in DejaVu Sans and 38
// in DejaVu Sans Mono. Check the width ordering, independently of rasterization.
for (const format of ["rgb24", "rgba"]) {
  it(`bundled ASS resolves the selected style's Fontname from fontsdir (${format})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const channels = format === "rgba" ? 4 : 3;
    const outputs: Uint8Array[] = [];
    const widths: number[] = [];
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(128 * 96 * channels));
      // Opaque filenames ensure selection uses font metadata, not filenames.
      for (const [index, font] of ["DejaVuSans", "DejaVuSansMono"].entries()) {
        await writeFuseFile(fs, `/font-${index}.ttf`, readFileSync(new URL(
          `./fixtures/subtitle-fonts/${font}.ttf`, import.meta.url)));
      }
      for (const family of ["DejaVu Sans", "DejaVu Sans Mono"]) {
        await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${family},20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
Style: Unused,DejaVu Sans Mono,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,IIII
`));
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "128x96", "-framerate", "1", "-i", "/in",
            "-vf", "ass=filename=/captions.ass:fontsdir=/", "-frames:v", "1",
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const face = family === "DejaVu Sans" ? "DejaVuSans" : "DejaVuSansMono";
        assert.ok(stderr.includes(`fontselect: (${family}, 400, 0) -> ${face}`), stderr);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 128 * 96 * channels);
        let left = 128, right = -1;
        for (let pixel = 0; pixel < 128 * 96; pixel++) {
          if (output[pixel * channels]! > 0) {
            left = Math.min(left, pixel % 128);
            right = Math.max(right, pixel % 128);
          }
          if (channels === 4) assert.equal(output[pixel * channels + 3], 0, "alpha stays unchanged by default");
        }
        assert.ok(right >= left, "both supplied fonts render visible glyphs");
        widths.push(right - left + 1);
        outputs.push(output);
      }
      assert.ok(widths[1]! > widths[0]!, `monospace IIII must be wider: ${widths.join(" -> ")}`);
      assert.notDeepEqual(outputs[0], outputs[1], "changing only the selected Fontname changes pixels");
    } finally { await fs.destroy(); }
  });
}
