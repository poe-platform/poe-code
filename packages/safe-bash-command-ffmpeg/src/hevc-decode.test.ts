import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { decodeHevcSamples } from "./hevc-decode.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: testsrc2=size=16x16:rate=3:duration=1, libx265,
// -x265-params pools=none:frame-threads=1:log-level=error -pix_fmt yuv420p.
const input = readFileSync(new URL("./fixtures/hevc-decode.mp4", import.meta.url));
const expected = readFileSync(new URL("./fixtures/hevc-decode.rgb", import.meta.url));

for (const count of [undefined, 1, 0]) it(`decodes HEVC pixels respecting frame demand ${count ?? "all"}`, async () => {
  const volume = Volume.fromJSON({ "/in.mp4": input });
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-i", "/in.mp4", ...(count === undefined ? [] : ["-frames:v", String(count)]), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.concat(stdout).length, (count ?? 3) * 768);
  assert.deepEqual(Buffer.concat(stdout), expected.subarray(0, (count ?? 3) * 768));
});

it("retains HEVC media timestamps and sample metadata in presentation order", () => {
  const track = parseMp4(input).tracks[0]!;
  const budget = new MediaBudgetTracker({ maxFrames: 3 });
  const frames = [...decodeHevcSamples(track, 16, 16, track.timescale, budget)];
  assert.deepEqual(frames.map(frame => [frame.ptsSeconds, frame.durationSeconds, frame.keyframe, frame.offset]),
    [...track.samples].sort((a, b) => a.pts - b.pts)
      .map(sample => [sample.pts / track.timescale, sample.duration / track.timescale, sample.isKeyframe, sample.offset]));
  assert.equal(budget.getStats().currentMemoryBytes, frames.reduce((sum, frame) => sum + frame.data.length + frame.native!.pixels.length, 0));
});

it("cancels HEVC decoding before input and between delayed output frames", () => {
  const track = parseMp4(input).tracks[0]!;
  for (const beforeInput of [true, false]) {
    const controller = new AbortController();
    const reason = new Error("stop HEVC");
    const budget = new MediaBudgetTracker();
    const frames = decodeHevcSamples(track, 16, 16, track.timescale, budget, controller.signal);
    let retained = 0;
    if (!beforeInput) {
      const frame = frames.next().value!;
      retained = frame.data.length + frame.native!.pixels.length;
    }
    controller.abort(reason);
    assert.throws(() => frames.next(), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
  }
});

it("rejects HEVC decoding above memory and frame budgets", () => {
  const track = parseMp4(input).tracks[0]!;
  for (const limits of [{ maxMemoryBytes: 1024 }, { maxFrames: 0 }, { maxPixelsPerFrame: 255 }]) {
    const budget = new MediaBudgetTracker(limits);
    assert.throws(() => [...decodeHevcSamples(track, 16, 16, track.timescale, budget)], /Resource limit/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("releases an undelivered HEVC picture when RGB conversion exceeds memory", () => {
  const track = parseMp4(input).tracks[0]!;
  const limits = { maxMemoryBytes: Infinity };
  const budget = new MediaBudgetTracker(limits);
  const recordFrame = budget.recordFrame.bind(budget);
  budget.recordFrame = (width, height) => {
    recordFrame(width, height);
    // Admit the decoded RGBA and YUV420 planes, but no conversion scratch.
    limits.maxMemoryBytes = budget.getStats().currentMemoryBytes + width * height * 5.5;
  };
  assert.throws(() => [...decodeHevcSamples(track, 16, 16, track.timescale, budget)], /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
