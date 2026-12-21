import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/negate-gbrap.json" with { type: "json" };

async function render(size: string, filter: string, options?: FfmpegCommandsOptions) {
  const [width, height] = size.split("x").map(Number);
  const input = Buffer.from(Array.from({ length: width! * height! * 4 * 3 },
    (_, i) => (i * 37 + Math.floor(i / 13) + 11) % 256));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrap",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, input, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 output for three frames at each size, compared byte for byte.
for (const { size, filter, expected } of cases) {
  it(`matches recorded GBRAP ${size} ${filter}`, async () => {
    const { result, stderr, output } = await render(size, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(expected, "hex"));
  });
}

for (const size of ["8x8", "16x12", "32x24"]) {
  it(`retains every GBRAP sample for the recorded ${size} null control`, async () => {
    const { result, stderr, input, output } = await render(size, "null");
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  });
}

it("leaves all GBRAP planes intact when negate is disabled by its timeline", async () => {
  const { result, stderr, input, output } = await render("8x8", "negate=negate_alpha=1:enable=0");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
});

it("charges the copied negate frames before replacing output", async () => {
  let maxMemoryBytes = 0;
  const control = await render("8x8", "null", {
    onMetrics: metrics => { maxMemoryBytes = metrics.peakMemoryBytes; }
  });
  assert.equal(control.result.exitCode, 0, control.stderr);
  assert.ok(maxMemoryBytes > 0);
  const { result, stderr, output } = await render("8x8", "negate=negate_alpha=1", {
    limits: { maxMemoryBytes }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxMemoryBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});
