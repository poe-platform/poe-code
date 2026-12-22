import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, parseMkv } from "@poe-code/mp4-ast";
import { fixSubtitleHeartbeats } from "./subtitle-heartbeat.js";
import fixtures from "./fixtures/subtitle-heartbeat.json" with { type: "json" };

const doc = parseMkv(Buffer.from(fixtures[0]!.inputHex, "hex"));
const video = doc.tracks.find(track => track.type === "video")!;
const subtitle = doc.tracks.find(track => track.type === "subtitle")!;
const fixed = new Set([subtitle.samples]);

it("reuses subtitle payloads and releases heartbeat scratch after splitting", async () => {
  const budget = new MediaBudgetTracker();
  const result = await fixSubtitleHeartbeats(doc, fixed, [video], 6, budget);
  const samples = result.tracks.find(track => track.type === "subtitle")!.samples;
  assert.deepEqual(samples.map(sample => [sample.pts, sample.dts, sample.duration]),
    [[0, 0, 1000], [1000, 1000, 1000], [2000, 2000, 1000], [3000, 3000, 1000], [4000, 4000, 1000]]);
  for (const sample of samples) assert.equal(sample.data, subtitle.samples[0]!.data);
  assert.equal(subtitle.samples.length, 1);
  assert.equal(subtitle.samples[0]!.duration, 20000);
  assert.equal(budget.getStats().currentMemoryBytes, samples.length * 128);
});

for (const limits of [{ maxMemoryBytes: 8 }, { maxMemoryBytes: 256 }, { maxSamplesPerTrack: 1 }]) {
  it(`releases failed heartbeat allocations (${JSON.stringify(limits)})`, async () => {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(1);
    await assert.rejects(fixSubtitleHeartbeats(doc, fixed, [video], 6, budget), {
      limitName: "maxMemoryBytes" in limits ? "maxMemoryBytes" : "maxSamplesPerTrack"
    });
    assert.equal(budget.getStats().currentMemoryBytes, 1);
  });
}

for (const cancel of [false, true]) {
  it(`preserves ${cancel ? "cancellation" : "CPU failure"} during heartbeat processing`, async () => {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop subtitle heartbeat");
    let checks = 0;
    budget.allocateMemory(1);
    budget.checkCpu = () => {
      if (++checks === 20) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    const longVideo = { ...video, samples: Array.from({ length: 1024 }, (_, index) => ({
      ...video.samples[0]!, pts: index * 1000, dts: index * 1000
    })) };
    await assert.rejects(fixSubtitleHeartbeats(doc, fixed, [longVideo], Infinity, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 1);
  });
}

it("ends overlaps at the next subtitle and never emits a negative duration", async () => {
  const samples = [
    { ...subtitle.samples[0]!, pts: 1000, dts: 1000, duration: 5000 },
    { ...subtitle.samples[0]!, pts: 3000, dts: 3000, duration: 1500 }
  ];
  const result = await fixSubtitleHeartbeats({ ...doc, tracks: [video, { ...subtitle, samples }] },
    new Set([samples]), [video, video], 6, new MediaBudgetTracker());
  assert.deepEqual(result.tracks[1]!.samples.map(sample => [sample.pts, sample.duration]),
    [[1000, 1000], [2000, 1000], [3000, 1000], [4000, 500]]);
});
