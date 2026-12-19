import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import reference from "./stereo3d-reference.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";

for (const [filter, eye] of [
  ["stereo3d=sbsl:ml", "left"],
  ["stereo3d=sbsl:mr", "right"],
  ["stereo3d=in=sbsl:out=ml", "left"],
  ["stereo3d=out=mr", "right"],
  ["stereo3d=sbsl:mr:extra", null],
  ["stereo3d=in=sbsl:mr", null],
  ["stereo3d=sbsl:out=mr:unknown=1", null],
  ["stereo3d=abl:mr", null],
  ["stereo3d=sbsl:invalid", null],
  ["stereo3d", null],
] as const) {
  it(`${filter} ${eye ? "matches native eye pixels and timing" : "fails without replacing output"}`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(reference["packed.mp4"], "base64") });
    volume.writeFileSync("/out.mp4", "keep");
    const before = volume.toJSON();
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-v", "error", "-i", "/in.mp4", "-vf", filter, "-c:v", "libx264", "/out.mp4"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    if (eye === null) {
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /stereo3d:/);
      assert.deepEqual(volume.toJSON(), before);
      return;
    }
    assert.equal(result.exitCode, 0, stderr);
    const actual = parseMp4(volume.readFileSync("/out.mp4") as Buffer, { decodeFrames: true }).tracks[0]!;
    const expected = parseMp4(Buffer.from(reference[`native-${eye}.mp4`], "base64"), { decodeFrames: true }).tracks[0]!;
    assert.equal(actual.width, 16);
    assert.equal(actual.height, 16);
    assert.equal(actual.samples.length, 3);
    assert.deepEqual(actual.samples.map(sample => sample.duration / actual.timescale), [0.5, 0.5, 0.5]);
    assert.deepEqual(actual.decodedVideoFrames!.map(frame => frame.data), expected.decodedVideoFrames!.map(frame => frame.data));
    assert.deepEqual(actual.decodedVideoFrames!.map(frame => frame.ptsSeconds), [0, 0.5, 1]);
  });
}

for (const [width, height, format] of [[16, 16, "yuv444p"], [32, 24, "yuv444p"], [4, 2, "rgb24"]] as const) {
  for (const eye of ["ml", "mr"]) {
    it(`stereo3d sbsl:${eye} preserves four ${width}x${height} ${format} frames`, async () => {
      // Recorded FFmpeg 5.1.4 inputs: distinct samples in every plane, row and frame.
      const input = Buffer.alloc(width * height * 3 * 4);
      const expected = Buffer.alloc(input.length / 2);
      const outputWidth = width / 2;
      const left = eye === "ml" ? 0 : outputWidth;
      for (let frame = 0; frame < 4; frame++) {
        for (let plane = 0; plane < 3; plane++) {
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const sample = (frame * 7 + plane * 61 + y * 33 + x * 17) % 256;
              const offset = format === "yuv444p"
                ? ((frame * 3 + plane) * height + y) * width + x
                : ((frame * height + y) * width + x) * 3 + plane;
              input[offset] = sample;
              if (x >= left && x < left + outputWidth) {
                const outputOffset = format === "yuv444p"
                  ? ((frame * 3 + plane) * height + y) * outputWidth + x - left
                  : ((frame * height + y) * outputWidth + x - left) * 3 + plane;
                expected[outputOffset] = sample;
              }
            }
          }
        }
      }
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
          "-vf", `stereo3d=sbsl:${eye}`, "-fps_mode", "passthrough",
          "-pix_fmt", format, "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const actual = volume.readFileSync("/out") as Buffer;
      assert.equal(actual.length, outputWidth * height * 3 * 4);
      assert.deepEqual(actual, expected);
    });
  }
}
