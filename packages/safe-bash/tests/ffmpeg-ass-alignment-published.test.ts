import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const alignments = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const captions = `[Script Info]
ScriptType: v4.00+
PlayResX: 64
PlayResY: 48
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${alignments.map(alignment => `Style: Position${alignment},DejaVu Sans,12,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,${alignment},0,0,0,1`).join("\n")}
Style: Default,DejaVu Sans,12,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${alignments.map(alignment => `Dialogue: 0,0:00:${String(alignment).padStart(2, "0")}.00,0:00:${String(alignment + 1).padStart(2, "0")}.00,Position${alignment},,0,0,0,,Hello`).join("\n")}
`;

for (const filter of ["ass=/captions.ass", "subtitles=/captions.ass:force_style=Alignment=3"]) {
  it(`bundled ${filter} honors selected ASS styles, overrides and [start,end) timing`, async () => {
    const fs = createMemoryFuseFileSystem();
    const frameBytes = 64 * 48 * 3;
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(11 * frameBytes));
      await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(captions));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x48",
          "-framerate", "1", "-i", "/in", "-vf", filter,
          "-frames:v", "11", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 11 * frameBytes);
      assert.ok(output.subarray(0, frameBytes).every(value => value === 0), "blank before first cue");
      assert.ok(output.subarray(10 * frameBytes).every(value => value === 0), "blank at final cue end");
      for (const alignment of alignments) {
        const frame = output.subarray(alignment * frameBytes, (alignment + 1) * frameBytes);
        let minX = 64, maxX = -1, minY = 48, maxY = -1;
        for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
          const offset = (y * 64 + x) * 3;
          if (frame[offset]! + frame[offset + 1]! + frame[offset + 2]! === 0) continue;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
        assert.ok(maxX >= minX && maxY >= minY, `cue ${alignment} is visible`);
        const expected = filter.startsWith("subtitles") ? 3 : alignment;
        const bounds = `cue ${alignment}: [${minX},${minY},${maxX},${maxY}]`;
        // Check anchors, not renderer-specific glyph pixels or antialiasing.
        if (expected % 3 === 1) assert.ok(minX < 8 && maxX < 32, bounds);
        else if (expected % 3 === 0) assert.ok(minX > 32 && maxX > 56, bounds);
        else assert.ok(Math.abs((minX + maxX) / 2 - 32) < 4, bounds);
        if (expected >= 7) assert.ok(minY < 8 && maxY < 24, bounds);
        else if (expected <= 3) assert.ok(minY > 24 && maxY > 40, bounds);
        else assert.ok(Math.abs((minY + maxY) / 2 - 24) < 4, bounds);
        if (filter.startsWith("subtitles") && alignment !== 3) {
          assert.deepEqual(frame, output.subarray(3 * frameBytes, 4 * frameBytes), "force_style overrides every selected style");
        }
      }
    } finally { await fs.destroy(); }
  });
}
