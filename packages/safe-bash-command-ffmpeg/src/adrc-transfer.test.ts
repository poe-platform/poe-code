import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import fixture from "./fixtures/adrc-transfer.json" with { type: "json" };
import { adrcSteps } from "./audio-adrc.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const { frames, transfer, output } of fixture.cases) {
  it(`adrc transfer=${transfer} matches ${frames} recorded stereo frames`, async () => {
    const { result, stderr, volume } = await run(`adrc=transfer=${transfer}`, frames);
    assert.equal(result.exitCode, 0, stderr);
    const actual = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(output, "base64");
    assert.equal(actual.length, frames * 4);
    assert.deepEqual(actual.subarray(0, 192 * 4), Buffer.alloc(192 * 4));
    for (let i = 0; i < expected.length; i += 2) {
      // Native float FFT rounding can differ by one PCM16 unit.
      assert.ok(Math.abs(actual.readInt16LE(i) - expected.readInt16LE(i)) <= 1,
        `sample ${i / 2}: ${actual.readInt16LE(i)} != ${expected.readInt16LE(i)}`);
    }
    if (transfer === "p") {
      assert.deepEqual(actual.subarray(192 * 4), Buffer.from(fixture.input, "base64").subarray(0, (frames - 192) * 4));
    }
  });
}

it("keeps the delayed signal in a named graph node across partial hops", async () => {
  const simple = await run("adrc", 513);
  const graph = await run("asetnsamples=n=31:p=0,adrc@spectral=transfer=p", 513, true);
  assert.equal(simple.result.exitCode, 0, simple.stderr);
  assert.equal(graph.result.exitCode, 0, graph.stderr);
  assert.equal(graph.volume.readFileSync("/out").length, 513 * 4);
  assert.deepEqual(graph.volume.readFileSync("/out"), simple.volume.readFileSync("/out"));
});

it("keeps silent channel state independent and uses the sample-rate-dependent delay", async () => {
  for (const [rate, delay] of [[8000, 192], [48000, 192], [96000, 384], [192000, 768]] as const) {
    const input = Float64Array.from({ length: delay + 65 }, () => 0.125);
    const { channels } = await processAudio([input, new Float64Array(input.length)], rate,
      "adrc", new MediaBudgetTracker());
    assert.equal(channels[0]!.length, input.length);
    assert.ok(channels[0]!.subarray(0, delay).every(sample => Math.abs(sample) < 1e-7));
    assert.ok(channels[0]!.subarray(delay).every(sample => Math.abs(sample - 0.125) < 1e-7));
    assert.ok(channels[1]!.every(sample => sample === 0));
  }
});

it("reserves working state before allocating or reading channel samples", async () => {
  const input = new Float64Array(512);
  const measured = new MediaBudgetTracker();
  await processAudio([input], 8000, "adrc", measured);
  const guarded = new Proxy(input, { get(target, key) {
    assert.ok(typeof key !== "string" || !Number.isInteger(Number(key)), "read samples before reserving memory");
    return Reflect.get(target, key, target);
  } });
  await assert.rejects(processAudio([guarded], 8000, "adrc",
    new MediaBudgetTracker({ maxMemoryBytes: measured.getStats().peakMemoryBytes - 1 })), /maxMemoryBytes/);
});

it("checks CPU and cancellation at each hop", async () => {
  const input = new Float64Array(512);
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { checks++; };
  await processAudio([input, input], 8000, "adrc", budget);
  assert.ok(checks >= 2 * 512 / 64);

  checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw new Error("CPU exhausted"); };
  await assert.rejects(processAudio([input], 8000, "adrc", budget), /CPU exhausted/);

  const controller = new AbortController();
  checks = 0;
  budget.checkCpu = () => { if (++checks === 3) controller.abort(new Error("stop adrc")); };
  await assert.rejects(processAudio([input], 8000, "adrc", budget, controller.signal), /stop adrc/);
  await assert.rejects(processAudio([input], 8000, "adrc", new MediaBudgetTracker(), AbortSignal.abort()));
});

it("releases scratch memory on completion and all reservations on cancellation or rejection", async () => {
  const input = new Float64Array(512);
  const budget = new MediaBudgetTracker();
  const result = await processAudio([input], 8000, "adrc", budget);
  const retained = result.channels[0]!.byteLength + result.frames.length * 32;
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  const interrupted = adrcSteps([input], 8000, "adrc", [], budget);
  assert.equal(interrupted.next().done, false);
  interrupted.return(undefined as never);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  for (const maxMemoryBytes of [1, retained + 1, budget.getStats().peakMemoryBytes - retained - 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(processAudio([input], 8000, "adrc", limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

async function run(filter: string, frames = 512, graph = false) {
  const pcm = Buffer.from(fixture.input, "base64");
  const input = Buffer.alloc(frames * 16);
  for (let i = 0; i < frames * 2; i++) input.writeDoubleLE(pcm.readInt16LE(i * 2) / 32768, i * 8);
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
      "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

async function processAudio(channels: Float64Array[], rate: number, filter: string, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const steps = adrcSteps(channels, rate, filter, [], budget);
  try {
    signal?.throwIfAborted();
    let step = steps.next();
    while (!step.done) {
      signal?.throwIfAborted();
      step = steps.next();
    }
    return step.value;
  } finally { steps.return(undefined as never); }
}
