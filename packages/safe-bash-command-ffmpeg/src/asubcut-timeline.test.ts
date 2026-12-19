import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { cutSubAudio } from "./audio-asubcut.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from("e02e60f020039cff".repeat(16), "hex");

// Recorded FFmpeg 5.1.4 PCM16: 16-sample frames, at both input rates.
for (const rate of [8000, 16000]) {
  for (const [enable, active] of [
    ["0", [false, false, false, false]],
    ["1", [true, true, true, true]],
    ["mod(n,2)", [false, true, false, true]],
    ["gte(t,0.002)", rate === 8000 ? [false, true, true, true] : [false, false, true, true]],
    ["eq(st(0,ld(0)+1),4)", [false, true, false, false]],
    ["isnan(pos)", [false, false, false, false]],
    ["NaN", [false, false, false, false]],
    ["-0.5", [true, true, true, true]]
  ] as const) it(`asubcut gates complete frames with ${enable} at ${rate} Hz`, async () => {
    const { result, stderr, output } = await run(`asetnsamples=n=16:p=0,asubcut=level=0:enable='${enable}'`, rate);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.concat(active.map((enabled, n) => enabled ? Buffer.alloc(32) : input.subarray(n * 32, (n + 1) * 32))));
  });
}

it("uses shifted timestamps in a named complex-graph instance", async () => {
  const { result, stderr, output } = await run("asetnsamples=n=16:p=0,asetpts=PTS+800,asubcut@cut=20:10:0:enable='gte(t,0.102)'", 8000, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input.subarray(0, 32), Buffer.alloc(96)]));
});

it("retains filter history across bypassed frames without consuming their samples", async () => {
  const control = await run("asubcut", 8000, false, input.subarray(0, 64));
  const actual = await run("asetnsamples=n=16:p=0,asubcut=enable='not(mod(n,2))'");
  assert.equal(control.result.exitCode, 0, control.stderr);
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, Buffer.concat([
    control.output.subarray(0, 32), input.subarray(32, 64),
    control.output.subarray(32, 64), input.subarray(96)
  ]));
});

for (const enable of ["", "unknown", "gte(t)", "1+"]) {
  it(`rejects invalid enable=${enable} without replacing output`, async () => {
    const { result, stderr, output } = await run(`asubcut=enable='${enable}'`);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /asubcut/);
    assert.equal(output.toString(), "KEEP");
  });
}

it("shares one timeline across stereo channels and accepts unavailable packet positions", async () => {
  const samples = Float64Array.from([0.25, -0.5, 0.75, -1]);
  const frames = [0, 1, 2, 3].map(n => ({ start: n, end: n + 1, pts: n, pos: -1 }));
  const output = await cutSubAudio([samples, samples], 8000,
    "asubcut=level=0:enable=eq(st(0,ld(0)+1),4)*isnan(pos)", "pcm_s16le", new MediaBudgetTracker(), undefined, frames);
  for (const channel of output) assert.deepEqual(channel, Float64Array.from([0.25, 0, 0.75, -1]));
});

it("yields and checks cancellation while evaluating long timeline expressions", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel timeline");
  const pending = cutSubAudio([new Float64Array(1)], 8000,
    `asubcut=enable=${"1+".repeat(4096)}1`, "pcm_s16le", new MediaBudgetTracker(), controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

async function run(filter: string, rate = 8000, graph = false, bytes = input) {
  const volume = Volume.fromJSON({ "/out": "KEEP" });
  volume.writeFileSync("/in", bytes);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}
