import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled default SRT glyphs scale with small frames and stay bottom centered", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/captions.srt", new TextEncoder().encode(
    "1\n00:00:00,000 --> 00:00:01,000\nHELLO\n"));
  const masks: { width: number; height: number }[] = [];
  for (const [width, height] of [[64, 48], [128, 96]] as const) {
    await writeFuseFile(fs, "/in", new Uint8Array(width * height * 3));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", `${width}x${height}`, "-framerate", "1", "-i", "/in",
        "-vf", "subtitles=/captions.srt", "-frames:v", "1", "-fps_mode", "passthrough",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const frame = await readFuseFile(fs, "/out");
    assert.equal(frame.length, width * height * 3);
    let left: number = width, right = -1, top: number = height, bottom = -1;
    for (let offset = 0; offset < frame.length; offset += 3) {
      if (!frame[offset] && !frame[offset + 1] && !frame[offset + 2]) continue;
      const x = offset / 3 % width, y = Math.floor(offset / 3 / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    assert.ok(right >= left && bottom >= top, "caption must be visible");
    assert.ok(Math.abs((left + right + 1) / 2 - width / 2) <= 1, "horizontal centering");
    assert.ok(top > height * 0.8 && bottom < height - 1, "bottom placement with margin");
    masks.push({ width: right - left + 1, height: bottom - top + 1 });
    t.diagnostic(`${width}x${height}: ${JSON.stringify(masks.at(-1))}`);
  }
  const [small, large] = masks;
  // Allow raster edge rounding and font differences, but reject a fixed bitmap minimum.
  assert.ok(large!.width > small!.width * 1.5);
  assert.ok(large!.height > small!.height * 1.5);
  assert.ok(Math.abs(large!.width - 2 * small!.width) <= 2);
  assert.ok(Math.abs(large!.height - 2 * small!.height) <= 2);
});
