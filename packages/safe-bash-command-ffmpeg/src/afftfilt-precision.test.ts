import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7 WASM results: zero residue, above-half, tie-to-even and
// below-half float32 additions before cancellation at DC. Every sample agrees.
for (const [size, dcSample] of [[16, 8192], [64, 4096], [256, 2048]] as const) {
  for (const [power, enabled] of [[null, true], [20, false], [24, false], [25, true], [26, true], [27, true]] as const) {
    it(`rounds afftfilt intermediate sums before DC predicates, size=${size}, power=${power}`, async () => {
      const input = Buffer.alloc(size * 4);
      input.writeFloatLE(0.5, 0);
      input.writeFloatLE(-0.5, 4);
      if (power !== null) input.writeFloatLE(2 ** -power, size / 2 * 4);
      const fs = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "f32le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `afftfilt=real='eq(b,0)*eq(re,0)':imag=0:win_size=${size}:win_func=rect:overlap=0`,
          "-f", "s16le", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, fs);
      assert.equal(result.exitCode, 0, stderr);
      const expected = Buffer.alloc(size * 2);
      if (enabled) for (let i = 0; i < size; i++) expected.writeInt16LE(dcSample, i * 2);
      assert.deepEqual(fs.readFileSync("/out"), expected);
    });
  }
}
