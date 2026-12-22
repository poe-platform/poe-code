import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/stack-yuv420p.json" with { type: "json" };

// Recorded with single-threaded FFmpeg 7.0.2; each input has 8x6 luma and 4x3 chroma.
for (const { name, args, outputHex } of fixture.cases) {
  it(`${name} preserves subsampled YUV420P planes and recorded frame repetition`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in2": Buffer.from(fixture.secondHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/out").toString("hex"), outputHex);
    assert.equal(volume.readFileSync("/in").toString("hex"), fixture.inputHex);
    assert.equal(volume.readFileSync("/in2").toString("hex"), fixture.secondHex);
  });
}
