import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 5.1.4/libass: HELLO has RGB maxima [255,255,255];
// {\1c&H0000FF&}HELLO has [255,0,0] with the same 385 lit pixels.
// Check color and matching footprints independently of exact rasterization.
for (const [font, family] of [["DejaVuSans", "DejaVu Sans"], ["DejaVuSansMono", "DejaVu Sans Mono"]]) {
  for (const format of ["rgb24", "rgba"]) {
    test(`ASS scopes inline primary color and restores the style (${family}, ${format})`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = format === "rgba" ? 4 : 3;
      const frameBytes = 128 * 96 * channels;
      const texts = ["HELLO", String.raw`{\1c&H0000FF&}HELLO`,
        String.raw`{\1c&H0000FF&}{\r}HELLO`, String.raw`H{\c&H0000FF&}EL{\r}LO`, "HELLO"];
      const input = new Uint8Array(frameBytes * texts.length);
      const captions = new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${family},20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${texts.map((text, i) => `Dialogue: 0,0:00:0${i}.00,0:00:0${i + 1}.00,Default,,0,0,0,,${text}`).join("\n")}
`);
      try {
        await writeFuseFile(fs, "/in", input);
        await writeFuseFile(fs, "/captions.ass", captions);
        for (const name of ["DejaVuSans", "DejaVuSansMono"]) {
          await writeFuseFile(fs, `/${name}.ttf`, readFileSync(new URL(
            `../../safe-bash/tests/fixtures/subtitle-fonts/${name}.ttf`, import.meta.url)));
        }
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
            "ass=filename=/captions.ass:alpha=1:fontsdir=/", "-frames:v", String(texts.length),
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(stderr.includes(`fontselect: (${family}, 400, 0) -> ${font}`), stderr);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, input.length);
        const plain = output.subarray(0, frameBytes);
        const red = output.subarray(frameBytes, 2 * frameBytes);
        const mixed = output.subarray(3 * frameBytes, 4 * frameBytes);
        let redPixels = 0, whitePixels = 0;
        assert.ok(plain.some((value, i) => i % channels === 0 && value === 255));
        for (let offset = 0; offset < frameBytes; offset += channels) {
          assert.equal(plain[offset], plain[offset + 1]);
          assert.equal(plain[offset], plain[offset + 2]);
          assert.equal(red[offset], plain[offset], "override syntax does not change the glyph footprint");
          assert.equal(red[offset + 1], 0);
          assert.equal(red[offset + 2], 0);
          assert.equal(mixed[offset], plain[offset], "mixed runs keep the same text layout");
          assert.equal(mixed[offset + 1], mixed[offset + 2]);
          if (mixed[offset]! > 0) {
            if (mixed[offset + 1] === 0) redPixels++;
            else if (mixed[offset + 1] === mixed[offset]) whitePixels++;
          }
          if (channels === 4) assert.equal(red[offset + 3], plain[offset + 3]);
        }
        assert.ok(redPixels > 0 && whitePixels > 0, "inline color applies only to the following run");
        assert.deepEqual(output.subarray(2 * frameBytes, 3 * frameBytes), plain, "reset restores the style color");
        assert.deepEqual(output.subarray(4 * frameBytes), plain, "color never leaks to the next event");
        assert.deepEqual(await readFuseFile(fs, "/in"), input);
        assert.deepEqual(await readFuseFile(fs, "/captions.ass"), captions);
      } finally { await fs.destroy(); }
    });
  }
}
