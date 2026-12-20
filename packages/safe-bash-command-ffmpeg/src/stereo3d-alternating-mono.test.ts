import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 alternating-frame mono outputs, checked against n7.0.2.
for (const [pixelFormat, input, eyes] of [
  ["rgb24", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", [["111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a755b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf", [4161539216, 1276779120]], ["36414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", [2719159168, 4128383328]]]],
  ["gbrp", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", [["1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a9", [727911568, 2137135728]], ["41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d848b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", [3579515776, 694755680]]]]
] as const) {
  for (const order of ["al", "ar"]) {
    for (const [eyeIndex, eye] of ["ml", "mr"].entries()) {
      for (const format of ["rawvideo", "framecrc"]) {
        it(`stereo3d ${order}:${eye} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
          const [expected, checksums] = eyes[order === "al" ? eyeIndex : 1 - eyeIndex]!;
          const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand({ limits: {
            maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
            maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
          } }), {
            args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
              "-s", "4x4", "-r", "4", "-i", "/in", "-vf",
              format === "rawvideo" ? `stereo3d=in=${order}:out=${eye},showinfo=0` : `stereo3d=${order}:${eye},showinfo=0`,
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
            command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
          assert.ok(stderr.includes("config in time_base: 1/2, frame_rate: 2/1"), stderr);
          const output = volume.readFileSync("/out") as Buffer;
          if (format === "rawvideo") {
            assert.deepEqual(output, Buffer.from(expected, "hex"));
          } else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#dimensions 0: 4x4"), output.toString());
            assert.ok(lines.includes("#tb 0: 1/2"), output.toString());
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
              checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
          }
        });
      }
    }
  }
}

for (const [memory, filter, succeeds] of [[700, "null", true], [700, "stereo3d=al:ml", false], [65536, "stereo3d=al:ml", true]] as const) {
  it(`bounds ${filter} with ${memory} bytes of media memory`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3 * 4, 7), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
        "-r", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, succeeds ? 0 : 1, stderr);
    if (!succeeds) {
      assert.ok(stderr.includes("maxMemoryBytes"), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    } else {
      assert.deepEqual(volume.readFileSync("/out"), Buffer.alloc(4 * 4 * 3 * (filter === "null" ? 4 : 2), 7));
    }
  });
}

it("cancels alternating-frame selection before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3 * 4), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel alternating-frame selection");
  let selected = false;
  const allocateMemory = MediaBudgetTracker.prototype.allocateMemory;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    allocateMemory.call(this, bytes);
    if (bytes === 128) { selected = true; controller.abort(reason); }
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "4", "-i", "/in", "-vf", "stereo3d=ar:mr", "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.ok(selected);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
