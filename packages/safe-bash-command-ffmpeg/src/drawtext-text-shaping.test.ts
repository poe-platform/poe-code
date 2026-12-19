import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(value: string | undefined) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 96 * 3), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x96",
      "-framerate", "1", "-i", "/in", "-vf",
      `drawtext=text=I:fontsize=20:fontcolor=white:x=8:y=8${value === undefined ? "" : `:text_shaping=${value}`}`,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

it("rejects invalid drawtext text_shaping booleans before replacing output", async () => {
  for (const value of ["2", "-1", "1.0", "0x1", "auto", "maybe"]) {
    const { result, stderr, output } = await render(value);
    assert.notEqual(result.exitCode, 0, value);
    assert.ok(stderr.includes("drawtext: text_shaping must be a boolean"), stderr);
    assert.equal(output.toString(), "KEEP", value);
  }
});

it("accepts drawtext text_shaping boolean values and the default", async () => {
  const baseline = await render(undefined);
  assert.equal(baseline.result.exitCode, 0, baseline.stderr);
  assert.equal(baseline.output.length, 128 * 96 * 3);
  assert.ok(baseline.output.some(byte => byte !== 0), "the control must render text");
  for (const value of ["0", "1", "false", "TrUe", "no", "YES", "off", "ON", "n", "y", "disable", "enabled", "+1", "-0", "01", ""]) {
    const { result, stderr, output } = await render(value);
    assert.equal(result.exitCode, 0, `${value}: ${stderr}`);
    assert.deepEqual(output, baseline.output, value);
  }
});
