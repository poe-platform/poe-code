import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/arls-order.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2, stereo PCM16 at 8 kHz, including all startup samples.
for (const { order, expectedHex } of fixture.cases) {
  it(`arls matches all 256 recorded stereo frames with order=${order}`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in1": Buffer.from(fixture.desiredHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]arls=order=${order}[out]`, "-map", "[out]", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
  });
}
