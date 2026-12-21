import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createIl } from "./il.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output, with independent interleave/deinterleave inputs.
const cases = JSON.parse(readFileSync(new URL("./fixtures/il.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; input: string; output: string;
}[];
for (const fixture of cases) {
  it(`matches recorded il ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.output);
  });
}

it("preserves timing and big-endian sample bytes while accounting for both output buffers", async () => {
  const data = Uint8Array.from({ length: 32 }, (_, i) => i);
  const pixels = Uint8Array.from({ length: 16 }, (_, i) => i);
  const frame = { width: 1, height: 8, data, ptsSeconds: 1.75, durationSeconds: 0.125, keyframe: false,
    native: { width: 1, height: 8, rgba: data, pixels, format: 29, colorspace: 5, fullRange: 1 } };
  const before = structuredClone(frame);
  const output = await createIl("l=d", "gray16be", new MediaBudgetTracker({ maxMemoryBytes: 48 }))(frame);
  assert.deepEqual(output.native?.pixels, Uint8Array.of(0, 1, 4, 5, 8, 9, 12, 13, 2, 3, 6, 7, 10, 11, 14, 15));
  assert.deepEqual(output.data, Uint8Array.of(0, 1, 2, 3, 8, 9, 10, 11, 16, 17, 18, 19, 24, 25, 26, 27,
    4, 5, 6, 7, 12, 13, 14, 15, 20, 21, 22, 23, 28, 29, 30, 31));
  assert.equal(output.native?.rgba, output.data);
  assert.equal(output.native?.format, 29);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.deepEqual(frame, before);
  await assert.rejects(createIl("l=i", "gray16be", new MediaBudgetTracker({ maxMemoryBytes: 47 }))(frame), /maxMemoryBytes/);
  await assert.rejects(createIl("l=i", "gray16be", new MediaBudgetTracker({ maxPixelsPerFrame: 7 }))(frame), /maxPixelsPerFrame/);
  const { native: ignoredNative, ...preview } = frame;
  await assert.rejects(createIl("l=i", "gray16be", new MediaBudgetTracker())(preview), /retained 16-bit/);
});

it("accepts luma mode names and positional values without copying a bypassed frame", async () => {
  const frame = { width: 1, height: 4, data: Uint8Array.from({ length: 16 }, (_, i) => i),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const argument of ["", "l=none", "l=0"]) {
    assert.equal(await createIl(argument, "gray", new MediaBudgetTracker({ maxMemoryBytes: 1 }))(frame), frame);
  }
  for (const argument of ["d", "luma_mode=deinterleave", "l=2", "luma_mode=interleave", "l=1"]) {
    assert.deepEqual((await createIl(argument, "gray", new MediaBudgetTracker())(frame)).data,
      Uint8Array.of(0, 1, 2, 3, 8, 9, 10, 11, 4, 5, 6, 7, 12, 13, 14, 15));
  }
  for (const argument of ["l=3", "l=-1", "l=invalid", "extra=d", "l=d:unknown=0"]) {
    assert.throws(() => createIl(argument, "gray", new MediaBudgetTracker()), /il:/);
  }
  assert.throws(() => createIl("l=i", "rgba", new MediaBudgetTracker()), /grayscale input/);
  await assert.rejects(createIl("l=i", "gray", new MediaBudgetTracker())({ ...frame, height: 3 }), /even height/);
});

it("checks CPU work and cancellation within wide rows", async () => {
  const frame = { width: 16384, height: 2, data: new Uint8Array(16384 * 2 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
  await assert.rejects(createIl("l=d", "gray", budget)(frame), /CPU limit/);
  const controller = new AbortController();
  const reason = new Error("stop interleaving");
  const pending = createIl("l=i", "gray", new MediaBudgetTracker(), controller.signal)(frame);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});
