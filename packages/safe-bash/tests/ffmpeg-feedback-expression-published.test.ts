import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const frames of [2, 5]) {
  test(`bundled FFmpeg evaluates feedback x=1+1 across ${frames} grayscale frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(Array.from({ length: frames * 256 }, (_, i) =>
      (523 * Math.floor(i / 256) + 251 * Math.floor(i % 256 / 16) + 137 * (i % 16) + 57) % 256));
    // FFmpeg 7.0.2 mirrors columns 2..5 on rows 1..4, leaving every other byte intact.
    const expected = Buffer.from(input);
    for (let frame = 0; frame < frames; frame++) {
      for (let y = 1; y <= 4; y++) for (let x = 2; x <= 5; x++) {
        expected[frame * 256 + y * 16 + x] = input[frame * 256 + y * 16 + 7 - x]!;
      }
    }
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-filter_complex",
        "[0:v][loop]feedback=x=1+1:y=1:w=4:h=4[main][crop];[crop]hflip[loop]",
        "-map", "[main]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
