import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./stereo3d-identity.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 pixels and packets; alias and identity semantics match n7.0.2.
for (const { pixelFormat, input, checksums, eyes } of reference) {
  for (const [from, to, sar] of [
    ["sbsl", "sbsl", "1/1"], ["al", "al", "1/1"], ["ab2l", "ab2l", "2/2"], ["irl", "irl", "1/1"],
    ["tbl", "abl", "1/1"], ["tbr", "abr", "1/1"], ["tb2l", "ab2l", "2/2"], ["tb2r", "ab2r", "2/2"],
    ["sbsl", "ml", "1/1"], ["sbsl", "mr", "1/1"]
  ]) {
    for (const format of ["rawvideo", "framecrc"]) {
      it(`stereo3d ${from}:${to} preserves ${pixelFormat} pixels, timing and SAR in ${format}`, async () => {
        const eye = to === "ml" ? eyes[0] : to === "mr" ? eyes[1] : undefined;
        const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand({ limits: {
          maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
          maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
        } }), {
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
            "-s", "4x4", "-r", "4", "-i", "/in", "-vf", "setsar=1," +
            (format === "rawvideo" ? `stereo3d=in=${from}:out=${to}` : `stereo3d=${from}:${to}`) + ",showinfo",
            "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(stderr.includes("config in time_base: 1/4, frame_rate: 4/1"), stderr);
        for (let frame = 0; frame < 3; frame++) {
          assert.ok(stderr.includes(`n:${frame} pts:${frame} pts_time:${frame / 4} duration:1 duration_time:0.25`), stderr);
        }
        const output = volume.readFileSync("/out") as Buffer;
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.from(eye?.hex ?? input, "hex"));
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes(`#dimensions 0: ${eye ? 2 : 4}x4`), output.toString());
          assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
          assert.ok(lines.includes(`#sar 0: ${sar}`), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            (eye?.checksums ?? checksums).map((checksum, index) => [0, index, index, 1, eye ? 24 : 48, checksum]));
        }
      });
    }
  }
}

for (const [filter, width, height, memory, error] of [
  ["stereo3d=sbsl:sbsl", 4, 4, 240, ""],
  ["stereo3d=al:al", 3, 3, 65536, ""],
  ["stereo3d=invalid:invalid", 4, 4, 65536, "stereo3d:"],
  ["stereo3d=-1:-1", 4, 4, 65536, "stereo3d:"],
  ["stereo3d=33:33", 4, 4, 65536, "stereo3d:"],
  ["stereo3d=ml:ml", 4, 4, 65536, "stereo3d:"],
  ["stereo3d=sbsl:sbsl", 3, 4, 65536, "width must be even"],
  ["stereo3d=tb2l:ab2l", 4, 3, 65536, "height must be even"],
  ["stereo3d=al:al", 4, 4, 100, "maxMemoryBytes"]
] as const) {
  it(`${filter} with ${width}x${height} and memory ${memory}: ${error || "forwards without copying"}`, async () => {
    const input = Buffer.alloc(width * height * 3, 7);
    const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`,
        "-r", "4", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    } else {
      assert.deepEqual(volume.readFileSync("/out"), input);
    }
  });
}

it("cancels before forwarding identical alternating frames without replacing output", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.from(reference[0]!.input, "hex"), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel stereo identity");
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    args: ["-y", "-v", "info", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
      "-i", "/in", "-vf", "showinfo,stereo3d=al:al", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) {
      if (new TextDecoder().decode(bytes).includes("[showinfo] n:2")) controller.abort(reason);
    } }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
