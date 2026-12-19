import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "./helpers.js";

for (const format of ["framemd5", "framehash", "framecrc"]) {
  test(`bundled ffmpeg ${format} rounds fractional timestamps at half encoder ticks`, async () => {
    const levels = [20, 40, 60, 80, 100, 120, 140, 160, 180];
    const frames = levels.map(value => new Uint8Array(4).fill(value));
    const fs = await fixture({ "in.gray": Buffer.concat(frames) });
    const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
    try {
      // Exact rational expectations: index * input denominator * clock / input numerator.
      // The 90 kHz fractional case includes .25, .5, and .75 tick boundaries.
      for (const [rate, clock, duration, timestamps] of [
        ["24000/1001", 90000, 3754, [0, 3754, 7508, 11261, 15015, 18769, 22523, 26276, 30030]],
        ["24", 90000, 3750, [0, 3750, 7500, 11250, 15000, 18750, 22500, 26250, 30000]],
        ["24000/1001", 1000, 42, [0, 42, 83, 125, 167, 209, 250, 292, 334]]
      ] as const) {
        const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format gray -video_size 2x2 -framerate ${rate} -i in.gray -enc_time_base 1:${clock} -fps_mode passthrough -pix_fmt gray -f ${format} -`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const lines = result.stdout.trim().split("\n");
        assert.ok(lines.includes(`#tb 0: 1/${clock}`), result.stdout);
        const rows = lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim()));
        assert.deepEqual(rows, timestamps.map((timestamp, index) => {
          // framecrc uses Adler-32 starting at zero: four identical bytes sum to 4v and 10v.
          const hash = format === "framecrc"
            ? `0x${(levels[index]! * (10 * 65536 + 4)).toString(16).padStart(8, "0")}`
            : createHash(format === "framemd5" ? "md5" : "sha256").update(frames[index]!).digest("hex");
          return ["0", String(timestamp), String(timestamp), String(duration), "4", hash];
        }), `${format}, ${rate} fps, 1/${clock} encoder clock`);
      }
    } finally {
      await shell.dispose();
    }
  });
}
