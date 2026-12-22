import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { passAudio } from "./audio-pass.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 PCM16, checked with an independent recurrence.
// Eight-sample frames apply b0 at sample 8 (0.001 s) or 16 (0.0015 s),
// retaining each channel's history and leaving unmatched instances unchanged.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/biquad-scheduled.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; referenceHex: string;
}[];

for (const fixture of cases) {
  it(`matches native biquad scheduling: ${fixture.name}`, async () => {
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

for (const [action, expression, expected] of [
  ["a0", "2", [1, 1, 1.5, 2]],
  ["a1", "0.5", [1, 1.5, 2.25, 2.875]],
  ["a2", "0.5", [1, 2, 2.5, 3]],
  ["b0", "1/2", [1, 1, 1.5, 2]],
  ["b1", "0.5", [1, 2.5, 4, 5.5]],
  ["b2", "0.5", [1, 2, 3.5, 5]],
  ["b0", "NaN", [1, 2, 3, 4]],
  ["b0", "2147483648", [1, 2, 3, 4]],
  ["b0", "-2147483649", [1, 2, 3, 4]]
] as const) {
  it(`updates ${action}=${expression} without resetting channel history or accepting invalid values`, async () => {
    const { channels } = await passAudio(
      [Float64Array.of(1, 2, 3, 4), Float64Array.of(-1, -2, -3, -4)],
      8000, "biquad=b0=1:r=f64", "dbl", new MediaBudgetTracker(), undefined, undefined,
      [{ start: 0, end: 1, pts: 0 }, { start: 1, end: 4, pts: 1 }],
      [{ sample: 1, action, expression }]
    );
    assert.deepEqual(Array.from(channels[0]!), expected);
    assert.deepEqual(Array.from(channels[1]!), expected.map(value => -value));
  });
}
