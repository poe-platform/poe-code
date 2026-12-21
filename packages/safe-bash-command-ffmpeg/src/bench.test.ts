import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/bench.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "bench=start,bench=stop", level = "verbose", options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", level, "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// FFmpeg 7.0.2 recordings: moving gray rectangles pass through byte for byte.
// Timing and addresses vary per run; only the field names and nonnegative values are stable.
for (const { width, height, frames, sha256 } of cases) {
  it(`bench preserves recorded ${width}x${height}/${frames} output and reports timing`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
    const lines = stderr.trim().split("\n");
    assert.equal(lines.length, frames);
    for (const line of lines) {
      const fields = line.slice(line.indexOf("]") + 1).trim().split(" ");
      assert.deepEqual(fields.map(field => field.split(":")[0]), ["t", "avg", "max", "min"]);
      const values = fields.map(field => Number(field.split(":")[1]));
      assert.ok(values.every(value => Number.isFinite(value) && value >= 0), line);
      assert.ok(values[3]! <= values[0]! && values[0]! <= values[2]!, line);
      assert.ok(values[3]! <= values[1]! && values[1]! <= values[2]!, line);
    }
  });
}

it("bench preserves metadata and shifted timestamps", async () => {
  const input = Buffer.from([5, 9]);
  const { result, stderr, output } = await run(input, 1, 1,
    "setpts=PTS+4,metadata=add:key=origin:value=test,bench=action=start,bench=action=stop,metadata=print", "info");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nframe:1    pts:5       pts_time:1.25\norigin=test\n");
});

it("bench honors logging levels, unpaired stop, and null controls", async () => {
  for (const [filter, level] of [["bench,bench=1", "info"], ["bench=0,bench=stop", "quiet"], ["bench=stop", "verbose"], ["null", "verbose"]]) {
    const { result, stderr, output } = await run(Buffer.from([80]), 1, 1, filter, level);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from([80]));
    assert.equal(stderr, "");
  }
});

it("bench remains lazy through bounded infinite replay", async () => {
  const { result, stderr, output } = await run(Buffer.from([80]), 1, 1,
    "loop=loop=-1:size=1,bench=start,bench=stop,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from([80, 80, 80]));
  // Trim requests the first excluded frame before stopping its upstream source.
  assert.equal(stderr.trim().split("\n").length, 4);
});

it("bench rejects unsupported options before replacing output", async () => {
  for (const filter of ["bench=restart", "bench=action=start:unknown=1"]) {
    const { result, stderr, output } = await run(Buffer.from([80]), 1, 1, filter);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("bench:"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});

it("bench bounds accumulated diagnostics before replacing output", async () => {
  const { result, stderr, output } = await run(Buffer.from([80, 80]), 1, 1, undefined, undefined,
    { limits: { maxOutputBytes: 80 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});
