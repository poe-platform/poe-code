import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const captions = String.raw`[Script Info]
ScriptType: v4.00+
PlayResX: 64
PlayResY: 48
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,12,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\an7\pos(8,8)\p1}m 0 0 l 16 0 16 12 0 12{\p0}
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello
`;

for (const filter of ["ass", "subtitles"]) {
  it(`bundled ${filter} draws ASS paths and preserves text and cue timing`, async () => {
    const fs = createMemoryFuseFileSystem();
    const frameBytes = 64 * 48 * 3;
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(3 * frameBytes));
      await writeFuseFile(fs, "/vector.ass", new TextEncoder().encode(captions));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x48",
          "-framerate", "1", "-i", "/in", "-vf", `${filter}=/vector.ass:fontsdir=/`,
          "-frames:v", "3", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 3 * frameBytes);
      const drawing = output.subarray(0, frameBytes);
      // The recorded FFmpeg 5.1.4 WASM rectangle spans x=7..24, y=8..19.
      // Check solid interior and empty exterior without fixing edge antialiasing.
      for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
        const pixel = drawing.subarray((y * 64 + x) * 3, (y * 64 + x + 1) * 3);
        if (x >= 8 && x < 24 && y >= 8 && y < 20) {
          assert.ok(pixel.every(value => value >= 230), `rectangle interior at ${x},${y}`);
        } else if (x < 7 || x > 24 || y < 8 || y >= 20) {
          assert.ok(pixel.every(value => value === 0), `no coordinate text at ${x},${y}`);
        }
      }
      const text = output.subarray(frameBytes, 2 * frameBytes);
      assert.ok(text.some(value => value > 0), "ordinary text cue remains visible");
      assert.notDeepEqual(text, drawing, "drawing expires when the text cue starts");
      assert.ok(output.subarray(2 * frameBytes).every(value => value === 0), "inactive cues leave the frame black");
    } finally { await fs.destroy(); }
  });
}
