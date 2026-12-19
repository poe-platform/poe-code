import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.alloc(72);

async function render(enable?: string, prefix = "") {
  const volume = Volume.fromJSON({ "/in": input, "/out": "preserved" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 1024 * 1024, maxFrames: 8,
    maxPixelsPerFrame: 64, maxInputBytes: 4096, maxOutputBytes: 4096,
    maxDurationSeconds: 4
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "3x2", "-framerate", "2", "-i", "/in", "-vf",
      `${prefix}colorbalance=rs=1${enable === undefined ? "" : `:enable='${enable}'`}`,
      "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// FFmpeg 5.1.4 recorded oracle: black RGB becomes (178, 0, 0) on enabled frames.
for (const [enable, frames, prefix] of [
  [undefined, [0, 1, 2, 3], ""],
  ["0", [], ""],
  ["1", [0, 1, 2, 3], ""],
  ["between(t,0.5,1)", [1, 2], ""],
  ["between(n,1,2)", [1, 2], ""],
  ["between(t,1.5,2)", [1, 2], "setpts=PTS+1/TB,"],
  ["NAN", [], ""],
  ["isnan(NAN)", [0, 1, 2, 3], ""],
  ["-0.5", [0, 1, 2, 3], ""]
] as const) {
  it(`gates colorbalance with ${prefix}enable=${enable ?? "default"}`, async () => {
    const { result, stderr, output } = await render(enable, prefix);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input);
    for (const frame of frames) {
      for (let pixel = 0; pixel < 6; pixel++) expected[frame * 18 + pixel * 3] = 178;
    }
    assert.deepEqual(output, expected);
  });
}

it("rejects invalid colorbalance timeline expressions without overwriting output", async () => {
  const { result, stderr, output } = await render("unknown");
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("colorbalance enable:"), stderr);
  assert.equal(output.toString(), "preserved");
});
