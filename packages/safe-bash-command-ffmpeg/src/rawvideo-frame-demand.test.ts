import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pixels = Buffer.from("0a0a0a0a141414141e1e1e1e28282828323232323c3c3c3c", "hex");
const input = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "2"];
const output = ["-map", "0:v", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo"];

async function run(args: string[], bytes = pixels, limits: NonNullable<Parameters<typeof createFfmpegCommand>[0]>["limits"] = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": bytes });
  let stderr = "";
  let decodedFrames = 0;
  let peakMemoryBytes = 0;
  const result = await executeWithVolume(createFfmpegCommand({ limits, onMetrics(stats) {
    decodedFrames = stats.decodedFrames;
    peakMemoryBytes = stats.peakMemoryBytes;
  } }), {
    args: ["-y", ...args], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume, decodedFrames, peakMemoryBytes };
}

for (const available of [1, 3, 6]) {
  for (const requested of [0, 1, 2]) {
    for (const maxFrames of [Math.max(1, requested), 64]) {
      it(`decodes only ${requested} requested frames from ${available} with cap ${maxFrames}`, async () => {
        const bytes = pixels.subarray(0, available * 4);
        const result = await run([...input, "-i", "/in", ...output, "-frames:v", String(requested), "/out"], bytes, { maxFrames });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.volume.readFileSync("/out"), bytes.subarray(0, requested * 4));
        const decoded = Math.min(available, requested);
        assert.equal(result.decodedFrames, decoded);
        assert.equal(result.peakMemoryBytes, Math.max(bytes.length * 2, bytes.length + decoded * 16));
      });
    }
  }
}

it("ignores a partial final frame when the demand exceeds complete input frames", async () => {
  const result = await run([...input, "-i", "/in", ...output, "-frames:v", "2", "/out"], pixels.subarray(0, 6), { maxFrames: 1 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), pixels.subarray(0, 4));
  assert.equal(result.decodedFrames, 1);
});

for (const [before, after, expected] of [
  [[], ["-vf", "reverse"], pixels.subarray(20)],
  [["-ss", "1"], [], pixels.subarray(8, 12)],
  [[], ["-ss", "1"], pixels.subarray(8, 12)]
] as const) {
  it(`retains full decoding for ${[...before, ...after].join(" ")}`, async () => {
    const result = await run([...input, ...before, "-i", "/in", ...output, ...after, "-frames:v", "1", "/out"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), expected);
    assert.equal(result.decodedFrames, 6);
  });
}

it("retains future frames for a mapped complex filter", async () => {
  const result = await run([...input, "-i", "/in", ...output.slice(2),
    "-filter_complex", "[0:v]reverse[v]", "-map", "[v]", "-frames:v", "1", "/out"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), pixels.subarray(20));
  assert.equal(result.decodedFrames, 6);
});

it("does not truncate another output's input", async () => {
  const result = await run([...input, "-i", "/in", ...output, "-frames:v", "1", "/first", ...output, "/all"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/first"), pixels.subarray(0, 4));
  assert.deepEqual(result.volume.readFileSync("/all"), pixels);
});

for (const [settings, limits, message] of [
  [["-video_size", "0x2"], {}, "video_size"],
  [["-pixel_format", "invalid"], {}, "pixel format"],
  [[], { maxSamplesPerTrack: 1 }, "maxSamplesPerTrack"],
  [[], { maxFrames: 1 }, "maxFrames"]
] as const) {
  it(`preserves ${message} validation with a frame request`, async () => {
    const result = await run([...input, ...settings, "-i", "/in", ...output, "-frames:v", "2", "/out"], pixels, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(message), result.stderr);
  });
}

it("honors cancellation with a bounded frame request", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run([...input, "-i", "/in", ...output, "-frames:v", "1", "/out"], pixels, {}, controller.signal), { name: "AbortError" });
});
