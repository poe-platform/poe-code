import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.concat(Array.from({ length: 6 }, (_, frame) => Buffer.concat(
  [64, 16 + 128 * (frame % 2), 128, 255].map(value => Buffer.alloc(128, value))
)));
// Recorded FFmpeg 7.0.2 output, including every Y/U/V/A sample in all six frames.
// scdet negotiates RGBA, clipping the out-of-gamut chroma before returning to YUVA.
const converted = Buffer.concat(Array.from({ length: 6 }, (_, frame) => Buffer.concat(
  (frame % 2 ? [64, 144, 128, 255] : [81, 91, 116, 255]).map(value => Buffer.alloc(128, value))
)));

for (const [filter, expected] of [
  ["null", input],
  ["format=rgba", converted],
  ["scdet=t=10,metadata=print", converted],
  ["format=rgba,scdet=t=10,metadata=print", converted],
  ["scdet=t=10:sc_pass=1,metadata=print", converted.subarray(512, 1024)]
] as const) {
  test(`bundled ffmpeg negotiates YUVA scene detection: ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", "32x4", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      if (filter.includes("scdet")) {
        const selected = filter.includes("sc_pass");
        const reports = stderr.split("\n").filter(line => line.includes("lavfi.scd."))
          .map(line => line.slice(line.indexOf("lavfi.scd.")));
        assert.deepEqual(reports.filter(line => line.startsWith("lavfi.scd.mafd=")),
          (selected ? ["13.477"] : ["0.000", ...Array<string>(5).fill("13.477")])
            .map(value => `lavfi.scd.mafd=${value}`));
        assert.deepEqual(reports.filter(line => line.startsWith("lavfi.scd.score=")),
          (selected ? ["13.477"] : ["0.000", "13.477", ...Array<string>(4).fill("0.000")])
            .map(value => `lavfi.scd.score=${value}`));
        assert.deepEqual(reports.filter(line => line.startsWith("lavfi.scd.time=")), ["lavfi.scd.time=0.25"]);
        assert.deepEqual(reports.filter(line => line.startsWith("lavfi.scd.score:")),
          ["lavfi.scd.score: 13.477, lavfi.scd.time: 0.25"]);
        const timestamps = stderr.split("\n").filter(line => line.includes("pts_time:"))
          .map(line => line.slice(line.indexOf("pts_time:")).trim());
        assert.deepEqual(timestamps, (selected ? [0.25] : [0, 0.25, 0.5, 0.75, 1, 1.25])
          .map(time => `pts_time:${time}`));
      }
    } finally {
      await fs.destroy();
    }
  });
}
