import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { lagfun } from "./lagfun.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/lagfun-yuva444p.json" with { type: "json" };

// Native FFmpeg 7.0.2 recordings: five frames, G/B/R/A masks and null controls.
for (const { size, filter, expected } of references) {
  it(`matches native YUVA444P ${size} ${filter}`, async () => {
    const [width, height] = size.split("x").map(Number);
    const input = Buffer.from(Array.from({ length: width! * height! * 4 * 5 },
      (_, i) => (i * 37 + Math.floor(i / 13) + 11) % 256));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", size,
        "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const actual = volume.readFileSync("/out") as Buffer;
    const reference = Buffer.from(expected, "hex");
    assert.equal(actual.length, reference.length);
    const mismatch = actual.findIndex((value, index) => value !== reference[index]);
    assert.equal(mismatch, -1, `byte ${mismatch}: ${actual[mismatch]} instead of ${reference[mismatch]}`);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("charges float output and bounded selected-plane history, preserving unselected planes", async () => {
  const width = 8, height = 8, length = width * height;
  const frames = [0, 1, 2, 3, 4].map(n => {
    const data = new Uint8Array(length * 4);
    const pixels = Uint8Array.from({ length: length * 4 }, (_, i) =>
      ((i + n * length * 4) * 37 + Math.floor((i + n * length * 4) / 13) + 11) % 256);
    return { data, width, height, ptsSeconds: n / 4, durationSeconds: 0.25, keyframe: true,
      native: { rgba: data, pixels, width, height, format: 79, colorspace: 5, fullRange: 0 } };
  });
  const before = frames.map(frame => frame.native.pixels.slice());
  const unchanged = await lagfun(frames, "planes=0", "yuva444p", new MediaBudgetTracker());
  const retainedBytes = frames.length * length * 20;
  const peakBytes = retainedBytes + length * 4;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peakBytes });
  const filtered = await lagfun(frames, "decay=0.75:planes=1", "yuva444p", budget);
  assert.equal(budget.getStats().currentMemoryBytes, retainedBytes);
  assert.equal(budget.getStats().peakMemoryBytes, peakBytes);
  for (const [n, frame] of filtered.entries()) {
    assert.equal(frame.native!.format, 177);
    assert.equal(frame.ptsSeconds, frames[n]!.ptsSeconds);
    assert.deepEqual(frame.native!.pixels.subarray(length * 4), unchanged[n]!.native!.pixels.subarray(length * 4));
    assert.deepEqual(frames[n]!.native.pixels, before[n]);
  }
  assert.notDeepEqual(filtered[1]!.native!.pixels, unchanged[1]!.native!.pixels);
  await assert.rejects(lagfun(frames, "planes=1", "yuva444p",
    new MediaBudgetTracker({ maxMemoryBytes: peakBytes - 1 })), /maxMemoryBytes/);
});
