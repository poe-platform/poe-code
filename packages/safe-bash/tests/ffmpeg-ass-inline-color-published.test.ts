import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg paints an ASS inline red run and resets to white", async () => {
  const fs = createMemoryFuseFileSystem();
  const frameBytes = 128 * 96 * 3;
  try {
    await writeFuseFile(fs, "/in", new Uint8Array(frameBytes * 2));
    await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
      "./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
    await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\\1c&H0000FF&}HELLO
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\1c&H0000FF&}{\\r}HELLO
`));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
        "ass=filename=/captions.ass:fontsdir=/", "-frames:v", "2", "-fps_mode", "passthrough",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, frameBytes * 2);
    const red = output.subarray(0, frameBytes), reset = output.subarray(frameBytes);
    assert.ok(red.some((value, i) => i % 3 === 0 && value === 255));
    for (let i = 0; i < frameBytes; i += 3) {
      assert.equal(red[i + 1], 0);
      assert.equal(red[i + 2], 0);
      assert.equal(reset[i], red[i], "reset keeps the visible text and its layout");
      assert.equal(reset[i + 1], reset[i]);
      assert.equal(reset[i + 2], reset[i]);
    }
  } finally { await fs.destroy(); }
});
