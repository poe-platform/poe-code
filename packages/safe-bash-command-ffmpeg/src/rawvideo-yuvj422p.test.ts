import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { serializeRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./rawvideo-yuvj422p.fixture.json" with { type: "json" };

async function run(fixture: typeof reference.cases[number],
  limits: ConstructorParameters<typeof MediaBudgetTracker>[0] = {}) {
  const input = Buffer.from(fixture.input, "base64");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", fixture.size,
      "-framerate", "4", "-i", "/in", "-vf", "null", "-fps_mode", "passthrough",
      "-pix_fmt", "yuvj422p", "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const fixture of reference.cases) {
  it(`matches recorded full-range YUV422 planes: ${fixture.name}`, async () => {
    const expected = Buffer.from(fixture.expected, "base64");
    const result = await run(fixture, { maxOutputBytes: expected.length });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, expected);
  });
}

for (const limits of [{ maxFrames: 3 }, { maxPixelsPerFrame: 63 }, { maxOutputBytes: 511 },
  { maxMemoryBytes: 1 }]) {
  it(`preserves the destination on ${Object.keys(limits)[0]} failure`, async () => {
    const result = await run(reference.cases[0]!, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("accounts for odd-width planes and concatenation before allocation", async () => {
  const track: MediaTrack = { id: 1, type: "video", handlerType: "vide", language: "und", enabled: true,
    timescale: 4, duration: 1, codecDescriptions: [], samples: [], decodedVideoFrames: [
      { width: 3, height: 3, data: new Uint8Array(36), ptsSeconds: 0, durationSeconds: 0.25, keyframe: true }
    ] };
  // Nine luma bytes and two six-byte chroma planes, plus final concatenation.
  for (const output of [true, false]) {
    await assert.rejects(serializeRawVideo(track, undefined, "yuvj422p",
      new MediaBudgetTracker({ maxMemoryBytes: 41 }), undefined, true, output), { limitName: "maxMemoryBytes" });
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 42 });
    assert.equal((await serializeRawVideo(track, undefined, "yuvj422p", budget, undefined, true, output)).length, 21);
    assert.equal(budget.getStats().peakMemoryBytes, 42);
  }
});
