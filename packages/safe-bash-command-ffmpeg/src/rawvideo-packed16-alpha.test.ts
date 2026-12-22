import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/packed16-alpha.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, identical with scalar and threaded execution.
// Compare every alpha byte in both frames, retaining the original 16-bit input.
for (const fixture of fixtures) {
  it(`matches packed 16-bit alpha reduction to YA8: ${fixture.name}`, async () => {
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.alpha, "base64"));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, expected.length * 2);
    assert.deepEqual(output.filter((_, index) => index % 2 === 1), expected);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
