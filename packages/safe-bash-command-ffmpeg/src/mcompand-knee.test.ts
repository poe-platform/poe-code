import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/mcompand-knee.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM for one 256-sample mono frame at 8 kHz.
for (const reference of fixture.cases) {
  it(`preserves native constant gain through ${reference.filter}`, async () => {
    const fs = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", reference.filter, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    }, fs);
    assert.equal(result.exitCode, reference.exitCode, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.deepEqual(fs.readFileSync("/out"), Buffer.from(reference.hex, "hex"));
  });
}
