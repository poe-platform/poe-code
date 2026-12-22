import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/rawvideo-yuvj422p-input.json.gz", import.meta.url))).toString()) as {
  cases: { size: string; input: string; output: string }[];
};

for (const { size, input, output } of fixture.cases) {
  it(`matches recorded FFmpeg 7.0.2 YUVJ422P input at ${size} through null to RGB24`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuvj422p",
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", "null", "-fps_mode", "passthrough",
        "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(output, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), Buffer.from(input, "hex"));
  });
}

for (const limits of [{ maxInputBytes: 511 }, { maxOutputBytes: 767 }, { maxFrames: 3 }]) {
  it(`preserves the destination when YUVJ422P exceeds ${Object.keys(limits)[0]}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.cases[0]!.input, "hex"), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuvj422p",
        "-video_size", "8x8", "-i", "/in", "-vf", "null", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

// Odd width requires two chroma samples on each of three rows, with no vertical subsampling.
const input = Buffer.from([0, 16, 235, 255, 128, 64, 32, 96, 192,
  128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128]);

it("retains odd-width YUVJ422P planes, range, frame boundaries and timestamps", () => {
  const bytes = Buffer.concat([input, input, input.subarray(0, 5)]);
  const budget = new MediaBudgetTracker({ maxFrames: 2, maxMemoryBytes: 72 });
  const track = parseRawVideo(bytes, "3x3", "yuvj422p", 4, budget).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => sample.size), [21, 21, 5]);
  assert.equal(track.decodedVideoFrames!.length, 2);
  for (const [index, frame] of track.decodedVideoFrames!.entries()) {
    assert.equal(frame.offset, index * 21);
    assert.equal(frame.ptsSeconds, index / 4);
    assert.equal(frame.native!.format, 13);
    assert.equal(frame.native!.fullRange, 1);
    assert.equal(frame.native!.pixels.buffer, bytes.buffer);
    assert.deepEqual(frame.native!.pixels, input);
    assert.deepEqual(frame.data, Uint8Array.from([...input.subarray(0, 9)].flatMap(y => [y, y, y, 255])));
  }
  assert.equal(budget.getStats().peakMemoryBytes, 72);
});

it("samples YUVJ422P chroma pairs independently on every row", () => {
  const bytes = Buffer.from([...Array<number>(9).fill(128),
    128, 255, 0, 128, 128, 128, 128, 128, 128, 128, 255, 0]);
  const frame = parseRawVideo(bytes, "3x3", "yuvj422p", 1, new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames![0]!;
  assert.deepEqual([...frame.data], [
    128, 128, 128, 255, 128, 128, 128, 255, 128, 84, 255, 255,
    128, 172, 0, 255, 128, 172, 0, 255, 128, 128, 128, 255,
    255, 37, 128, 255, 255, 37, 128, 255, 0, 220, 128, 255
  ]);
});

for (const limits of [{ maxFrames: 0 }, { maxSamplesPerTrack: 0 }, { maxPixelsPerFrame: 8 },
  { maxMemoryBytes: 35 }, { maxCpuMs: -1 }]) {
  it(`enforces ${Object.keys(limits)[0]} before decoding YUVJ422P`, () => {
    assert.throws(() => parseRawVideo(input, "3x3", "yuvj422p", 1, new MediaBudgetTracker(limits)),
      { limitName: Object.keys(limits)[0] });
  });
}

it("rejects unsafe YUVJ422P plane sizes before allocating frames", () => {
  assert.throws(() => parseRawVideo(input, "9007199254740991x3", "yuvj422p", 1, new MediaBudgetTracker()),
    { message: "Invalid rawvideo frame size" });
});

it("packetizes YUVJ422P stream copy without allocating decoded frames", () => {
  const budget = new MediaBudgetTracker({ maxFrames: 0, maxMemoryBytes: 0 });
  const track = parseRawVideo(input.subarray(0, 20), "3x3", "yuvj422p", 1, budget, false).tracks[0]!;
  assert.equal(track.decodedVideoFrames!.length, 0);
  assert.deepEqual(track.samples[0]!.data, input.subarray(0, 20));
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
