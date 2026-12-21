import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createScroll } from "./scroll.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete FFmpeg 7.0.2 outputs, including low-order 16-bit sample bits.
const cases = JSON.parse(readFileSync(new URL("./fixtures/scroll.json", import.meta.url), "utf8")) as {
  format: string; filter: string; input: string; output: string;
}[];
for (const fixture of cases) {
  it(`matches recorded ${fixture.format} ${fixture.filter} across four frames`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", fixture.format, "-video_size", "8x8",
        "-framerate", "4", "-i", "/in", "-vf", fixture.filter, "-fps_mode", "passthrough",
        "-pix_fmt", fixture.format, "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.output);
  });
}

it("preserves frame properties and big-endian sample bytes without mutating the input", async () => {
  const data = Uint8Array.from({ length: 32 }, (_, i) => i);
  const pixels = Uint8Array.from({ length: 16 }, (_, i) => i);
  const frame = { width: 4, height: 2, data, ptsSeconds: 1.75, durationSeconds: 0.125, keyframe: false,
    native: { width: 4, height: 2, rgba: data, pixels, format: 29, colorspace: 5, fullRange: 1 } };
  const before = structuredClone(frame);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 48 });
  const scroll = createScroll("horizontal=0.25:vertical=-0.5", "gray16be", budget);
  assert.equal(await scroll(frame), frame);
  const output = await scroll(frame);
  assert.deepEqual(output.native?.pixels, Uint8Array.of(10, 11, 12, 13, 14, 15, 8, 9, 2, 3, 4, 5, 6, 7, 0, 1));
  assert.deepEqual(output.data, Uint8Array.of(20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 16, 17, 18, 19,
    4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3));
  assert.equal(output.native?.rgba, output.data);
  assert.equal(output.native?.format, 29);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.deepEqual(frame, before);
  await assert.rejects(createScroll("hpos=0.25", "gray16be", new MediaBudgetTracker({ maxMemoryBytes: 47 }))(frame), /maxMemoryBytes/);
  await assert.rejects(createScroll("h=0.25", "gray16be", new MediaBudgetTracker({ maxPixelsPerFrame: 7 }))(frame), /maxPixelsPerFrame/);
});

it("accumulates fractional negative motion before truncating, and applies initial positions", async () => {
  const frame = { width: 4, height: 1, data: Uint8Array.of(1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255, 4, 4, 4, 255),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const scroll = createScroll("h=-0.125", "gray", new MediaBudgetTracker());
  for (const first of [1, 1, 4, 4, 3, 3, 2, 2, 1]) assert.equal((await scroll(frame)).data[0], first);
  const initial = await createScroll("hpos=0.25:vpos=1", "gray", new MediaBudgetTracker())(frame);
  assert.deepEqual(initial.data, Uint8Array.of(4, 4, 4, 255, 1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255));
});

it("checks CPU work and preserves cancellation reasons during a frame", async () => {
  const frame = { width: 128, height: 128, data: new Uint8Array(128 * 128 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
  await assert.rejects(createScroll("hpos=0.25", "gray", budget)(frame), /CPU limit/);
  const controller = new AbortController();
  const reason = new Error("stop scrolling");
  const pending = createScroll("hpos=0.25", "gray", new MediaBudgetTracker(), controller.signal)(frame);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

it("rejects unknown or out-of-range options and unsupported input formats", () => {
  for (const argument of ["h=2", "v=-1.01", "hpos=-0.1", "vpos=1.1", "h=NaN", "h=", "extra=1"]) {
    assert.throws(() => createScroll(argument, "gray", new MediaBudgetTracker()), /scroll:/);
  }
  assert.throws(() => createScroll("", "rgba", new MediaBudgetTracker()), /grayscale input/);
});
