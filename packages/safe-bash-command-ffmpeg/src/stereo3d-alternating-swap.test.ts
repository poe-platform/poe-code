import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 outputs: swap adjacent eyes without moving time slots.
for (const [pixelFormat, input, expected, checksums] of [
  ["rgb24", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", "36414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a75808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e45b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf", [2719159168, 4161539216, 4128383328, 1276779120]],
  ["gbrp", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", "41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d841c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f8b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a9", [3579515776, 727911568, 694755680, 2137135728]]
] as const) {
  for (const [from, to] of [["al", "ar"], ["ar", "al"]]) {
    for (const format of ["rawvideo", "framecrc"]) {
      it(`stereo3d ${from}:${to} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
        const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand({ limits: {
          maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
          maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
        } }), {
          command: "ffmpeg",
          args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
            "-s", "4x4", "-r", "4", "-i", "/in", "-vf",
            (format === "rawvideo" ? `stereo3d=in=${from}:out=${to}` : `stereo3d=${from}:${to}`) + ",showinfo",
            "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(stderr.includes("config in time_base: 1/4, frame_rate: 4/1"), stderr);
        const output = volume.readFileSync("/out") as Buffer;
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.from(expected, "hex"));
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#dimensions 0: 4x4"), output.toString());
          assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
        }
      });
    }
  }
}

for (const [filter, error] of [["null", ""], ["stereo3d=al:ar", "maxMemoryBytes"]]) {
  it(`${filter} accounts for frame headers within a 1000-byte memory limit`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3 * 4), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: 1000 } }), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
        "-i", "/in", "-vf", filter!, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    }
  });
}

it("cancels before swapping alternating eyes without replacing output", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3 * 4), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel eye swap");
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    args: ["-y", "-v", "info", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
      "-i", "/in", "-vf", "showinfo,stereo3d=al:ar", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) {
      if (new TextDecoder().decode(bytes).includes("[showinfo] n:3")) controller.abort(reason);
    } }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
