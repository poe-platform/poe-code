import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftfilt-dc.json" with { type: "json" };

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
for (const { width, height, filter, frames, changed } of cases) {
  it(`matches all recorded fftfilt DC frames at ${width}x${height}`, async () => {
    const input = Buffer.concat(frames.flatMap(frame => frame.input.map(value => Buffer.alloc(width * height, value))));
    const expected = Buffer.concat(frames.flatMap(frame => frame.output.map(value => Buffer.alloc(width * height, value))));
    const { result, stderr, output } = await run(input, `${width}x${height}`, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected);
    assert.equal(output.reduce((count, byte, index) => count + Number(byte !== input[index]), 0), changed);
  });
}

it("clips independent offsets on varying samples through a labeled graph", async () => {
  const input = Buffer.from(Array.from({ length: 16 * 16 * 3 }, (_, i) => i % 256));
  const expected = input.map((value, i) => Math.min(255, value + [7, 13, 21][Math.floor(i / 256)]!));
  const { result, stderr, output } = await run(input, "16x16", "fftfilt=7:13:21", undefined, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, expected);
});

for (const [filter, offsets] of [["fftfilt", [0, 0, 0]], ["fftfilt=dc_Y=7", [7, 7, 7]],
  ["fftfilt=dc_Y=7:dc_U=13", [7, 13, 13]], ["fftfilt=dc_Y=7:dc_V=21:eval=init", [7, 21, 21]]] as const) {
  it(`applies native DC defaults for ${filter}`, async () => {
    const input = Buffer.alloc(16 * 16 * 3, 100);
    const { result, stderr, output } = await run(input, "16x16", filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.concat(offsets.map(offset => Buffer.alloc(256, 100 + offset))));
  });
}

for (const argument of ["dc_Y=-1", "dc_U=1001", "dc_V=", "weight_Y=Infinity", "weight_U=X", "eval=2", "bogus=1"]) {
  it(`rejects unsupported fftfilt ${argument} before replacing output`, async () => {
    const { result, stderr, output } = await run(Buffer.alloc(16 * 16 * 3), "16x16", `fftfilt=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("fftfilt"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}

it("enforces memory and pixel limits before replacing output", async () => {
  for (const limits of [{ maxMemoryBytes: 1 }, { maxPixelsPerFrame: 255 }]) {
    const { result, stderr, output } = await run(Buffer.alloc(16 * 16 * 3), "16x16", "fftfilt=7:13:21", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
