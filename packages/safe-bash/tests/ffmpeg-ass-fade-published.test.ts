import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4/libass recorded zero lit pixels for \fad(500,0) at cue start,
// versus visible HELLO glyphs without the fade. Compare timing and opacity
// independently of font rasterization; the supplied DejaVu subsets retain HELLO.
for (const format of ["rgb24", "rgba"]) {
  for (const family of ["DejaVu Sans", "DejaVu Sans Mono"]) {
    it(`bundled ASS fades ${family} in ${format} relative to each cue start`, async () => {
      const fs = createMemoryFuseFileSystem();
      const frameBytes = 128 * 96 * (format === "rgba" ? 4 : 3);
      try {
        await writeFuseFile(fs, "/in", new Uint8Array(9 * frameBytes));
        for (const font of ["DejaVuSans", "DejaVuSansMono"]) {
          await writeFuseFile(fs, `/${font}.ttf`, readFileSync(new URL(
            `./fixtures/subtitle-fonts/${font}.ttf`, import.meta.url)));
        }
        const outputs: Uint8Array[] = [];
        for (const fade of ["", String.raw`{\fad(500,0)}`]) {
          await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${family},20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,${fade}HELLO
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,${fade}HELLO
`));
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "128x96", "-framerate", "4", "-i", "/in",
              "-vf", "ass=filename=/captions.ass:alpha=1:fontsdir=/",
              "-frames:v", "9", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.ok(stderr.includes(`fontselect: (${family}, 400, 0)`), stderr);
          const output = await readFuseFile(fs, "/out");
          assert.equal(output.length, 9 * frameBytes);
          assert.ok(output.subarray(8 * frameBytes).every(value => value === 0), "cue end is exclusive");
          outputs.push(output);
        }
        const [plain, faded] = outputs as [Uint8Array, Uint8Array];
        for (const start of [0, 4]) {
          const control = plain.subarray(start * frameBytes, (start + 1) * frameBytes);
          assert.ok(control.some(value => value > 0), "no-fade control is visible at cue start");
          assert.ok(faded.subarray(start * frameBytes, (start + 1) * frameBytes).every(value => value === 0),
            "fade starts entirely transparent, including alpha");
          const halfway = faded.subarray((start + 1) * frameBytes, (start + 2) * frameBytes);
          const intensity = (frame: Uint8Array) => frame.reduce((sum, value) => sum + value, 0);
          assert.ok(intensity(halfway) > 0 && intensity(halfway) < intensity(control), "250 ms is partially visible");
          for (const offset of [2, 3]) {
            assert.deepEqual(faded.subarray((start + offset) * frameBytes, (start + offset + 1) * frameBytes),
              control, "500 ms and later match the no-fade control");
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}
