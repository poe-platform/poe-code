import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("uses native float mix levels without rounding 4.0 double samples", async () => {
  // FFmpeg 7.0.2 and 5.1.4: isolated FL, FR, FC, BC, then a double-precision FL control.
  const samples = [-0.125, 0.125, -0.125, 0.125, Math.PI / 16];
  const input = Buffer.alloc(samples.length * 4 * 8);
  samples.forEach((sample, frame) => input.writeDoubleLE(sample, (frame * 4 + frame % 4) * 8));
  const expected = [-0.125, 0, 0, 0.125,
    -0.0883883461356163, -0.0883883461356163,
    0.06249999893035806, 0.06249999893035806, Math.PI / 16, 0];
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "4", "-channel_layout", "4.0", "-i", "/in",
      "-af", "aformat=sample_fmts=dblp:channel_layouts=stereo", "-f", "f64le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, expected.length * 8);
  assert.deepEqual(expected.map((_, index) => output.readDoubleLE(index * 8)), expected);
  assert.deepEqual(volume.readFileSync("/in"), input);
});
