import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo, serializeRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/rawvideo-float-packed.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, identical with scalar, single-thread and 16-thread
// conversion. RGB48 and RGBA64 have the same color words; alpha is out of scope.
async function run(reference: typeof references[number], format: string, maxOutputBytes?: number) {
  const input = inflateSync(Buffer.from(reference.input, "base64"));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", reference.format,
      "-video_size", reference.size, "-framerate", "4", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const format of ["rgb48le", "rgb48be", "rgba64le", "rgba64be"]) {
  const stride = format.startsWith("rgba") ? 8 : 6;
  for (const reference of references) {
    it(`converts ${reference.format} ${reference.size} ${reference.pattern} colors to ${format}`, async () => {
      const expected = inflateSync(Buffer.from(reference.colors, "base64"));
      const result = await run(reference, format);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, expected.length / 6 * stride);
      for (let pixel = 0; pixel < expected.length / 6; pixel++) {
        for (let channel = 0; channel < 3; channel++) {
          const offset = pixel * stride + channel * 2;
          const actual = format.endsWith("le") ? result.output.readUInt16LE(offset) : result.output.readUInt16BE(offset);
          assert.equal(actual, expected.readUInt16LE(pixel * 6 + channel * 2), `pixel ${pixel}, channel ${channel}`);
        }
      }
    });
  }

  it(`admits complete float-to-${format} output before replacing the destination`, async () => {
    const result = await run(references[0]!, format, 128 * stride - 1);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("ignores retained float colors after the RGBA frame changes", async () => {
  const reference = references[0]!;
  const budget = new MediaBudgetTracker();
  const track = parseRawVideo(inflateSync(Buffer.from(reference.input, "base64")), reference.size,
    reference.format, 4, budget, true, 1).tracks[0]!;
  const frame = { ...track.decodedVideoFrames![0]!, data: Buffer.from("ff0000ff".repeat(64), "hex") };
  const actual = await serializeRawVideo({ ...track, decodedVideoFrames: [frame] }, undefined, "rgb48le", budget);
  delete frame.native;
  const expected = await serializeRawVideo({ ...track, decodedVideoFrames: [frame] },
    undefined, "rgb48le", new MediaBudgetTracker());
  assert.deepEqual(actual, expected);
});

it("checks CPU while converting a retained float frame", async () => {
  const budget = new MediaBudgetTracker();
  const track = parseRawVideo(new Uint8Array(65 * 65 * 12), "65x65", "gbrpf32le", 4, budget).tracks[0]!;
  let checks = 0;
  budget.checkCpu = () => {
    // Frame admission, first pixel, then the next 4096-pixel block.
    if (++checks === 3) throw new Error("CPU limit");
  };
  await assert.rejects(serializeRawVideo(track, undefined, "rgb48le", budget), /CPU limit/);
});
