import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { paceAudioInput } from "./input-pacing.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: 1.5 seconds of mono PCM at 8 kHz, 512-sample packets.
// Recorded elapsed times: -re / -readrate 1 ~976 ms; -readrate 2 ~516 ms.
// The controlled clock omits scheduling overhead: 972 ms and 512 ms.
const input = Buffer.alloc(24000);
const output = Buffer.alloc(input.length);
for (let i = 0; i < input.length / 2; i++) {
  input.writeInt16LE(2 * (i % 512 - 256), i * 2);
  output.writeInt16LE(i % 512 - 256, i * 2);
}
const inputArgs = ["-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in"];

function clock(t: TestContext) {
  let now = 0;
  const waits: number[] = [];
  t.mock.method(Date, "now", () => Math.round(now));
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    if (delay > 0) waits.push(delay);
    now += delay;
    queueMicrotask(callback);
    return 0;
  });
  return waits;
}

async function run(options: string[], extra: string[] = [], signal = new AbortController().signal,
  limits?: FfmpegCommandsOptions["limits"], volume = Volume.fromJSON({ "/in": input, "/out": "keep" })) {
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", ...options, ...inputArgs, ...extra,
      "-af", "volume=0.5", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume };
}

for (const [options, elapsed] of [
  [[], 0], [["-readrate", "0"], 0], [["-re"], 972], [["-readrate", "1"], 972],
  [["-readrate", "2"], 512], [["-readrate", "2", "-re"], 512],
  [["-re", "-readrate", "2"], 512], [["-readrate", "0", "-re"], 972]
] as const) {
  it(`paces ${options.join(" ") || "control"} while preserving PCM`, async t => {
    const waits = clock(t);
    const result = await run([...options]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), output);
    assert.equal(Math.round(waits.reduce((sum, delay) => sum + delay, 0)), elapsed);
    if (elapsed) assert.equal(Math.round(waits[0]!), 12); // 512 ms minus the default 500 ms burst.
  });
}

it("does not delay audio within the default initial burst", async t => {
  const waits = clock(t);
  const result = await run(["-re"], [], undefined, undefined,
    Volume.fromJSON({ "/in": input.subarray(0, 8000) }));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(waits, []);
  assert.deepEqual(result.volume.readFileSync("/out"), output.subarray(0, 8000));
});

it("resets pacing options at the next input", async t => {
  const waits = clock(t);
  const result = await run(["-re", "-t", "0.25"], [...inputArgs, "-map", "1:a"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), output);
  assert.deepEqual(waits, []);
});

it("cancels a pending pacing timer without replacing output", async t => {
  const controller = new AbortController();
  const reason = new Error("stop input pacing");
  t.mock.method(Date, "now", () => 0);
  t.mock.method(performance, "now", () => 0);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    queueMicrotask(() => delay > 0 ? controller.abort(reason) : callback());
    return 123;
  });
  const clear = t.mock.method(globalThis, "clearTimeout", () => {});
  const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
  await assert.rejects(run(["-re"], [], controller.signal, undefined, volume), error => error === reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === 123));
});

it("continues enforcing CPU limits during pacing", async t => {
  const waits = clock(t);
  const result = await run(["-re"], [], undefined, { maxCpuMs: 100 });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxCpuMs/);
  assert.ok(waits.length > 0);
  assert.equal(result.volume.readFileSync("/out", "utf8"), "keep");
});

it("paces only the requested output duration", async t => {
  const waits = clock(t);
  const result = await run(["-re"], ["-t", "0.25"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(waits, []);
  assert.deepEqual(result.volume.readFileSync("/out"), output.subarray(0, 4000));
});

it("does not restart the input clock for a second output", async t => {
  const waits = clock(t);
  const result = await run(["-re"], ["-af", "volume=0.5", "-f", "s16le", "/first"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Math.round(waits.reduce((sum, delay) => sum + delay, 0)), 972);
  assert.deepEqual(result.volume.readFileSync("/first"), output);
  assert.deepEqual(result.volume.readFileSync("/out"), output);
});

it("bounds long waits and releases pacing memory on budget failure", async t => {
  const waits = clock(t);
  const source = parseWav(encodeWav({ sampleRate: 8000, channels: [new Float64Array(12000)] }));
  const track = source.tracks[0]!;
  // A sparse audio packet forces a long sleep without allocating a long fixture.
  const doc = { ...source, tracks: [{ ...track, samples: [track.samples[0]!, { ...track.samples[1]!, dts: 80000 }] }] };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128, maxCpuMs: 500 });
  await assert.rejects(paceAudioInput(doc, 1, 0, Infinity, budget), { limitName: "maxCpuMs" });
  assert.deepEqual(waits, [1000]);
  assert.equal(budget.getStats().peakMemoryBytes, 128);
  assert.equal(budget.getStats().currentMemoryBytes, 0);

  const denied = new MediaBudgetTracker({ maxMemoryBytes: 127 });
  await assert.rejects(paceAudioInput(doc, 1, 0, Infinity, denied), { limitName: "maxMemoryBytes" });
  assert.equal(denied.getStats().currentMemoryBytes, 0);
});
