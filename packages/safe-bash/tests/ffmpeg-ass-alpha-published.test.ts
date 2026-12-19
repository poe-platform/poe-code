import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4/libass recorded zero changed bytes for the transparent cue
// on RGB24 and RGBA, while plain HELLO was visible. Glyph rasterization varies.
const cues = [
  "HELLO", String.raw`{\alpha&HFF&}HELLO`, String.raw`{\alpha&H80&}HELLO`,
  String.raw`{\alpha&HFF&}{\alpha&H00&}HELLO`, "HELLO",
  String.raw`HELLO{\alpha&HFF&} HELLO`, String.raw`{\alpha&HFF&}HELLO {\alpha&H00&}HELLO`
];

for (const [font, family] of [["DejaVuSans", "DejaVu Sans"], ["DejaVuSansMono", "DejaVu Sans Mono"]]) {
  for (const format of ["rgb24", "rgba"]) {
    it(`bundled ASS alpha scopes opacity to following spans (${family}, ${format})`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = format === "rgba" ? 4 : 3;
      const frameBytes = 128 * 96 * channels;
      let stderr = "";
      try {
        await writeFuseFile(fs, "/in", new Uint8Array((cues.length + 1) * frameBytes));
        // Reuse the compact DejaVu subsets retaining HELLO outlines and metrics.
        await writeFuseFile(fs, `/${font}.ttf`, readFileSync(new URL(
          `./fixtures/subtitle-fonts/${font}.ttf`, import.meta.url)));
        await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${family},20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${cues.map((text, index) => `Dialogue: 0,0:00:0${index}.00,0:00:0${index + 1}.00,Default,,0,0,0,,${text}`).join("\n")}
`));
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
            "ass=filename=/captions.ass:alpha=1:fontsdir=/", "-frames:v", String(cues.length + 1),
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(stderr.includes(`fontselect: (${family}, 400, 0) -> ${font}`), stderr);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, (cues.length + 1) * frameBytes);
        const frames = Array.from({ length: cues.length + 1 }, (_, index) =>
          output.subarray(index * frameBytes, (index + 1) * frameBytes));
        const brightness = frames.map(frame => frame.reduce((sum, value, index) =>
          sum + (index % channels < 3 ? value : 0), 0));
        assert.ok(brightness[0]! > 0, "plain HELLO remains visible");
        assert.ok(frames[1]!.every(value => value === 0), "FF transparency preserves all RGB and alpha bytes");
        assert.ok(brightness[2]! > brightness[0]! * 0.3 && brightness[2]! < brightness[0]! * 0.6,
          "80 uses inverted ASS alpha for partial opacity");
        assert.deepEqual(frames[3], frames[0], "00 restores full opacity after FF");
        assert.deepEqual(frames[4], frames[0], "opacity does not leak into the next event");
        for (const index of [5, 6]) {
          assert.ok(brightness[index]! > 0, "the visible span still renders");
          for (let offset = 0; offset < frameBytes; offset += channels) {
            const x = offset / channels % 128;
            if (index === 5 ? x >= 64 : x < 64) {
              assert.ok(frames[index]!.subarray(offset, offset + channels).every(value => value === 0),
                `cue ${index} hides only its transparent span`);
            }
          }
        }
        if (channels === 4) {
          assert.ok(frames[0]!.some((value, index) => index % 4 === 3 && value > 0),
            "alpha=1 processes visible caption alpha");
        }
        assert.ok(frames.at(-1)!.every(value => value === 0), "expired cues leave the frame unchanged");
      } finally { await fs.destroy(); }
    });
  }
}
