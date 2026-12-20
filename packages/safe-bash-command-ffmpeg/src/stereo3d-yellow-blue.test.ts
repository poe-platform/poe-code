import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 recordings: four 4x4 frames become four 2x4 yellow-blue color anaglyphs at 4 fps.
for (const [pixelFormat, order, input, expected, checksums] of [
  ["rgb24", "aybc", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", "1f2a2726312e323d3a39444145504d4c57545863605f6a67444f4c4b565357625f5e69666a7572717c797d8885848f8c697471707b787c8784838e8b8f9a9796a19ea2adaaa9b4b18e999695a09da1aca9a8b3b0b4bfbcbbc6c3c7d2cfced9d6", [1126565504, 1854015992, 2581466480, 3308916968]],
  ["gbrp", "aybc", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", "2a313d445057636a272e3a414d5460671f263239454c585f4f566269757c888f4c535f667279858c444b575e6a717d84747b878e9aa1adb47178848b979eaab169707c838f96a2a999a0acb3bfc6d2d9969da9b0bcc3cfd68e95a1a8b4bbc7ce", [1331824256, 2059274744, 2786725232, 3514175720]]
] as const) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`stereo3d sbsl:${order} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
        maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
          "-s", "4x4", "-r", "4", "-i", "/in", "-vf",
          format === "rawvideo" ? `setsar=1,stereo3d=in=sbsl:out=${order}` : `setsar=1,stereo3d=sbsl:${order}`,
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from(expected, "hex"));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#dimensions 0: 2x4"), output.toString());
        assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
        assert.ok(lines.includes("#sar 0: 1/1"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
          checksums.map((checksum, index) => [0, index, index, 1, 24, checksum]));
      }
    });
  }
}

for (const [width, memory, filter, error] of [
  [4, 240, "null", ""],
  [4, 240, "stereo3d=sbsl:aybc", "maxMemoryBytes"],
  [3, 65536, "stereo3d=sbsl:aybc", "input width must be even"]
] as const) {
  it(`${filter} with width ${width} and memory ${memory} ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * 4 * 3), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x4`,
        "-r", "4", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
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

it("cancels yellow-blue color anaglyph conversion before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel yellow-blue color anaglyph conversion");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 2 && height === 4) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "4", "-i", "/in", "-vf", "stereo3d=sbsl:aybc", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
