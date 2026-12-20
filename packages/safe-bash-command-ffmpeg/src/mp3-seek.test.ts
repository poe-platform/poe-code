import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mp3-rounding.mp3", import.meta.url));
// Native FFmpeg 7.0.2 PCM16: 1600 gapless mono samples at 8000 Hz.
const expected = readFileSync(new URL("./fixtures/mp3-rounding.pcm", import.meta.url));

for (const placement of ["none", "input", "output"]) {
  for (const filter of [false, true]) {
    it(`decodes gapless MP3 with ${placement} seek${filter ? " and anull" : ""}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: { maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024,
        maxSamplesPerTrack: 8192, maxInputBytes: 32768, maxOutputBytes: 32768 } }), {
        args: ["-v", "error", "-y", ...(placement === "input" ? ["-ss", "0.009625"] : []),
          "-i", "/in", ...(placement === "output" ? ["-ss", "0.009625"] : []),
          ...(filter ? ["-af", "anull"] : []), "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const actual = volume.readFileSync("/out") as Buffer;
      assert.equal(actual.length, (placement === "none" ? 1600 : 1523) * 2);
      assert.deepEqual(actual, expected.subarray(placement === "none" ? 0 : 77 * 2));
    });
  }
}
