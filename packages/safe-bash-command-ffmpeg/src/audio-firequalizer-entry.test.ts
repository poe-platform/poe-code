import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { firequalizerSteps } from "./audio-firequalizer.js";

const recordings: { case: { name: string; samples: number; inputHex: string; args: string[] }; reference: { expectedHex: string } }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/firequalizer-gain-entry.json.gz", import.meta.url))).toString());

// FFmpeg 7.0.2, stereo f32le at 8 kHz. Different floating FFT butterfly
// orders may differ by 2e-6 absolute amplitude; frame counts must match exactly.
for (const { case: input, reference } of recordings) test(input.name, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  let stderr = "";
  let reserved = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const actual = Buffer.from(await readFuseFile(fs, "/out"));
  const expected = Buffer.from(reference.expectedHex, "hex");
  assert.equal(actual.length, (input.samples + 160) * 8);
  assert.equal(actual.length, expected.length);
  for (let offset = 0; offset < expected.length; offset += 4) {
    assert.ok(Math.abs(actual.readFloatLE(offset) - expected.readFloatLE(offset)) <= 2e-6,
      `frame ${Math.floor(offset / 8)}, channel ${offset / 4 % 2}: ${actual.readFloatLE(offset)} != ${expected.readFloatLE(offset)}`);
  }
  assert.equal(reserved, 0);
});

test("accepts gain entries in a named audio graph", async t => {
  const { case: input, reference } = recordings[0]!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  const args = [...input.args];
  const index = args.indexOf("-af");
  args.splice(index, 2, "-filter_complex", `[0:a]${args[index + 1]!.replace("firequalizer=", "firequalizer@eq=")}[out]`, "-map", "[out]");
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const actual = Buffer.from(await readFuseFile(fs, "/out"));
  const expected = Buffer.from(reference.expectedHex, "hex");
  assert.equal(actual.length, expected.length);
  assert.ok(Math.abs(actual.readFloatLE(800) - expected.readFloatLE(800)) <= 2e-6);
});

for (const stop of ["cancel", "budget"] as const) test(`stops active firequalizer processing on ${stop}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = recordings[0]!.case;
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  const controller = new AbortController();
  const reason = new Error(`stop ${stop}`);
  let processing = false, reserved = 0;
  const allocate = MediaBudgetTracker.prototype.allocateMemory;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    allocate.call(this, bytes);
    // 2048-point analysis and 256-point convolution buffers for this recording.
    if (bytes === 2048 * 8 + 256 * 16) {
      processing = true;
      if (stop === "cancel") setImmediate(() => controller.abort(reason));
    }
  });
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    checkBudget() { if (processing && stop === "budget") throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.ok(processing);
  assert.equal(reserved, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const maxMemoryBytes of [0, 512, 2000]) test(`rejects FIR buffers exceeding ${maxMemoryBytes} bytes`, () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes });
  const steps = firequalizerSteps([new Float32Array(16)], 8000, "firequalizer", [], budget);
  assert.throws(() => { while (!steps.next().done) { /* Drain cooperative work. */ } }, /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const options of ["delay=1e10", "accuracy=0", "gain_entry=entry(1000,0);entry(0,-12)", "gain_entry=entry(0,0);entry(0,-12)"]) {
  test(`rejects ${options} without retaining buffers`, () => {
    const budget = new MediaBudgetTracker();
    const steps = firequalizerSteps([new Float32Array(16)], 8000, `firequalizer=${options}`, [], budget);
    assert.throws(() => { while (!steps.next().done) { /* Drain cooperative work. */ } }, /firequalizer:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

test("retains only output audio and frame metadata, including the FIR tail", () => {
  const budget = new MediaBudgetTracker();
  const input = Float32Array.of(0.25, -0.5, 0.125);
  const steps = firequalizerSteps([input], 8000, "firequalizer=gain=0:delay=0", [{ start: 0, end: 3, pts: 7 }], budget);
  let step = steps.next();
  while (!step.done) step = steps.next();
  for (const [index, sample] of [0, 0.25, -0.5, 0.125, 0].entries()) {
    assert.ok(Math.abs(step.value.channels[0]![index]! - sample) <= 2e-6);
  }
  assert.deepEqual(step.value.frames, [{ start: 0, end: 3, pts: 7 }, { start: 3, end: 5, pts: 10 }]);
  assert.equal(budget.getStats().currentMemoryBytes, 5 * 4 + 2 * 32);
});
