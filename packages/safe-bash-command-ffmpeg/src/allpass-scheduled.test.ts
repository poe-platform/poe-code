import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 PCM16, independently checked with the first-order
// allpass recurrence. Eight-sample frames dispatch at sample 8 (0.001 s)
// or sample 16 (0.0015 s), retaining separate mono/stereo channel histories.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/allpass-scheduled.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; referenceHex: string;
}[];

for (const fixture of cases) {
  it(`matches native allpass scheduling: ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: fixture.args,
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.referenceHex, "hex"));
  });
}
