import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Lossless 4x2 H.264: stts deltas 100, 150, 250 at time base 1/1000.
// FFmpeg n7.0.2 vf_reverse retains ordered PTS and duration slots, while
// pictures and their keyframe flags reverse. Older FFmpeg encoders can replace
// these durations with a constant, so their packet durations are not the oracle.
const input = readFileSync(new URL("./fixtures/reverse-duration.mp4", import.meta.url));
const pictures = [
  ["14191e23282d3237", "0474012C", 1],
  ["50555a5f64696e73", "0CE4030C", 0],
  ["8c91969ba0a5aaaf", "155404EC", 0]
] as const;
const pts = [0, 100, 250];
const durations = [100, 150, 250];

for (const filter of ["null", "reverse", "reverse,reverse"]) {
  for (const format of ["framecrc", "rawvideo"]) {
    it(`${filter} preserves variable-duration slots in ${format}`, async () => {
      const volume = Volume.fromJSON({ "/in.mp4": input });
      const selected = filter === "reverse" ? [...pictures].reverse() : pictures;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-copyts", "-i", "/in.mp4", "-vf", `extractplanes=y,${filter},showinfo`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-enc_time_base", "1/1000", "-f", format, "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out");
      if (format === "rawvideo") {
        assert.equal(output.toString("hex"), selected.map(picture => picture[0]).join(""));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/1000"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())),
        selected.map((picture, index) => ["0", String(pts[index]), String(pts[index]),
          String(durations[index]), "8", `0x${picture[1].toLowerCase()}`]));
      }
      const frames = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
      assert.equal(frames.length, 3);
      for (const [index, line] of frames.entries()) {
        assert.ok(line.includes(`pts:${pts[index]} pts_time:${pts[index]! / 1000} `), line);
        assert.ok(line.includes(`duration:${durations[index]} duration_time:${durations[index]! / 1000} `), line);
        assert.ok(line.includes(`iskey:${selected[index]![2]} `), line);
        assert.ok(line.includes(`checksum:${selected[index]![1]} `), line);
      }
      assert.deepEqual(volume.readFileSync("/in.mp4"), input);
    });
  }
}
