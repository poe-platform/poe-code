import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { createScroll } from "./scroll.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete seven-frame outputs recorded with FFmpeg 7.0.2.
const cases = JSON.parse(readFileSync(new URL("./fixtures/scroll-yuv420p.json", import.meta.url), "utf8")) as {
  size: string; filter: string; input: string; output: string;
}[];
for (const fixture of cases) {
  it(`matches all seven YUV420P frames at ${fixture.size} with ${fixture.filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", fixture.size,
        "-framerate", "4", "-i", "/in", "-vf", fixture.filter, "-fps_mode", "passthrough",
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const actual = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(fixture.output, "hex");
    assert.equal(actual.length, expected.length);
    const frameBytes = expected.length / 7;
    for (let frame = 0; frame < 7; frame++) {
      assert.deepEqual(actual.subarray(frame * frameBytes, (frame + 1) * frameBytes),
        expected.subarray(frame * frameBytes, (frame + 1) * frameBytes), `frame ${frame}`);
    }
  });
}

it("rounds chroma offsets upward, regenerates RGBA, and accounts for conversion storage", async () => {
  const data = new Uint8Array(64);
  const frame = { width: 4, height: 4, data, ptsSeconds: 0.75, durationSeconds: 0.25, keyframe: true,
    native: { width: 4, height: 4, rgba: data, pixels: Uint8Array.from({ length: 24 }, (_, i) => i),
      format: 0, colorspace: 5, fullRange: 0 } };
  const before = structuredClone(frame);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 304 });
  const output = await createScroll("hpos=0.75:vpos=0.75", "yuv420p", budget)(frame);
  const pixels = Uint8Array.of(5, 6, 7, 4, 9, 10, 11, 8, 13, 14, 15, 12, 1, 2, 3, 0,
    19, 18, 17, 16, 23, 22, 21, 20);
  assert.deepEqual(output.native?.pixels, pixels);
  assert.deepEqual(output.data, scaleVideoPicture({ ...frame, native: { ...frame.native, pixels } }, 4, 4));
  assert.deepEqual(output, { ...frame, data: output.data, native: { ...frame.native, pixels, rgba: output.data } });
  assert.deepEqual(frame, before);
  assert.equal(budget.getStats().currentMemoryBytes, 88);
  assert.equal(budget.getStats().peakMemoryBytes, 304);
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 303 });
  await assert.rejects(createScroll("hpos=0.75", "yuv420p", limited)(frame), /maxMemoryBytes/);
  assert.equal(limited.getStats().currentMemoryBytes, 0);
  const { native: ignoredNative, ...withoutNative } = frame;
  await assert.rejects(createScroll("", "yuv420p", budget)(withoutNative), /retained.*YUV420P/);
  await assert.rejects(createScroll("", "yuv420p", budget)({ ...frame, data: new Uint8Array(data) }), /retained.*YUV420P/);
});

it("checks cancellation and CPU limits in chroma planes and releases failed output storage", async () => {
  const data = new Uint8Array(128 * 128 * 4);
  const frame = { width: 128, height: 128, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width: 128, height: 128, rgba: data, pixels: new Uint8Array(128 * 128 * 1.5),
      format: 0, colorspace: 5, fullRange: 0 } };
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error(cancel ? "cancel in chroma" : "CPU limit in chroma");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 7) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(createScroll("hpos=0.75", "yuv420p", budget, controller.signal)(frame), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
