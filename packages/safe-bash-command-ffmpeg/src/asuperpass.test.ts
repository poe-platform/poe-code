import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { superpassAudio } from "./audio-asuperpass.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 PCM16 output, also matched by an independent double-precision
// biquad model. Hash every byte, including samples after 32-sample boundaries.
for (const [length, expected] of [
  [65, "66d63001bdcc767683e865f25d5fd2d9cbe3a07831cca18ba275dd676dcf3232"],
  [257, "6dc2df6bfcbc4bb2ee6e9a3c863dc3d0d4fe62aba3f409a78794ce5d25a0cffa"],
  [1025, "02b8f9e476f34b303e5584e61fb9ed49d9e17f41962f95b70c263bb76bda12e7"]
] as const) for (const graph of [false, true]) {
  it(`asuperpass matches all ${length} stereo frames (${graph ? "graph" : "simple"})`, async () => {
    const { result, stderr, volume } = await run("asetnsamples=n=32:p=0,asuperpass=centerf=1000:order=4:qfactor=1", length, graph);
    assert.equal(result.exitCode, 0, stderr);
    const pcm = volume.readFileSync("/out") as Buffer;
    assert.equal(pcm.length, length * 4);
    assert.equal(createHash("sha256").update(pcm).digest("hex"), expected);
  });
}

it("preserves rate, channels and length in a named graph node", async () => {
  const { result, stderr, volume } = await run("asuperpass@band=1000:4:1:1", 65, true, "wav");
  assert.equal(result.exitCode, 0, stderr);
  const audio = parseWav(volume.readFileSync("/out") as Buffer).tracks[0]!.decodedAudio!;
  assert.equal(audio.sampleRate, 8000);
  assert.equal(audio.channelData.length, 2);
  assert.deepEqual(audio.channelData.map(channel => channel.length), [65, 65]);
});

it("uses native defaults, positional options, and expressions", async () => {
  const defaults = await run("asuperpass");
  const explicit = await run("asuperpass=1000:4:1:1");
  const expressions = await run("asuperpass=centerf=1k:order=4.5:qfactor=2/2:level=2/2");
  for (const actual of [defaults, explicit, expressions]) assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(defaults.volume.readFileSync("/out"), explicit.volume.readFileSync("/out"));
  assert.deepEqual(defaults.volume.readFileSync("/out"), expressions.volume.readFileSync("/out"));
});

for (const option of ["centerf=1", "centerf=1000000", "order=3", "order=21", "qfactor=0", "qfactor=101", "level=-1", "level=2.1", "centerf=NaN", "order=", "unknown=1"]) {
  it(`rejects ${option} without replacing the output`, async () => {
    const { result, stderr, volume } = await run(`asuperpass=${option}`);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /asuperpass/);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

for (const format of ["fltp", "dblp"]) it(`keeps ${format} channel state independent and input level applied once`, async () => {
  const impulse = Float64Array.from({ length: 257 }, (_, i) => i === 0 ? 0.125 : 0);
  const [left, right] = await superpassAudio([impulse, new Float64Array(257)], 8000,
    "asuperpass=1000:20:1:2", format, new MediaBudgetTracker());
  const [reference] = await superpassAudio([impulse.map(value => value * 2)], 8000,
    "asuperpass=1000:20:1:1", format, new MediaBudgetTracker());
  assert.deepEqual(left, reference);
  assert.ok(left!.some(value => value !== 0));
  assert.ok(right!.every(value => value === 0));
  assert.equal(left instanceof Float64Array, format === "dblp");
});

it("bypasses at and above Nyquist, including the level", async () => {
  const channels = [new Float64Array([0.25, -0.5, 0.125])];
  for (const center of [4000, 5000]) {
    assert.equal(await superpassAudio(channels, 8000, `asuperpass=centerf=${center}:level=0`, "dblp", new MediaBudgetTracker()), channels);
  }
});

it("bounds memory and honors cancellation and CPU limits", async () => {
  const channels = [new Float64Array(2048)];
  await assert.rejects(superpassAudio(channels, 8000, "asuperpass", "dblp", new MediaBudgetTracker({ maxMemoryBytes: 128 })), /maxMemoryBytes/);
  await assert.rejects(superpassAudio(channels, 8000, "asuperpass", "dblp", new MediaBudgetTracker(), AbortSignal.abort()));
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) throw new Error("CPU limit reached"); };
  await assert.rejects(superpassAudio(channels, 8000, "asuperpass", "dblp", budget), /CPU limit reached/);
});

async function run(filter: string, length = 65, graph = false, format = "s16le") {
  const input = Buffer.alloc(length * 16);
  for (let i = 0; i < length; i++) {
    input.writeDoubleLE((i % 7 - 3) / 128, i * 16);
    input.writeDoubleLE((i % 11 - 5) / 256, i * 16 + 8);
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", format, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, volume };
}
