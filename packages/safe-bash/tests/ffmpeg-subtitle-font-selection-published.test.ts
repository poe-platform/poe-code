import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// DejaVu 2.37 subsets retain I/W/HELLO outlines, names, hinting and OS/2 metrics.
// FontTools: --text=' I W HELLO' --name-IDs='*' --name-languages=0x409
// --no-recalc-bounds --no-recalc-timestamp. See fixtures/subtitle-fonts/LICENSE.DejaVu.
const fonts = ["DejaVuSans", "DejaVuSansMono"].map(name => readFileSync(
  new URL(`./fixtures/subtitle-fonts/${name}.ttf`, import.meta.url)));

function bounds(frame: Uint8Array, width: number) {
  let left = width, top = frame.length / 3 / width, right = -1, bottom = -1;
  for (let offset = 0; offset < frame.length; offset += 3) {
    if (!frame[offset] && !frame[offset + 1] && !frame[offset + 2]) continue;
    const x = offset / 3 % width, y = Math.floor(offset / 3 / width);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  assert.ok(right >= left && bottom >= top, "caption must have visible glyphs");
  return { width: right - left + 1, height: bottom - top + 1 };
}

it("bundled subtitles select supplied font families and scale their outlines to the canvas", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/fonts");
    // Arbitrary filenames ensure selection uses the font's family metadata.
    for (const [index, font] of fonts.entries()) await writeFuseFile(fs, `/fonts/${index}.ttf`, font);
    const widths: number[][] = [];
    for (const [width, height, captions] of [
      [384, 288, ["IIIIII", "WWWWWW"]], [64, 48, ["HELLO"]]
    ] as const) {
      const frameBytes = width * height * 3;
      await writeFuseFile(fs, "/in", new Uint8Array((captions.length + 1) * frameBytes));
      await writeFuseFile(fs, "/captions.srt", new TextEncoder().encode(captions.map((text, index) =>
        `${index + 1}\n00:00:0${index},000 --> 00:00:0${index + 1},000\n${text}\n`).join("\n")));
      for (const [index, family] of ["DejaVu Sans", "DejaVu Sans Mono"].entries()) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
            "-video_size", `${width}x${height}`, "-framerate", "1", "-i", "/in",
            "-vf", `subtitles=/captions.srt:fontsdir=/fonts:force_style=Fontname=${family}`,
            "-frames:v", String(captions.length + 1), "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(stderr.includes(`Loading font file '/fonts/${index}.ttf'`), stderr);
        assert.ok(stderr.includes(`fontselect: (${family}, 400, 0) -> ${index ? "DejaVuSansMono" : "DejaVuSans"}`), stderr);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, (captions.length + 1) * frameBytes);
        const geometry = captions.map((_, cue) => bounds(output.subarray(cue * frameBytes, (cue + 1) * frameBytes), width));
        t.diagnostic(`${width}x${height} ${family}: ${JSON.stringify(geometry)}`);
        assert.ok(output.subarray(captions.length * frameBytes).every(value => value === 0), "expired cues leave a black frame");
        if (width === 384) widths.push(geometry.map(value => value.width));
        else {
          // HELLO vertical span = 1549 font units, WinAscent + WinDescent = 2384.
          // Allow a 1/64-pixel size quantum, two font units and a pixel at each edge.
          const maximum = Math.ceil((16 * height / 288 + 1 / 64) * (1549 + 2) / 2384) + 2;
          assert.ok(geometry[0]!.height <= maximum, "tiny captions must use selected-font scaling without a bitmap minimum");
        }
      }
    }
    const [sans, mono] = widths as [number[], number[]];
    assert.ok(mono[0]! > sans[0]! * 1.5, "Mono I glyphs must be wider than proportional Sans I glyphs");
    assert.ok(sans[1]! > mono[1]! * 1.5, "Sans W glyphs must be wider than Mono W glyphs");
    assert.ok(Math.abs(mono[0]! - mono[1]!) <= 4, "monospaced controls must have comparable widths");
  } finally { await fs.destroy(); }
});
