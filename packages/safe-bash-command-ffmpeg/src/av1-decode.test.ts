import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMkv, serializeMkv, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { decodeAv1Samples } from "./av1-decode.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: three distinct 16x16 AV1 pictures at 3 fps, decoded to RGB24.
const input = readFileSync(new URL("./fixtures/av1-decode.mkv", import.meta.url));
const pixels = readFileSync(new URL("./fixtures/av1-decode.rgb", import.meta.url));

async function run(args: string[], bytes = input, limits?: MediaResourceLimits, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.webm": bytes });
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-v", "error", "-i", "/in.webm", "-map", "0:v:0", ...args],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in.webm"), bytes);
  return { result, stderr, volume, stdout: Buffer.concat(stdout) };
}

for (const count of [0, 1, 3]) {
  it(`decodes ${count} AV1 pictures to recorded RGB pixels`, async () => {
    const { result, stderr, volume } = await run([
      ...(count < 3 ? ["-frames:v", String(count)] : []), "-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"
    ]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out.raw"), pixels.subarray(0, count * 768));
  });

  if (count > 0) it(`preserves ${count} copied AV1 packets and timestamps`, async () => {
    const { result, stderr, volume } = await run([
      ...(count === 1 ? ["-frames:v", "1"] : []), "-c", "copy", "-f", "matroska", "/out.webm"
    ]);
    assert.equal(result.exitCode, 0, stderr);
    const source = parseMkv(input).tracks[0]!;
    const output = parseMkv(volume.readFileSync("/out.webm") as Buffer).tracks[0]!;
    assert.equal(output.codecDescriptions[0]!.codecName, "av1");
    assert.deepEqual(output.samples.map(s => [s.data, s.pts / output.timescale, s.duration / output.timescale]),
      source.samples.slice(0, count).map(s => [s.data, s.pts / source.timescale, s.duration / source.timescale]));
  });
}

it("decodes all three AV1 frames to RGB24 on stdout", async () => {
  const { result, stderr, stdout } = await run(["-pix_fmt", "rgb24", "-f", "rawvideo", "-"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout.length, 2304);
  assert.deepEqual(stdout, pixels);
});

it("stops AV1 decoding after the requested picture before a corrupt second packet", async () => {
  const source = parseMkv(input);
  const track = source.tracks[0]!;
  const bytes = Buffer.from(serializeMkv({ ...source, tracks: [{ ...track,
    samples: [track.samples[0]!, { ...track.samples[1]!, data: Uint8Array.of(255) }]
  }] }));
  const first = await run(["-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"], bytes);
  assert.equal(first.result.exitCode, 0, first.stderr);
  assert.deepEqual(first.volume.readFileSync("/out.raw"), pixels.subarray(0, 768));
  const full = await run(["-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"], bytes);
  assert.equal(full.result.exitCode, 1);
  assert.match(full.stderr, /AV1/);
  assert.equal(full.volume.existsSync("/out.raw"), false);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 1 }, { maxFrames: 1 }, { maxPixelsPerFrame: 255 }]) {
  it(`denies AV1 decoding at ${JSON.stringify(limits)} without publishing output`, async () => {
    const { result, stderr, volume } = await run(["-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"], input, limits);
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.existsSync("/out.raw"), false);
  });
}

it("honors cancelled AV1 decoding", async () => {
  const reason = new Error("stop AV1 decode");
  await assert.rejects(run(["-f", "rawvideo", "/out.raw"], input, undefined, AbortSignal.abort(reason)), error => error === reason);
});

it("preserves AV1 presentation timing and sample metadata", () => {
  const track = parseMkv(input).tracks[0]!;
  const budget = new MediaBudgetTracker({ maxFrames: 3 });
  const frames = [...decodeAv1Samples(track, budget)];
  assert.deepEqual(frames.map(frame => [frame.ptsSeconds, frame.durationSeconds, frame.keyframe, frame.offset]),
    track.samples.map(sample => [sample.pts / track.timescale, sample.duration / track.timescale, sample.isKeyframe, sample.offset]));
  assert.equal(budget.getStats().currentMemoryBytes,
    frames.reduce((sum, frame) => sum + frame.data.length + frame.native!.pixels.length, 0));
});

it("releases AV1 scratch when cancelled between output pictures", () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  const frames = decodeAv1Samples(parseMkv(input).tracks[0]!, budget, controller.signal);
  const frame = frames.next().value!;
  const retained = frame.data.length + frame.native!.pixels.length;
  assert.ok(budget.getStats().currentMemoryBytes > retained);
  const reason = new Error("cancel AV1 between pictures");
  controller.abort(reason);
  assert.throws(() => frames.next(), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
});

it("releases the undelivered AV1 picture when RGB conversion exceeds memory", () => {
  const track = parseMkv(input).tracks[0]!;
  const measured = new MediaBudgetTracker();
  const frames = decodeAv1Samples(track, measured);
  frames.next();
  frames.return(undefined);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: measured.getStats().peakMemoryBytes - 1 });
  assert.throws(() => decodeAv1Samples(track, budget).next(), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
