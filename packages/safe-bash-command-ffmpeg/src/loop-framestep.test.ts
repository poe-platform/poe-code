import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 5.1.4: framestep halves the rate while loop replays the first two frames.
for (const count of [1, 3, 7]) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`stops infinite loop through framestep at ${count} ${format} frames`, async () => {
      const input = Buffer.from([20, 40, 60].flatMap(value => [value, value, value, value]));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 64,
        maxPixelsPerFrame: 16, maxInputBytes: 1024, maxDurationSeconds: 8,
        maxOutputBytes: format === "rawvideo" ? count * 4 : 2048
      } }), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
          "-framerate", "4", "-i", "/in", "-vf", "loop=loop=-1:size=2:start=1,framestep=2",
          "-frames:v", String(count), "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", format, "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      if (format === "rawvideo") {
        assert.deepEqual(volume.readFileSync("/out"), Buffer.alloc(count * 4, 20));
      } else {
        const lines = volume.readFileSync("/out", "utf8").toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/2"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
          Array.from({ length: count }, (_, index) => ["0", String(index), String(index), "1", "4", "0x00c80050"]));
      }
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

for (const [filter, options, maxSamplesPerTrack, expected] of [
  ["framestep=2", ["-frames:v", "7"], 13, Array(7).fill(20)],
  ["framestep=2", ["-frames:v", "7"], 12, "maxSamplesPerTrack"],
  ["framestep=2147483647", ["-frames:v", "2"], 12, "maxSamplesPerTrack"],
  ["framestep=2", [], 13, "finite output"],
  ["framestep=2,framestep=2", ["-frames:v", "3"], 9, [20, 20, 20]],
  ["framestep=2:enable=0", ["-frames:v", "3"], 3, [20, 40, 20]],
  ["framestep=2,trim=end_frame=3", [], 7, [20, 20, 20]],
  ["framestep=2", ["-t", "1"], 5, [20, 20]]
] as const) {
  it(`keeps graph replay bounded through ${filter} ${options.join(" ")} with ${maxSamplesPerTrack} samples`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from([20, 40, 60].flatMap(value => [value, value, value, value])), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxSamplesPerTrack } }), {
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
        "-framerate", "4", "-i", "/in", "-filter_complex", `[0:v]loop=-1:2:1,${filter}[out]`, "-map", "[out]",
        ...options, "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (typeof expected === "string") {
      assert.notEqual(result.exitCode, 0, stderr);
      assert.ok(stderr.includes(expected), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expected.flatMap(value => [value, value, value, value])));
    }
  });
}

it("honors cancellation while framestep pulls loop frames", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(12, 20), "/out": "KEEP" });
  const controller = new AbortController();
  let stderr = "";
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
      "-framerate", "4", "-i", "/in", "-vf", "loop=-1:2:1,metadata=add:key=test:value=1,metadata=print,framestep=2",
      "-frames:v", "7", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) {
      const text = new TextDecoder().decode(bytes);
      stderr += text;
      if (text.includes("frame:0")) controller.abort(new Error("cancel loop replay"));
    } }
  }, volume), error => error === controller.signal.reason);
  assert.ok(controller.signal.aborted, stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
