import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { applyFeedback } from "./feedback.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: three frames at each size, with an 8x8 tile at (4,4).
const recordings: { name: string; args: string[]; input: string; expected: string }[] = JSON.parse(
  gunzipSync(readFileSync(new URL("./fixtures/feedback-yuv444p16.json.gz", import.meta.url))).toString()
);

for (const recording of recordings) {
  it(`preserves every 16-bit sample through feedback: ${recording.name}`, async () => {
    const input = Buffer.from(recording.input, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: recording.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(recording.expected, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("admits two-byte native planes before feedback allocation and preserves cancellation", async () => {
  const data = new Uint8Array(16 * 16 * 4);
  const pixels = Uint8Array.from({ length: 16 * 16 * 6 }, (_, i) => i);
  const original = pixels.slice();
  const frame = { width: 16, height: 16, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width: 16, height: 16, format: 49, colorspace: 5, fullRange: 0, pixels, rgba: data } };
  const rectangle = { x: 4, y: 4, w: 8, h: 8 };
  // The tile needs RGBA (256), three 16-bit planes (384), and a fresh preview (256).
  await assert.rejects(applyFeedback([frame], rectangle, async () => {
    assert.fail("native tile memory must be admitted before filtering");
  }, new MediaBudgetTracker({ maxMemoryBytes: 256 + 384 - 1 })), /maxMemoryBytes/);
  const total = 256 + 384 + 256 + pixels.length + data.length;
  await assert.rejects(applyFeedback([frame], rectangle, async tiles => tiles,
    new MediaBudgetTracker({ maxMemoryBytes: total - 1 })), /maxMemoryBytes/);
  const result = await applyFeedback([frame], rectangle, async tiles => tiles,
    new MediaBudgetTracker({ maxMemoryBytes: total }));
  assert.deepEqual(result[0]!.native!.pixels, original);
  const controller = new AbortController();
  await assert.rejects(applyFeedback([frame], rectangle, async tiles => {
    controller.abort();
    return tiles;
  }, new MediaBudgetTracker(), controller.signal), { name: "AbortError" });
  assert.deepEqual(pixels, original);
});
