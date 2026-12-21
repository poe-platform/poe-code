import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { blurdetect } from "./blurdetect.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/blurdetect-pooling.json" with { type: "json" };

const input = Buffer.from(reference.inputBase64, "base64");

for (const { name, args, diagnostics, scores } of reference.cases) {
  it(`matches recorded blurdetect ${name} scores and preserves all three YUV frames`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
    assert.deepEqual(volume.readFileSync("/in"), input);
    assert.equal(stderr, diagnostics);
    const frames = Array.from({ length: 3 }, (_, n) => {
      const data = new Uint8Array(32 * 32 * 4);
      return { width: 32, height: 32, data, ptsSeconds: n / 4, durationSeconds: 1 / 4, keyframe: true,
        native: { pixels: input.subarray(n * 3072, (n + 1) * 3072), rgba: data,
          width: 32, height: 32, format: 5, colorspace: 0, fullRange: 0 } };
    });
    const argument = args[args.indexOf("-vf") + 1]!.slice("blurdetect=".length);
    let n = 0;
    for await (const output of blurdetect(frames, argument, "yuv444p", new MediaBudgetTracker(),
      { logLevel: 0, async write() {} })) {
      assert.equal(output.native, frames[n]!.native);
      assert.equal(output.data, frames[n]!.data);
      assert.equal(output.ptsSeconds, n / 4);
      assert.equal(output.durationSeconds, 1 / 4);
      assert.equal(output.filterMetadata!["lavfi.blur"], scores[n++]!.toFixed(6));
    }
    assert.equal(n, 3);
  });
}

it("uses whole-frame pooling when either block dimension is unspecified", async () => {
  const expected = ["4.512755", "4.307104", "4.339521"];
  for (const blocks of ["block_width=8", "block_height=8", "block_width=0:block_height=8"]) {
    const data = new Uint8Array(32 * 32 * 4);
    const frames = Array.from({ length: 3 }, (_, n) => ({ width: 32, height: 32, data,
      ptsSeconds: n / 4, durationSeconds: 1 / 4, keyframe: true,
      native: { pixels: input.subarray(n * 3072, (n + 1) * 3072), rgba: data,
        width: 32, height: 32, format: 5, colorspace: 0, fullRange: 0 } }));
    let n = 0;
    for await (const frame of blurdetect(frames, `high=0.5:low=0.05:radius=8:${blocks}`,
      "yuv444p", new MediaBudgetTracker(), { logLevel: 0, async write() {} })) {
      assert.equal(frame.native, frames[n]!.native);
      assert.equal(frame.data, frames[n]!.data);
      assert.equal(frame.ptsSeconds, n / 4);
      assert.equal(frame.durationSeconds, 1 / 4);
      assert.equal(frame.filterMetadata!["lavfi.blur"], expected[n++]);
    }
    assert.equal(n, 3);
  }
});
