import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const frame = Buffer.concat([Buffer.alloc(6, 40), Buffer.alloc(6, 30), Buffer.alloc(6, 220)]);
const input = Buffer.concat([frame, frame, frame, frame]);

async function render(enable?: string, prefix = "") {
  const volume = Volume.fromJSON({ "/in": input, "/out": "preserved" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 1024 * 1024, maxFrames: 8,
    maxPixelsPerFrame: 64, maxInputBytes: 4096, maxOutputBytes: 4096,
    maxDurationSeconds: 4
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", "3x2", "-framerate", "2", "-i", "/in", "-vf",
      `${prefix}colorcorrect=saturation=0${enable === undefined ? "" : `:enable='${enable}'`}`,
      "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 5.1.4 oracle: keep Y=40 and truncate enabled U/V to 127.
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
  it(`gates colorcorrect desaturation with ${prefix}enable=${enable ?? "default"}`, async () => {
    const { result, stderr, output } = await render(enable, prefix);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input);
    for (const index of frames) expected.fill(127, index * 18 + 6, (index + 1) * 18);
    assert.deepEqual(output, expected);
  });
}

it("rejects invalid colorcorrect timeline expressions without overwriting output", async () => {
  const { result, stderr, output } = await render("unknown");
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("colorcorrect enable:"), stderr);
  assert.equal(output.toString(), "preserved");
});
