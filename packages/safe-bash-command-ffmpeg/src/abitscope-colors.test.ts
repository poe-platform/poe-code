import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 pixels, independently checked against integer bit counts.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/abitscope-colors.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; expectedHex: string; frames: number;
}[];
for (const fixture of cases) {
  it(`renders ${fixture.name} with per-channel bars and transparent gaps`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, fixture.frames * 64 * 64 * 4);
    const expected = Buffer.from(fixture.expectedHex, "hex");
    for (let frame = 0; frame < fixture.frames; frame++) {
      const start = frame * 64 * 64 * 4;
      assert.ok(output.subarray(start, start + 64 * 64 * 4).equals(expected.subarray(start, start + 64 * 64 * 4)),
        `frame ${frame + 1} differs`);
    }
  });
}
