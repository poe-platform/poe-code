import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { tmedian } from "./tmedian.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete FFmpeg 7.0.2 recordings, including low-order 16-bit sample values.
const cases = JSON.parse(readFileSync(new URL("./fixtures/tmedian.json", import.meta.url), "utf8")) as {
  size: string; format: string; input: string; outputs: Record<string, string>;
}[];
for (const fixture of cases) for (const [filter, expected] of Object.entries(fixture.outputs)) {
  it(`matches recorded ${fixture.size} ${fixture.format} ${filter} (${fixture.input.length} hex digits)`, async () => {
    const input = Buffer.from(fixture.input, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", fixture.format,
        "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", fixture.format, "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("preserves low-order big-endian samples, frame order, and the oldest window timestamp", async () => {
  const frames = [[1, 60000], [513, 1000], [258, 40000], [65535, 257]].map((values, i) => {
    const pixels = Uint8Array.from(values.flatMap(value => [value >> 8, value & 255]));
    const data = Uint8Array.from(values.flatMap(value => [value >> 8, value >> 8, value >> 8, 255]));
    return { width: 2, height: 1, data, ptsSeconds: 2 + i / 4, durationSeconds: 0.25, keyframe: i === 0,
      native: { width: 2, height: 1, rgba: data, pixels, format: 29, colorspace: 5, fullRange: 1 } };
  });
  const before = structuredClone(frames);
  const output = await tmedian(frames, "", "gray16be", new MediaBudgetTracker({ maxMemoryBytes: 30 }));
  assert.deepEqual(output.map(frame => Array.from(frame.native!.pixels)), [[1, 2, 156, 64], [2, 1, 3, 232]]);
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [2, 2.25]);
  assert.deepEqual(output.map(frame => frame.durationSeconds), [0.25, 0.25]);
  assert.deepEqual(Array.from(output[1]!.data), [2, 2, 2, 255, 4, 4, 4, 255]);
  assert.ok(output.every(frame => frame.native!.rgba === frame.data && frame.native!.format === 29));
  assert.deepEqual(frames, before);
});

it("bounds scratch storage to the radius and accounts for retained outputs", async () => {
  const frames = Array.from({ length: 8 }, (_, i) => ({ width: 2, height: 1, data: new Uint8Array(8).fill(i),
    ptsSeconds: i / 4, durationSeconds: 0.25, keyframe: true }));
  assert.equal((await tmedian(frames, "1", "gray", new MediaBudgetTracker({ maxMemoryBytes: 66 }))).length, 6);
  assert.equal((await tmedian(frames, "radius=2", "gray", new MediaBudgetTracker({ maxMemoryBytes: 50 }))).length, 4);
  assert.deepEqual(await tmedian(frames.slice(0, 4), "radius=2", "gray", new MediaBudgetTracker({ maxMemoryBytes: 0 })), []);
  await assert.rejects(tmedian(frames, "1", "gray", new MediaBudgetTracker({ maxMemoryBytes: 5 })), /maxMemoryBytes/);
  await assert.rejects(tmedian(frames, "1", "gray", new MediaBudgetTracker({ maxMemoryBytes: 65 })), /maxMemoryBytes/);
  await assert.rejects(tmedian(frames, "1", "gray", new MediaBudgetTracker({ maxPixelsPerFrame: 1 })), /maxPixelsPerFrame/);
  await assert.rejects(tmedian(frames, "1", "gray", new MediaBudgetTracker({ maxFrames: 5 })), /maxFrames/);
});

it("checks CPU and cancellation inside pixel work", async () => {
  const frames = Array.from({ length: 3 }, () => ({ width: 128, height: 128, data: new Uint8Array(128 * 128 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true }));
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 5) throw new Error("CPU limit"); };
  await assert.rejects(tmedian(frames, "", "gray", budget), /CPU limit/);
  const controller = new AbortController();
  const reason = new Error("stop temporal median");
  const cancelBudget = new MediaBudgetTracker();
  checks = 0;
  cancelBudget.checkCpu = () => { if (++checks === 4) controller.abort(reason); };
  await assert.rejects(tmedian(frames, "", "gray", cancelBudget, controller.signal), error => error === reason);
});

it("rejects invalid options and missing high-depth samples", async () => {
  for (const argument of ["radius=0", "radius=128", "radius=NaN", "radius=", "bogus=1", "1:2:0.5:9"]) {
    await assert.rejects(tmedian([], argument, "gray", new MediaBudgetTracker()), /tmedian:/);
  }
  await assert.rejects(tmedian([], "", "rgba", new MediaBudgetTracker()), /grayscale input/);
  const frame = { width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255), ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  await assert.rejects(tmedian([frame, frame, frame], "", "gray16le", new MediaBudgetTracker()), /retained grayscale samples/);
});

it("uses oldest-window timestamps through filter_complex and downstream selection", async () => {
  const fixture = cases[0]!;
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x8",
      "-framerate", "4", "-i", "/in", "-filter_complex", "[0:v]tmedian,select='lt(t,0.25)'[v]", "-map", "[v]",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.outputs["tmedian=radius=1"]!.slice(0, 128));
});
