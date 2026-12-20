import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/afftfilt-quarter-turns.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 PCM: a unit real bin 1 and its conjugate, rectangular window.
for (const { size, pcm } of references) for (const quarter of [0, 1, 2, 3]) {
  for (const predicate of ["eq(re,0)", "eq(im,0)", "1"]) {
    it(`preserves afftfilt ${predicate}, size=${size}, offset=${quarter}N/4`, async () => {
      const input = Buffer.alloc(size * 2);
      input.writeInt16LE(16384, quarter * size / 4 * 2);
      const fs = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `afftfilt=real='eq(b,1)*${predicate}':imag=0:win_size=${size}:win_func=rect:overlap=0`,
          "-f", "s16le", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, fs);
      assert.equal(result.exitCode, 0, stderr);
      const enabled = predicate === "1" || (predicate === "eq(re,0)" ? quarter % 2 === 1 : quarter % 2 === 0);
      assert.deepEqual(fs.readFileSync("/out"), enabled ? Buffer.from(pcm, "base64") : Buffer.alloc(size * 2));
    });
  }
}
