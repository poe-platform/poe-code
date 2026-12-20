import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { lutyuv } from "./lutyuv.js";
import { parseRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) input and RGB24 output.
const input = Buffer.from("000f101180eaf0fffff0ea8011100f00101180eaf0ff000f", "hex");

for (const [format, bytes, size, expected] of [
  ["yuvj444p", input, "4x2", "0024e10038d51000cca60011ff5600ffb6243dff2861ff1c"],
  ["yuvj444p", Buffer.from([0, 16, 235, 255, ...Array(8).fill(128)]), "4x1", "000000101010ebebebffffff"],
  ["yuv444p", Buffer.from([0, 16, 235, 255, ...Array(8).fill(128)]), "4x1", "000000000000ffffffffffff"]
] as const) {
  it(`decodes ${format} ${size} through null to RGB24 with its original range`, async () => {
    const volume = Volume.fromJSON({ "/in": bytes });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "1", "-i", "/in", "-vf", "null",
        "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected);
    assert.deepEqual(volume.readFileSync("/in"), bytes);
  });
}

it("retains three full-size native planes and full-range metadata for downstream filters", () => {
  const bytes = Buffer.concat([input, input, input.subarray(0, 5)]);
  const budget = new MediaBudgetTracker({ maxFrames: 2, maxMemoryBytes: 64 });
  const track = parseRawVideo(bytes, "4x2", "yuvj444p", 2, budget).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => sample.size), [24, 24, 5]);
  assert.equal(track.decodedVideoFrames!.length, 2);
  for (const [index, frame] of track.decodedVideoFrames!.entries()) {
    assert.equal(frame.ptsSeconds, index / 2);
    assert.equal(frame.native!.format, 14);
    assert.equal(frame.native!.fullRange, 1);
    assert.equal(frame.native!.colorspace, 5);
    assert.equal(frame.native!.rgba, frame.data);
    assert.equal(frame.native!.pixels.buffer, bytes.buffer);
    assert.deepEqual(frame.native!.pixels, input);
  }
  assert.equal(budget.getStats().peakMemoryBytes, 64);
});

for (const limits of [{ maxFrames: 0 }, { maxSamplesPerTrack: 0 }, { maxPixelsPerFrame: 7 },
  { maxMemoryBytes: 31 }, { maxCpuMs: -1 }]) {
  it(`enforces ${Object.keys(limits)[0]} before decoding YUVJ444P`, () => {
    assert.throws(() => parseRawVideo(input, "4x2", "yuvj444p", 1, new MediaBudgetTracker(limits)),
      { limitName: Object.keys(limits)[0] });
  });
}

it("keeps full-range extrema through the default native YUV lookup table", async () => {
  const budget = new MediaBudgetTracker();
  const track = parseRawVideo(input, "4x2", "yuvj444p", 1, budget).tracks[0]!;
  const [frame] = await lutyuv([...track.decodedVideoFrames!], "", budget);
  assert.deepEqual(frame!.native!.pixels, new Uint8Array(input));
  assert.equal(frame!.native!.format, 14);
  assert.equal(frame!.native!.fullRange, 1);
});
