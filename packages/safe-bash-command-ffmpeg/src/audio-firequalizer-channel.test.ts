import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { firequalizerSteps } from "./audio-firequalizer.js";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";

const recordings: { case: { name: string; samples: number; inputHex: string; args: string[] }; reference: { expectedHex: string } }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/firequalizer-channel.json.gz", import.meta.url))).toString());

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

for (const multi of [0, 1]) test(`multi=${multi} uses speaker IDs independently of channel positions`, () => {
  const channels = [Float32Array.of(0.5, -0.25), Float32Array.of(-0.125, 0.75)];
  const budget = new MediaBudgetTracker();
  const steps = firequalizerSteps(channels, 8000,
    `firequalizer=gain=if(eq(chid,2),-12,0):multi=${multi}`,
    [{ start: 0, end: 2, pts: 0 }], budget, [2, 3]);
  let step = steps.next();
  while (!step.done) step = steps.next();
  for (const [c, output] of step.value.channels.entries()) {
    assert.equal(output.length, 162);
    for (let i = 0; i < output.length; i++) {
      const gain = c === 0 || !multi ? 10 ** (-12 / 20) : 1;
      const expected = (channels[c]![i - 80] ?? 0) * gain;
      assert.ok(Math.abs(output[i]! - expected) <= 2e-6, `channel ${c}, sample ${i}`);
    }
  }
  assert.equal(budget.getStats().currentMemoryBytes,
    step.value.channels.reduce((sum, channel) => sum + channel.byteLength, 0) + step.value.frames.length * 32);
});

for (const maxMemoryBytes of [256, 4000, 10000]) test(`multi preserves existing reservations when ${maxMemoryBytes} bytes reject buffers`, () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes });
  budget.allocateMemory(256);
  const steps = firequalizerSteps([new Float32Array(32), new Float32Array(32)], 8000,
    "firequalizer=gain=if(eq(chid,0),-12,0):multi=1", [], budget, [0, 1]);
  assert.throws(() => { while (!steps.next().done) { /* Consume bounded work. */ } }, /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 256);
});

test("multi releases FIR buffers when cancelled during channel processing", () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(256);
  const steps = firequalizerSteps([new Float32Array(4096), new Float32Array(4096)], 8000,
    "firequalizer=gain=if(eq(chid,0),-12,0):multi=1", [], budget, [0, 1]);
  for (let i = 0; i < 50; i++) assert.equal(steps.next().done, false);
  assert.ok(budget.getStats().currentMemoryBytes > 256);
  steps.return(undefined as never);
  assert.equal(budget.getStats().currentMemoryBytes, 256);
});

test("multi checks the CPU budget during processing and releases its buffers on failure", t => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(256);
  let checks = 0;
  const reason = new Error("processing budget exhausted");
  t.mock.method(budget, "checkCpu", () => { if (++checks === 50) throw reason; });
  const steps = firequalizerSteps([new Float32Array(4096), new Float32Array(4096)], 8000,
    "firequalizer=gain=if(eq(chid,0),-12,0):multi=1", [], budget, [0, 1]);
  assert.throws(() => { while (!steps.next().done) { /* Consume bounded work. */ } }, error => error === reason);
  assert.equal(checks, 50);
  assert.equal(budget.getStats().currentMemoryBytes, 256);
});
