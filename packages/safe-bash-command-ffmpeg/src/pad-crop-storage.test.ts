import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/pad-crop-storage.json" with { type: "json" };

for (const entry of fixture.cases) {
  it(`matches native crop-to-pad storage coverage: ${entry.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputs[entry.input]!, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: entry.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    // Include both frames, every plane, and the stream header (including SAR).
    assert.equal(volume.readFileSync("/out").toString("hex"), entry.expected);
    assert.equal(volume.readFileSync("/in").toString("hex"), fixture.inputs[entry.input]);
  });
}
