import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { serializeRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./rawvideo-yuvj444p.fixture.json" with { type: "json" };

const ramp = Buffer.from(Array.from({ length: 256 }, (_, i) => [i, i, i]).flat());
const rawInput = ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x16"];

async function run(input: Buffer, inputArgs: string[], format = "yuvj444p",
  limits: ConstructorParameters<typeof MediaBudgetTracker>[0] = {}) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", ...inputArgs, "-i", "/in", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

it("writes the complete full-range ramp and neutral chroma without changing limited-range output", async () => {
  for (const format of ["yuvj444p", "yuv444p"]) {
    const result = await run(ramp, rawInput, format, { maxFrames: 1, maxPixelsPerFrame: 256, maxOutputBytes: 768 });
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = format === "yuv444p" ? Buffer.from(reference.limitedRamp, "base64")
      : Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.alloc(512, 128)]);
    assert.deepEqual(result.output, expected);
  }
});

it("matches recorded full-range colored planes", async () => {
  const result = await run(Buffer.from(reference.colorInput, "hex"), [...rawInput.slice(0, -1), "4x2"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), reference.colorExpected);
});

it("decodes JPEG directly to recorded full-range planar rawvideo", async () => {
  const result = await run(Buffer.from(reference.jpeg, "base64"), []);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from(reference.jpegExpected, "base64"));
});

for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 255 }, { maxOutputBytes: 767 },
  { maxMemoryBytes: 1 }]) {
  it(`retains output on ${Object.keys(limits)[0]} failure`, async () => {
    const result = await run(ramp, rawInput, "yuvj444p", limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("accounts for both the planar frame and concatenated output before allocation", async () => {
  const data = new Uint8Array(16 * 16 * 4);
  const track: MediaTrack = { id: 1, type: "video", handlerType: "vide", language: "und", enabled: true, timescale: 25, duration: 1,
    codecDescriptions: [], samples: [], decodedVideoFrames: [
      { width: 16, height: 16, data, ptsSeconds: 0, durationSeconds: 1 / 25, keyframe: true }
    ] };
  await assert.rejects(serializeRawVideo(track, undefined, "yuvj444p", new MediaBudgetTracker({ maxCpuMs: -1 })),
    { limitName: "maxCpuMs" });
  await assert.rejects(serializeRawVideo(track, undefined, "yuvj444p", new MediaBudgetTracker({ maxMemoryBytes: 1535 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1536 });
  assert.equal((await serializeRawVideo(track, undefined, "yuvj444p", budget)).length, 768);
  assert.equal(budget.getStats().peakMemoryBytes, 1536);
});
