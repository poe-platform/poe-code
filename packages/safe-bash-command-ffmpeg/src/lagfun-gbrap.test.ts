import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { lagfun } from "./lagfun.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/lagfun-gbrap.json" with { type: "json" };

// Native FFmpeg 7.0.2 recordings: five frames, G/B/R/A masks and null controls.
for (const { size, filter, expected } of references) {
  it(`matches native GBRAP ${size} ${filter}`, async () => {
    const [width, height] = size.split("x").map(Number);
    const input = Buffer.from(Array.from({ length: width! * height! * 4 * 5 },
      (_, i) => (i * 37 + Math.floor(i / 13) + 11) % 256));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrap", "-video_size", size,
        "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "gbrap", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expected, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("charges bounded float history only for selected planes and retains frame timing", async () => {
  const frames = Array.from({ length: 5 }, (_, n) => ({
    width: 2, height: 2, data: new Uint8Array(16).fill(200 - n * 40),
    ptsSeconds: n / 4, durationSeconds: 0.25, keyframe: true
  }));
  const before = structuredClone(frames);
  // Five retained 64-byte float frames and 16-byte RGBA views, plus one history plane.
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 416 });
  const output = await lagfun(frames, "decay=0.75:planes=8", "gbrap", budget);
  assert.equal(output.length, 5);
  assert.equal(budget.getStats().peakMemoryBytes, 416);
  assert.equal(budget.getStats().currentMemoryBytes, 400);
  for (const [n, frame] of output.entries()) {
    assert.equal(frame.ptsSeconds, n / 4);
    assert.equal(frame.durationSeconds, 0.25);
    assert.equal(frame.keyframe, true);
  }
  assert.deepEqual(frames, before);
  await assert.rejects(lagfun(frames, "planes=8", "gbrap",
    new MediaBudgetTracker({ maxMemoryBytes: 415 })), /maxMemoryBytes/);
});

it("cooperatively cancels GBRAP conversion", async () => {
  const controller = new AbortController();
  const pending = lagfun([{
    width: 128, height: 128, data: new Uint8Array(128 * 128 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true
  }], "", "gbrap", new MediaBudgetTracker(), controller.signal);
  controller.abort(new Error("stop lagfun"));
  await assert.rejects(pending, /stop lagfun/);
});
