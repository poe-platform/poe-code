import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./adelay-broadcast-reference.json" with { type: "json" };

// Exact PCM recorded with FFmpeg 5.1.4 WASM and checked against the 7.0.2 delay model.
// Commands arrive between packets and grow, clear, then refill the delay buffers.
for (const { channels, packet, mode, filter, expectedHex } of reference) {
  it(`adelay runtime ${mode}: ${channels} channels, ${packet}-sample packets`, async () => {
    const input = Buffer.alloc(37 * channels * 2);
    for (let frame = 0; frame < 37; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        input.writeInt16LE((frame + 1) * (channel + 1) * 16, (frame * channels + channel) * 2);
      }
    }
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: {
      maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024, maxSamplesPerTrack: 8192,
      maxInputBytes: 32768, maxOutputBytes: 32768, maxDurationSeconds: 1
    } }), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", filter, "-f", "s16le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expectedHex, "hex"));
  });
}
