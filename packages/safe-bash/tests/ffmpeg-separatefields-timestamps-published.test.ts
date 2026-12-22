import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 checksums and clocks for gray 16x16 frames.
const checksums = [
  "0x08303fc0", "0x04303fc0", "0xf6614040", "0xad613f40", "0x23b03fc0", "0x36b03fc0",
  "0x12f03f40", "0x4cf04040", "0x13303fc0", "0x11303fc0", "0x91704040", "0x16703f40",
  "0x9ca13fc0", "0xcda13fc0", "0xe7e13f40", "0xf3e14040", "0x16303fc0", "0x16303fc0",
];
const cases = [
  {
    rate: "4", frames: 6, filter: "separatefields",
    clock: "filter", timeBase: "1/8", pts: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  },
  {
    rate: "4", frames: 6, filter: "separatefields",
    clock: "demux", timeBase: "1/4", pts: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6]
  },
  {
    rate: "7/3", frames: 7, filter: "separatefields",
    clock: "filter", timeBase: "3/14", pts: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
  },
  {
    rate: "7/3", frames: 7, filter: "separatefields",
    clock: "demux", timeBase: "3/7", pts: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7]
  },
  {
    rate: "30000/1001", frames: 9, filter: "separatefields",
    clock: "filter", timeBase: "1001/60000", pts: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]
  },
  {
    rate: "30000/1001", frames: 9, filter: "separatefields",
    clock: "demux", timeBase: "1001/30000", pts: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9]
  },
  {
    rate: "7/3", frames: 7, filter: "setpts=2*PTS+3,separatefields",
    clock: "filter", timeBase: "3/14", pts: [6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32]
  },
  {
    rate: "7/3", frames: 7, filter: "setpts=2*PTS+3,separatefields",
    clock: "demux", timeBase: "3/7", pts: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
  },
  {
    rate: "7/3", frames: 7, filter: "setpts=PTS+floor(N/3),separatefields",
    clock: "filter", timeBase: "3/14", pts: [0, 1, 2, 3, 4, 6, 8, 9, 10, 11, 12, 14, 16, 17]
  },
  {
    rate: "7/3", frames: 7, filter: "setpts=PTS+floor(N/3),separatefields",
    clock: "demux", timeBase: "3/7", pts: [0, 1, 1, 2, 2, 3, 4, 5, 5, 6, 6, 7, 8, 9]
  }
];

for (const fixture of cases) {
  test(`bundled ${fixture.filter} retains ${fixture.rate} timestamps with ${fixture.clock} time base`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Uint8Array.from({ length: 256 * fixture.frames }, (_, i) =>
      (41 * Math.floor(i / 256) + 17 * (i % 256)) % 256));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "16x16", "-framerate", fixture.rate, "-i", "/in", "-vf", fixture.filter,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-enc_time_base", fixture.clock,
        "-f", "framecrc", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
    assert.deepEqual(lines.filter(line => line.startsWith("#")), [
      `#tb 0: ${fixture.timeBase}`, "#media_type 0: video", "#codec_id 0: rawvideo",
      "#dimensions 0: 16x8", "#sar 0: 0/1"
    ]);
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
      line.split(",").map(value => value.trim())), fixture.pts.map((pts, index) =>
      ["0", String(pts), String(pts), "1", "128", checksums[index]]));
    assert.equal(reserved, 0);
  });
}
