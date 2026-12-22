import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/afftfilt-identity.json" with { type: "json" };

// FFmpeg 7.0.2: these samples agree across scalar, SSE2, AVX, AVX2 and FMA3.
// CPU-dependent sample 5881 is deliberately excluded.
for (const { frames, filter, input, samples } of references) {
  it(`matches Hann identity reconstruction for ${frames} frames, ${filter}`, async () => {
    const fs = Volume.fromJSON({ "/in": Buffer.from(input, "base64") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", filter, "-f", "s16le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, fs);
    assert.equal(result.exitCode, 0, stderr);
    const output = fs.readFileSync("/out") as Buffer;
    assert.equal(output.length, frames * 4);
    for (const { index, value } of samples) assert.equal(output.readInt16LE(index * 2), value, `sample ${index}`);
  });
}
