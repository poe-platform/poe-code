import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mp3-rounding.mp3", import.meta.url));
// Recorded native FFmpeg 7.0.2 PCM, after gapless delay and padding removal.
const expected = readFileSync(new URL("./fixtures/mp3-rounding.pcm", import.meta.url));

for (const [inputStart, outputStart, count, filter] of [
  [0, 0, 16, false], [0, 0, 16, true],
  [77, 0, 16, false], [433, 0, 32, false], [1590, 0, 16, false],
  [0, 77, 32, false], [0, 433, 16, false], [0, 1590, 32, false],
  [77, 356, 16, false], [433, 1157, 32, false]
] as const) {
  it(`decodes gapless MP3 before cutting input=${inputStart}, output=${outputStart}, count=${count}, filter=${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in.mp3": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024,
      maxSamplesPerTrack: 8192, maxInputBytes: 32768, maxOutputBytes: 32768 } }), {
      args: ["-v", "error", "-y", ...(inputStart ? ["-ss", String(inputStart / 8000)] : []),
        "-i", "/in.mp3", ...(outputStart ? ["-ss", String(outputStart / 8000)] : []),
        "-t", String(count / 8000), ...(filter ? ["-af", "anull"] : []),
        "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const start = inputStart + outputStart;
    assert.deepEqual(volume.readFileSync("/out"), expected.subarray(start * 2, (start + count) * 2));
  });
}
