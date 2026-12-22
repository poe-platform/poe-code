import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { hilbertSourceSteps } from "./hilbert.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const window of ["hann", "hamming"]) {
  it(`accepts ${window} aliases and positional options without changing float samples`, () => {
    const outputs = [];
    for (const options of [
      `sample_rate=8000:taps=33:nb_samples=11:win_func=${window}`,
      `r=8000:t=33:n=2147483647:w=${window === "hann" ? "hanning" : "2"}`,
      `8000:33:16:${window === "hann" ? "1" : window}`
    ]) {
      const steps = hilbertSourceSteps(options, new MediaBudgetTracker());
      let result = steps.next();
      while (!result.done) result = steps.next();
      outputs.push(result.value.tracks[0]!.decodedAudio!.channelData[0]);
    }
    assert.deepEqual(outputs[1], outputs[0]);
    assert.deepEqual(outputs[2], outputs[0]);
  });
}

it("clips duration while retaining the full window shape and packet timestamps", () => {
  const steps = hilbertSourceSteps("r=8000:t=33:n=11:w=hann", new MediaBudgetTracker(), 0.002);
  let result = steps.next();
  while (!result.done) result = steps.next();
  const track = result.value.tracks[0]!;
  assert.equal(result.value.duration, 16);
  assert.deepEqual(track.samples.map(({ pts, dts, duration }) => [pts, dts, duration]), [[0, 0, 11], [11, 11, 5]]);
  assert.equal(track.decodedAudio!.channelData[0]![0], 0);
  assert.equal(track.decodedAudio!.channelData[0]![15], -0.6305034756660461);
});

for (const window of ["rect", "blackman"]) {
  it(`supports ${window} coefficients with a zero center and even offsets`, () => {
    const steps = hilbertSourceSteps(`t=11:w=${window}`, new MediaBudgetTracker());
    let result = steps.next();
    while (!result.done) result = steps.next();
    const channel = result.value.tracks[0]!.decodedAudio!.channelData[0]!;
    assert.equal(channel.length, 11);
    assert.equal(channel[5], 0);
    assert.equal(channel[3], 0);
    assert.equal(channel[7], 0);
    assert.equal(channel[4], -channel[6]!);
    assert.ok(channel[4]! < -0.5);
  });
}

for (const options of ["t=10", "t=32", "t=65536", "r=0", "r=2147483648", "n=0", "t=NaN", "w=missing", "missing=1"]) {
  it(`rejects invalid options ${options}`, () => {
    const budget = new MediaBudgetTracker();
    assert.throws(() => { for (const ignored of hilbertSourceSteps(options, budget)) { /* consume */ } });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

for (const limits of [
  { maxMemoryBytes: 256 }, { maxMemoryBytes: 1500 }, { maxSamplesPerTrack: 1 },
  { maxDurationSeconds: 0.001 }, { maxCpuMs: -1 }, { maxStreams: 0 }
]) {
  it(`enforces ${JSON.stringify(limits)} and releases only its own reservations`, () => {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(128);
    assert.throws(() => {
      for (const ignored of hilbertSourceSteps("r=8000:t=129:n=11:w=hann", budget)) { /* consume */ }
    }, new RegExp(Object.keys(limits)[0]!));
    assert.equal(budget.getStats().currentMemoryBytes, 128);
  });
}

it("checks work and releases buffers when interrupted within a large packet", () => {
  const budget = new MediaBudgetTracker();
  const steps = hilbertSourceSteps("t=65535:n=2147483647:w=hamming", budget);
  while (budget.getStats().currentMemoryBytes < 500000) assert.equal(steps.next().done, false);
  for (let i = 0; i < 3; i++) assert.equal(steps.next().done, false);
  assert.throws(() => steps.throw(new Error("cancel coefficients")), /cancel coefficients/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("propagates command cancellation without publishing output", async () => {
  const volume = Volume.fromJSON({});
  const controller = new AbortController();
  const pending = executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "lavfi", "-i", "hilbert=t=65535:n=2147483647:w=hann", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  } as never, volume);
  setImmediate(() => controller.abort(new Error("cancel hilbert")));
  await assert.rejects(pending, /cancel hilbert/);
  assert.equal(volume.existsSync("/out"), false);
});
