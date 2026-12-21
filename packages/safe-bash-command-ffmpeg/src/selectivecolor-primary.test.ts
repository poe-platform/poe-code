import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/selectivecolor-primary.json" with { type: "json" };

// Complete seven-frame recordings from FFmpeg 7.0.2, stored as zlib/base64.
const inputs = fixture.inputs.map(input => ({ ...input, data: inflateSync(Buffer.from(input.data, "base64")) }));

async function render(filter: string, input = inputs[0]!) {
  const volume = Volume.fromJSON({ "/in": input.data, "/out": "existing output" });
  const stderr: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", input.format, "-video_size", input.size,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", input.format,
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input.data);
  return { ...result, stderr: Buffer.concat(stderr).toString(), output: volume.readFileSync("/out") };
}

for (const reference of fixture.cases) {
  const input = inputs[reference.input]!;
  it(`matches complete native frames for ${reference.filter} ${input.format} ${input.size}`, async () => {
    const result = await render(reference.filter, input);
    assert.equal(result.exitCode, 0, result.stderr);
    const [width, height] = input.size.split("x").map(Number);
    const frameBytes = width! * height! * (input.format === "rgba" ? 4 : 3);
    assert.equal(result.output.length / frameBytes, 7);
    assert.deepEqual(result.output, inflateSync(Buffer.from(reference.expected, "base64")));
  });
}

for (const input of inputs) {
  it(`preserves complete ${input.format} ${input.size} frames with the null control`, async () => {
    const result = await render("null", input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, input.data);
  });
}

for (const filter of ["selectivecolor", "selectivecolor=reds=0 0 0 0:greens=0:blues=0"]) {
  it(`preserves input for ${filter}`, async () => {
    const result = await render(filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, inputs[0]!.data);
  });
}

for (const method of ["", "correction_method=0:", "0:"]) {
  it(`accepts absolute correction method ${method || "default"}`, async () => {
    const result = await render(`selectivecolor=${method}reds=0.25 -0.5 0.125 0.125`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, inflateSync(Buffer.from(fixture.cases[0]!.expected, "base64")));
  });
}

for (const option of ["correction_method=unknown", "reds=1.1", "greens=-1.1", "blues=NaN", "reds=0 0 0 0 1", "reds=oops", "unknown=1"]) {
  it(`rejects ${option} without replacing output`, async () => {
    const result = await render(`selectivecolor=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /selectivecolor/);
    assert.equal(result.output.toString(), "existing output");
  });
}
