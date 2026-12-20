import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from("141414144646464678787878", "hex");
const expected = Buffer.concat([input, input]);

// Recorded FFmpeg output: generic software-frame controls preserve pixels and packets.
for (const [options, exitCode, graph = false] of [
  ["", 0],
  [":threads=1", 0],
  [":threads=1:thread_type=slice:extra_hw_frames=1", 0, true],
  [":thread_type=slice", 0],
  [":extra_hw_frames=1", 0],
  [":threads=0:thread_type=none:extra_hw_frames=-1", 0],
  [":threads=2147483647:thread_type=slice+slice:extra_hw_frames=2147483647", 0],
  [":threads=-1", 222],
  [":threads=2147483648", 222],
  [":extra_hw_frames=-2", 222],
  [":extra_hw_frames=2147483648", 222],
  [":thread_type=1.5", 222],
  [":thread_type=4294967296", 222],
  [":threads=", 234],
  [":thread_type=slice+bogus", 234],
  [":extra_hw_frames=oops", 234],
  [":threads=oops:threads=1", 234],
  [":unknown=1", 8]
] as const) {
  for (const format of exitCode === 0 ? ["rawvideo", "framecrc"] : ["rawvideo"]) {
    it(`loop accepts or validates ${options || "ordinary controls"} (${graph ? "graph" : "simple"} ${format})`, async () => {
      const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 16,
        maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 8
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo",
          "-pix_fmt", "gray", "-s", "2x2", "-r", "3", "-i", "/in",
          ...(graph ? ["-filter_complex", `[0:v]loop=loop=1:size=9:start=1${options}[out]`, "-map", "[out]"]
            : ["-vf", `loop=loop=1:size=9:start=1${options}`]),
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, exitCode, stderr);
      assert.deepEqual(volume.readFileSync("/in"), input);
      if (exitCode !== 0) {
        assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
      } else if (format === "rawvideo") {
        assert.deepEqual(volume.readFileSync("/out"), expected);
      } else {
        const lines = volume.readFileSync("/out", "utf8").toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/3"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
          ["0x00c80050", "0x02bc0118", "0x04b001e0", "0x00c80050", "0x02bc0118", "0x04b001e0"]
            .map((checksum, index) => ["0", String(index), String(index), "1", "4", checksum]));
      }
    });
  }
}
