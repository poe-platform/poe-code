import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";
import cases from "./fixtures/latency.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "latency", options?: FfmpegCommandsOptions,
  controller = new AbortController(), cancelOnRead = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "verbose", "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, cancelOnRead ? memory => observeFiles(memory, { read(path, bytes) {
    if (path === "/in") controller.abort(new Error("stop latency"));
    return bytes;
  } }) : undefined);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2: every input byte retained, no latency records or min/max summary.
for (const { width, height, frames, sha256 } of cases) {
  it(`preserves native latency output for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  });
}

it("retains shifted timestamps and metadata without allocating another clip", async () => {
  const input = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0][] = [];
  const prefix = "setpts=PTS+4,metadata=add:key=origin:value=test";
  const control = await run(input, 4, 4, `${prefix},null,metadata=print`, { onMetrics: value => { metrics.push(value); } });
  const actual = await run(input, 4, 4, `${prefix},latency,metadata=print`, { onMetrics: value => { metrics.push(value); } });
  assert.equal(control.result.exitCode, 0, control.stderr);
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, input);
  assert.equal(actual.stderr, "frame:0    pts:4       pts_time:1\norigin=test\nframe:1    pts:5       pts_time:1.25\norigin=test\n");
  assert.equal(actual.stderr, control.stderr);
  assert.equal(metrics.length, 2);
  assert.equal(metrics[1]!.peakMemoryBytes, metrics[0]!.peakMemoryBytes);
  assert.equal(metrics[1]!.currentMemoryBytes, metrics[0]!.currentMemoryBytes);
});

it("keeps replay lazy until downstream trim stops it", async () => {
  const input = Buffer.alloc(16, 200);
  const { result, output, stderr } = await run(input, 4, 4, "loop=loop=-1:size=1,latency,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
  assert.equal(stderr, "");
});

it("retains pixel, memory, and diagnostic limits before replacing output", async () => {
  for (const [limits, filter, message] of [
    [{ maxPixelsPerFrame: 15 }, "latency", "maxPixelsPerFrame"],
    [{ maxMemoryBytes: 16 }, "latency", "maxMemoryBytes"],
    [{ maxOutputBytes: 48 }, "latency,metadata=add:key=origin:value=test,metadata=print", "maxOutputBytes"]
  ] as const) {
    const { result, output, stderr } = await run(Buffer.alloc(32), 4, 4, filter, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
    assert.ok(stderr.includes(message), stderr);
  }
});

it("cancels before output replacement", async () => {
  const controller = new AbortController();
  await assert.rejects(run(Buffer.alloc(32), 4, 4, "latency", undefined, controller, true), error => error === controller.signal.reason);
});

it("rejects latency options instead of ignoring them", async () => {
  const { result, output, stderr } = await run(Buffer.alloc(16), 4, 4, "latency=enable=0");
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("latency: options are not supported"), stderr);
});
