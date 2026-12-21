import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { alphamerge } from "./alphamerge.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output: four main frames at 4 fps and longer mattes at 4/3/2 fps.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/alphamerge-tail.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; files: Record<string, string>; expected: string }[];

for (const fixture of fixtures) {
  it(`retains every recorded trailing matte byte: ${fixture.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([name, hex]) => [`/${name}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.byteLength, fixture.expected.length / 2);
    assert.equal(output.toString("hex"), fixture.expected);
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}

it("continues at matte timestamps with the last main RGB frame", async () => {
  const main = [0, 1].map(index => ({ width: 1, height: 1, data: new Uint8Array([10 + index, 20, 30, 255]),
    ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true }));
  const mattes = [0, 1, 2].map(index => ({ ...main[0]!, data: new Uint8Array([40 + index, 0, 0, 255]),
    ptsSeconds: index / 3, durationSeconds: 1 / 3 }));
  const output = await alphamerge(main, mattes, true, new MediaBudgetTracker());
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 1 / 3, 2 / 3]);
  assert.deepEqual(output.map(frame => frame.durationSeconds), [0.25, 0.25, 0.25, 0.25]);
  assert.deepEqual(output.map(frame => [...frame.data]), [[10, 20, 30, 40], [11, 20, 30, 40], [11, 20, 30, 41], [11, 20, 30, 42]]);
});

it("accounts for retained tail frames and releases their memory on quota failure or cancellation", async () => {
  const frame = { width: 2, height: 2, data: new Uint8Array(16).fill(255),
    ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
  const mattes = [0, 1, 2].map(index => ({ ...frame, ptsSeconds: index / 4 }));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 65, maxFrames: 3 });
  budget.allocateMemory(17);
  assert.equal((await alphamerge([frame], mattes, true, budget)).length, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 65);
  for (const limits of [{ maxMemoryBytes: 64 }, { maxFrames: 2 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(17);
    await assert.rejects(alphamerge([frame], mattes, true, limited), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 17);
  }
  const controller = new AbortController(), reason = new Error("stop trailing matte");
  const cancelled = new MediaBudgetTracker();
  const allocate = cancelled.allocateMemory.bind(cancelled);
  cancelled.allocateMemory = bytes => {
    allocate(bytes);
    if (cancelled.getStats().currentMemoryBytes === 32) controller.abort(reason);
  };
  await assert.rejects(alphamerge([frame], mattes, true, cancelled, controller.signal), error => error === reason);
  assert.equal(cancelled.getStats().currentMemoryBytes, 0);
  assert.ok(frame.data.every(value => value === 255));
});

it("does not add tail frames when the matte ends at or before the main stream", async () => {
  const main = [0, 1, 2, 3].map(index => ({ width: 1, height: 1, data: new Uint8Array([10, 20, 30, 255]),
    ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true }));
  for (const [count, rate, alpha] of [[2, 4, [0, 1, 1, 1]], [6, 8, [0, 2, 4, 5]], [4, 4, [0, 1, 2, 3]]] as const) {
    const mattes = Array.from({ length: count }, (_, index) => ({ ...main[0]!,
      data: new Uint8Array([index, 0, 0, 255]), ptsSeconds: index / rate }));
    const output = await alphamerge(main, mattes, true, new MediaBudgetTracker());
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
    assert.deepEqual(output.map(frame => frame.data[3]), alpha);
  }
});
