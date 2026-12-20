import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 results, also checked against n7.0.2: both row
// orders select even rows for ml and odd rows for mr, unlike column input.
for (const [pixelFormat, input, eyes] of [
  ["rgb24", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75404b5647525d4e596455606b535e695a6570616c7768737e66717c6d7883747f8a7b869179848f808b9687929d8e99a4", [["111c2718232e1f2a3526313c37424d3e495445505b4c5762404b5647525d4e596455606b66717c6d7883747f8a7b8691", [898368868, 1822427596]], ["242f3a2b3641323d4839444f4a5560515c6758636e5f6a75535e695a6570616c7768737e79848f808b9687929d8e99a4", [1271924524, 2195983252]]]],
  ["gbrp", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f4b5259605e656c7371787f86848b9299565d646b6970777e7c838a918f969da440474e55535a6168666d747b7980878e", [["1c232a3142495057272e353c4d545b6211181f26373e454c4b52596071787f86565d646b7c838a9140474e55666d747b", [1103103332, 2027162060]], ["2f363d44555c636a3a41484f60676e75242b32394a51585f5e656c73848b92996970777e8f969da4535a61687980878e", [1476658988, 2400717716]]]]
] as const) {
  for (const order of ["irl", "irr"]) {
    for (const [eyeIndex, eye] of ["ml", "mr"].entries()) {
      for (const format of ["rawvideo", "framecrc"]) {
        it(`stereo3d ${order}:${eye} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
          const [expected, checksums] = eyes[eyeIndex]!;
          const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand({ limits: {
            maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
            maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
          } }), {
            args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
              "-s", "4x4", "-r", "5", "-i", "/in", "-vf",
              format === "rawvideo" ? `stereo3d=in=${order}:out=${eye}` : `stereo3d=${order}:${eye}`,
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
            command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
          const output = volume.readFileSync("/out") as Buffer;
          if (format === "rawvideo") {
            assert.deepEqual(output, Buffer.from(expected, "hex"));
          } else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#dimensions 0: 4x2"), output.toString());
            assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
              checksums.map((checksum, index) => [0, index, index, 1, 24, checksum]));
          }
        });
      }
    }
  }
}

for (const [width, height, memory, filter, error] of [
  [3, 4, 65536, "stereo3d=irr:mr", ""],
  [4, 3, 65536, "stereo3d=irl:ml", "input height must be even"],
  [4, 4, 65536, "stereo3d=irl:abl", "supported conversions"],
  [4, 4, 240, "null", ""],
  [4, 4, 240, "stereo3d=irl:ml", "maxMemoryBytes"]
] as const) {
  it(`${filter} with ${width}x${height} and memory ${memory}: ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * height * 3, 7), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`,
        "-r", "5", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    } else {
      assert.deepEqual(volume.readFileSync("/out"), Buffer.alloc(width * height * 3 / (filter === "null" ? 1 : 2), 7));
    }
  });
}

it("cancels row extraction before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel row extraction");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 4 && height === 2) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "5", "-i", "/in", "-vf", "stereo3d=irr:mr", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
