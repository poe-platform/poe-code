import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftfilt-gbrp.json" with { type: "json" };

async function run(input: Buffer, size: string, filter: string, options?: FfmpegCommandsOptions, graph = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrp",
      "-video_size", size, "-framerate", "4", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings, losslessly compacted to each flat plane's sample.
for (const { width, height, filter, frames, changed } of cases) {
  it(`matches all recorded GBRP ${filter} frames at ${width}x${height}`, async () => {
    const input = Buffer.concat(frames.flatMap(frame => frame.input.map(value => Buffer.alloc(width * height, value))));
    const expected = Buffer.concat(frames.flatMap(frame => frame.output.map(value => Buffer.alloc(width * height, value))));
    const { result, stderr, output } = await run(input, `${width}x${height}`, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected);
    assert.equal(output.reduce((count, byte, index) => count + Number(byte !== input[index]), 0), changed);
  });
}

it("negotiates once through a labeled graph with consecutive fftfilt filters", async () => {
  const { width, height, filter, frames } = cases[0]!;
  const input = Buffer.concat(frames.flatMap(frame => frame.input.map(value => Buffer.alloc(width * height, value))));
  const expected = Buffer.concat(frames.flatMap(frame => frame.output.map(value => Buffer.alloc(width * height, value))));
  const { result, stderr, output } = await run(input, `${width}x${height}`, `${filter},fftfilt`, undefined, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, expected);
});

it("keeps frame-dependent weights at N=0 for eval=init", async () => {
  const { width, height, filter, frames } = cases[2]!;
  const input = Buffer.concat(frames.flatMap(frame => frame.input.map(value => Buffer.alloc(width * height, value))));
  const expected = Buffer.concat(frames.flatMap(() => frames[0]!.output.map(value => Buffer.alloc(width * height, value))));
  const { result, stderr, output } = await run(input, `${width}x${height}`, filter.replace("eval=frame", "eval=init"));
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, expected);
});
