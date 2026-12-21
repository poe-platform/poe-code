import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { superstopAudio } from "./audio-asuperstop.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 PCM16 output, also matched by an independent double-precision
// biquad model. Hash every byte, including samples after 32-sample boundaries.
for (const [length, expected] of [
  [65, "3b899d69176fc07c30f8e0299b42334d79a69377f0bffd81e8729ed57be5ee67"],
  [257, "117bee5489b30b368497dbfafa1316f8bb75fce1a99aab6876cc4dbbadadbc1c"],
  [1025, "0566a0620d260bc6e4178875e378d24a8a584c317f888a7f76009e6aee4df5e2"]
] as const) for (const graph of [false, true]) {
  it(`asuperstop matches all ${length} stereo frames (${graph ? "graph" : "simple"})`, async () => {
    const { result, stderr, volume } = await run("asetnsamples=n=32:p=0,asuperstop=centerf=1000:order=4:qfactor=1", length, graph);
    assert.equal(result.exitCode, 0, stderr);
    const pcm = volume.readFileSync("/out") as Buffer;
    assert.equal(pcm.length, length * 4);
    assert.equal(createHash("sha256").update(pcm).digest("hex"), expected);
  });
}

// Recorded upstream FFmpeg WASM float output, encoded as doubles. These cover
// an odd number of biquad sections and the maximum supported filter order.
for (const [order, hash] of [
  [6, "b8de6e91c385bf37c3a56a3299baa003cca43a357679b08f0123d3290f22cc10"],
  [20, "850e1af4d394ad8e1ab745ed826d30b311a357962a764edce3d436d917ffd968"]
] as const) it(`preserves float arithmetic at order ${order} with double output`, async () => {
  const { result, stderr, volume } = await run(
    `aformat=sample_fmts=fltp,asetnsamples=n=3:p=0,asuperstop=centerf=1000:order=${order}:qfactor=1:level=0.7`,
    257, false, "f64le");
  assert.equal(result.exitCode, 0, stderr);
  const pcm = volume.readFileSync("/out") as Buffer;
  assert.equal(pcm.length, 257 * 16);
  assert.equal(createHash("sha256").update(pcm).digest("hex"), hash);
});

it("preserves rate, channels and length in a named graph node", async () => {
  const { result, stderr, volume } = await run("asuperstop@band=1000:4:1:1", 65, true, "wav");
  assert.equal(result.exitCode, 0, stderr);
  const audio = parseWav(volume.readFileSync("/out") as Buffer).tracks[0]!.decodedAudio!;
  assert.equal(audio.sampleRate, 8000);
  assert.equal(audio.channelData.length, 2);
  assert.deepEqual(audio.channelData.map(channel => channel.length), [65, 65]);
});

it("uses native defaults, positional options, and expressions", async () => {
  const defaults = await run("asuperstop");
  const explicit = await run("asuperstop=1000:4:1:1");
  const expressions = await run("asuperstop=centerf=1k:order=4.5:qfactor=2/2:level=2/2");
  for (const actual of [defaults, explicit, expressions]) assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(defaults.volume.readFileSync("/out"), explicit.volume.readFileSync("/out"));
  assert.deepEqual(defaults.volume.readFileSync("/out"), expressions.volume.readFileSync("/out"));
});

for (const option of ["centerf=1", "centerf=1000000", "order=3", "order=21", "qfactor=0", "qfactor=101", "level=-1", "level=2.1", "centerf=NaN", "order=", "unknown=1"]) {
  it(`rejects ${option} without replacing the output`, async () => {
    const { result, stderr, volume } = await run(`asuperstop=${option}`);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /asuperstop/);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

for (const format of ["fltp", "dblp"]) it(`keeps ${format} channel state independent and input level applied once`, async () => {
  const impulse = Float64Array.from({ length: 257 }, (_, i) => i === 0 ? 0.125 : 0);
  const [left, right] = await superstopAudio([impulse, new Float64Array(257)], 8000,
    "asuperstop=1000:20:1:2", format, new MediaBudgetTracker());
  const [reference] = await superstopAudio([impulse.map(value => value * 2)], 8000,
    "asuperstop=1000:20:1:1", format, new MediaBudgetTracker());
  assert.deepEqual(left, reference);
  assert.ok(left!.some(value => value !== 0));
  assert.ok(right!.every(value => value === 0));
  assert.equal(left instanceof Float64Array, format === "dblp");
});

it("bypasses at and above Nyquist, including the level", async () => {
  const channels = [new Float64Array([0.25, -0.5, 0.125])];
  for (const center of [4000, 5000]) {
    assert.equal(await superstopAudio(channels, 8000, `asuperstop=centerf=${center}:level=0`, "dblp", new MediaBudgetTracker()), channels);
  }
});

it("bounds memory and honors cancellation and CPU limits", async () => {
  const channels = [new Float64Array(2048)];
  await assert.rejects(superstopAudio(channels, 8000, "asuperstop", "dblp", new MediaBudgetTracker({ maxMemoryBytes: 128 })), /maxMemoryBytes/);
  await assert.rejects(superstopAudio(channels, 8000, "asuperstop", "dblp", new MediaBudgetTracker(), AbortSignal.abort()));
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) throw new Error("CPU limit reached"); };
  await assert.rejects(superstopAudio(channels, 8000, "asuperstop", "dblp", budget), /CPU limit reached/);
});

async function run(filter: string, length = 65, graph = false, output = "s16le") {
  const input = Buffer.alloc(length * 16);
  for (let i = 0; i < length; i++) {
    input.writeDoubleLE((i % 7 - 3) / 128, i * 16);
    input.writeDoubleLE((i % 11 - 5) / 256, i * 16 + 8);
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", output, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, volume };
}
