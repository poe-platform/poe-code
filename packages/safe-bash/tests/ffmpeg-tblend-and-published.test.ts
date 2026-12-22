import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=and.
const blended = inflateSync(Buffer.from("eNqN1DFq40AUBuCfxxSDqsH4AMJsYXKKQagQqUTYA4iQwuQUD6FCuBLBBxAhRcgpBuHCpDJhDyDMFmFPsSNXnr/ZvcDjff/88yClGycA9+vxJLB1d8bGQ/e/sC3QDxfTtBqQrZu+DdYVT6qAzw7hW1C51yMgtX6u80q0P8sPj3aY8VPfJ1j32GkQ55t9Z8XbYfoNFG4MfwwqPblNCW3PyO+N9l+o27cAcY1+HGFXTa8GXoYwZ8bbl/ANKXVyuX/u9LTKK7RxzVrHTwP7oO9BjItr4q5E/zJbFGYIl7hmF+zK77Q9uryAxjWr1XiCmFpfA5DFNeGYd2GeMi9j3sy8lnmWeRfmKfOEeTPz9swD876w9dINs8Bjf4hr9joZ5x9VQ7b2u7imgHlg3oF5O+aBeQPznpgH5g3Ma5hnmNczr2Ee/l3utIVxXtrCOC9tYZyXtjDOS1sY25S2MLYpbWGMO21hjDt5piXu5JmWuG8d17hvHde4bz/pNe7kky5x337Sa9zWM88xb2ReyTzLvJF5nnmGeSPzPPPAvAPzKuYlN2hpU3KDljaVfEMC35CMb0jON2TaMm9inmPehnmBeRnzcuZNzLPM+49y/wVDM/6Q", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=and", -1], ["all_mode=2", -1], ["c0_mode=and", 0], ["c2_mode=2", 2]] as const) {
  test(`bundled tblend applies adjacent-frame AND with ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", `tblend=${mode}`,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input.subarray(768));
    for (let frame = 0; frame < 2; frame++) {
      for (let component = 0; component < 3; component++) {
        if (plane !== -1 && component !== plane) continue;
        const start = frame * 768 + component * 256;
        blended.copy(expected, start, start, start + 256);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.equal(reserved, 0);
  });
}
