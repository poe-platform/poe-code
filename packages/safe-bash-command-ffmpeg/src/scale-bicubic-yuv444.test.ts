import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-bicubic-yuv444.json" with { type: "json" };

async function resize(reference: typeof references[number], filter: string, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(reference.input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", `${reference.size}x${reference.size}`, "-framerate", "4", "-i", "/in",
      "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), reference.input);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

// First two frames from matching FFmpeg 7.0.2 recordings; retain native Y, U and V.
for (const reference of references) {
  for (const { filter, expected } of reference.cases) {
    it(`scales ${reference.size}x${reference.size} YUV444P with ${filter}`, async () => {
      const { result, stderr, bytes } = await resize(reference, filter);
      assert.equal(result.exitCode, 0, stderr);
      const pixels = Buffer.from(expected, "hex");
      assert.equal(bytes.length, pixels.length);
      const mismatch = bytes.findIndex((value, index) => value !== pixels[index]);
      assert.equal(mismatch, -1, `byte ${mismatch}: ${bytes[mismatch]} vs ${pixels[mismatch]}`);
    });
  }
}

for (const limits of [{ maxPixelsPerFrame: 80 }, { maxOutputBytes: 575 }, { maxMemoryBytes: 1 }, { maxFrames: 1 }, { maxSamplesPerTrack: 1 }]) {
  it(`native bicubic resize respects ${Object.keys(limits)[0]} and preserves destination`, async () => {
    const reference = references[0]!;
    const { result, bytes, stderr } = await resize(reference, reference.cases[0]!.filter, { limits });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}

for (const filter of ["scale=h=ih:w=12", "scale=h=ih:width=12:flags=bicubic",
  "scale=h=ih:width=12,format=pix_fmts=yuv444p"]) {
  it(`preserves native bicubic samples with ${filter}`, async () => {
    const reference = references[0]!;
    const { result, stderr, bytes } = await resize(reference, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.toString("hex"), reference.cases[0]!.expected);
  });
}
