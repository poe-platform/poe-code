import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

it("bundled FFmpeg preserves authored red and transparent ASS styles", async () => {
  const fs = createMemoryFuseFileSystem();
  const frameBytes = 128 * 96 * 4;
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", new Uint8Array(frameBytes * 2));
    await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(`[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, Outline, Shadow, Alignment
Style: Default,sans-serif,20,&H000000FF,0,0,2
Style: Hidden,sans-serif,20,&HFFFFFFFF,0,0,2
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,HELLO
Dialogue: 0,0:00:01.00,0:00:02.00,Hidden,,0,0,0,,HELLO
`));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
        "ass=/captions.ass:alpha=1", "-frames:v", "2", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, frameBytes * 2);
    const red = output.subarray(0, frameBytes);
    assert.ok(red.some((value, index) => index % 4 === 0 && value > 0));
    assert.ok(red.every((value, index) => index % 4 === 0 || index % 4 === 3 || value === 0),
      "opaque red has no green or blue component");
    assert.ok(output.subarray(frameBytes).every(value => value === 0),
      "transparent style leaves all RGBA bytes untouched");
  } finally { await fs.destroy(); }
});
