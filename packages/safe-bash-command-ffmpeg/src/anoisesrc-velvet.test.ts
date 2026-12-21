import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/anoisesrc-velvet.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 mono f32le: 128 samples, seed 314, amplitude 0.25.
for (const [density, hex] of Object.entries(reference)) {
  for (const color of ["color", "colour", "c"]) {
    it(`matches velvet impulse positions, signs and amplitudes at density ${density} via ${color}`, async () => {
      const volume = Volume.fromJSON({});
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "lavfi", "-i",
          `anoisesrc=r=8000:amplitude=0.25:duration=0.016:${color}=velvet:s=314:nb_samples=64:density=${density}`,
          "-f", "f32le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, 128 * 4);
      // These exactly representable impulses (including signed zeros) need no tolerance.
      assert.deepEqual(output, Buffer.from(hex, "hex"));
    });
  }
}
