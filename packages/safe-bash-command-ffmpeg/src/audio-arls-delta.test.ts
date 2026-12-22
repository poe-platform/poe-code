import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/arls-delta.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2, mono f64le at 8 kHz; both runs agreed byte for byte.
for (const { frames, delta, expectedHex } of fixture.cases) {
  it(`arls matches all ${frames} recorded PCM16 samples with delta=${delta}`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex.slice(0, frames * 16), "hex"),
      "/in1": Buffer.from(fixture.desiredHex.slice(0, frames * 16), "hex"),
      "/out": "keep"
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]arls=order=16:lambda=1:delta=${delta}:out_mode=o:precision=double[a]`, "-map", "[a]", "-t", "0.1",
        "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
  });
}
