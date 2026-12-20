import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7 accepts signed durations. Both negative times select the first frame
// at PTS 0, so their pixels and packets match the ordinary start=0 control.
for (const start of ["start=-1:time=-0.1", "start=-1:time=-1", "start=-1:time=-100ms",
  "start=-1:time=0", "start=0"]) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`loop ${start} replays the complete bounded buffer as ${format}`, async () => {
      const input = Buffer.from([20, 70, 120].flatMap(value => Array(4).fill(value)));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 16,
        maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 8
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", "gray",
          "-s", "2x2", "-r", "3", "-i", "/in", "-vf", `loop=loop=1:size=9:${start}`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      if (format === "rawvideo") {
        assert.deepEqual(volume.readFileSync("/out"), Buffer.concat([input, input]));
      } else {
        const lines = volume.readFileSync("/out").toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/3"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
          line.split(",").map(value => value.trim())),
        ["0x00c80050", "0x02bc0118", "0x04b001e0", "0x00c80050", "0x02bc0118", "0x04b001e0"].map(
          (checksum, index) => ["0", String(index), String(index), "1", "4", checksum]));
      }
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
