import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 5.1.4/libass maxima on a black 128x96 frame:
// white=[255,255,255,255], red=[255,0,0,255], transparent=[0,0,0,0].
// White and red have identical glyph footprints; rasterization is independent.
for (const [font, family] of [["DejaVuSans", "DejaVu Sans"], ["DejaVuSansMono", "DejaVu Sans Mono"]]) {
  for (const format of ["rgb24", "rgba"]) {
    it(`ASS reads authored primary color and inverted alpha (${family}, ${format})`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = format === "rgba" ? 4 : 3;
      const input = new Uint8Array(128 * 96 * channels);
      const frames: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in", input);
        await writeFuseFile(fs, `/${font}.ttf`, readFileSync(new URL(
          `../../safe-bash/tests/fixtures/subtitle-fonts/${font}.ttf`, import.meta.url)));
        for (const primary of ["&H00FFFFFF", "&H000000FF", "&HFFFFFFFF"]) {
          const captions = new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${family},20,${primary},&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,HELLO
`);
          await writeFuseFile(fs, "/captions.ass", captions);
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
              "ass=filename=/captions.ass:alpha=1:fontsdir=/", "-frames:v", "1",
              "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.ok(stderr.includes(`fontselect: (${family}, 400, 0) -> ${font}`), stderr);
          const output = await readFuseFile(fs, "/out");
          assert.equal(output.length, input.length);
          frames.push(output.slice());
          assert.deepEqual(await readFuseFile(fs, "/in"), input);
          assert.deepEqual(await readFuseFile(fs, "/captions.ass"), captions);
        }
        const [white, red, transparent] = frames;
        assert.ok(white!.some((value, index) => index % channels === 0 && value === 255),
          "default white control remains visible");
        for (let offset = 0; offset < input.length; offset += channels) {
          assert.equal(white![offset], white![offset + 1]);
          assert.equal(white![offset], white![offset + 2]);
          assert.equal(red![offset], white![offset], "style color preserves the glyph footprint");
          assert.equal(red![offset + 1], 0, "BGR decoding leaves red's green channel empty");
          assert.equal(red![offset + 2], 0, "BGR decoding leaves red's blue channel empty");
          if (channels === 4) assert.equal(red![offset + 3], white![offset + 3]);
        }
        if (channels === 4) {
          assert.ok(white!.some((value, index) => index % 4 === 3 && value === 255),
            "00 style alpha paints opaque glyphs");
        }
        assert.deepEqual(transparent, input, "FF style alpha preserves every RGB and alpha byte");
      } finally { await fs.destroy(); }
    });
  }
}
