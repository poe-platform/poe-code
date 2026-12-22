import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/aap-order.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: all 256 stereo PCM16 frames, including startup.
// The order=4 and order=8 recordings differ in 259 samples, by up to 4.
for (const { order, expectedHex } of fixture.cases) {
  it(`aap order=${order} matches the complete native stereo response`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in1": Buffer.from(fixture.desiredHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]aap=order=${order}[out]`, "-map", "[out]", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 256 * 2 * 2);
    assert.equal(output.toString("hex"), expectedHex);
  });
}
