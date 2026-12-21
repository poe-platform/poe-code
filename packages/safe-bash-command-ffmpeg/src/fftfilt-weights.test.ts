import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftfilt-weights.json" with { type: "json" };
import frameCases from "./fixtures/fftfilt-frame.json" with { type: "json" };

async function run(input: Buffer, size: string, filter: string, options?: FfmpegCommandsOptions, graph = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", size, "-framerate", "4", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings, losslessly compacted to each flat plane's sample.
for (const { width, height, filter, frames, changed } of [...cases, ...frameCases]) {
  it(`matches all recorded fftfilt weighted frames at ${width}x${height}: ${filter}`, async () => {
    const input = Buffer.concat(frames.flatMap(frame => frame.input.map(value => Buffer.alloc(width * height, value))));
    const expected = Buffer.concat(frames.flatMap(frame => frame.output.map(value => Buffer.alloc(width * height, value))));
    const { result, stderr, output } = await run(input, `${width}x${height}`, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected);
    assert.equal(output.reduce((count, byte, index) => count + Number(byte !== input[index]), 0), changed);
  });
}


for (const [filter, weights] of [
  ["fftfilt=weight_Y=0", [0, 0, 0]],
  ["fftfilt=weight_U=0", [1, 0, 0]],
  ["fftfilt=weight_V=0.5", [1, 0.5, 0.5]],
  ["fftfilt=weight_Y=2:weight_U=-1:weight_V=0.5", [2, -1, 0.5]]
] as const) {
  it(`applies constant weights and native defaults through a graph: ${filter}`, async () => {
    const input = Buffer.from(Array.from({ length: 16 * 16 * 3 }, (_, i) => i % 256));
    const expected = input.map((value, i) => {
      const scaled = value * weights[Math.floor(i / 256)]!;
      const rounded = scaled % 1 === 0.5 ? 2 * Math.round(scaled / 2) : Math.round(scaled);
      return Math.max(0, Math.min(255, rounded));
    });
    const { result, stderr, output } = await run(input, "16x16", filter, undefined, true);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected);
  });
}

for (const weight of ["X", "1/0", "", "NaN", "Infinity"]) {
  it(`rejects unsupported weight ${JSON.stringify(weight)} without replacing output`, async () => {
    const { result, stderr, output } = await run(Buffer.alloc(768), "16x16", `fftfilt=weight_Y=${weight}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("fftfilt"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}

it("rejects weighted processing beyond memory or pixel limits before replacing output", async () => {
  for (const limits of [{ maxMemoryBytes: 1 }, { maxPixelsPerFrame: 255 }]) {
    const { result, stderr, output } = await run(Buffer.alloc(768), "16x16", cases[0]!.filter, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
