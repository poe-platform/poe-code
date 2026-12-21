import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { parsePassOptions, passAudio } from "./audio-pass.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 PCM16 output, also matched by an independent double-precision
// biquad model. Hash every byte, including samples after 32-sample boundaries.
for (const [length, expected] of [
  [65, "058a56fee31a904be31f97b30679d925fd6e812974993d8ac6898c44bdeb3a8b"],
  [257, "da03da6e7f26e77704975877949939c9fca889fb6a92e5d353a3110002bb5e7f"],
  [1025, "c0b14b697c8a053415f92bf28d4a6c8fa80feef3f0a3ad8e9ab8f2673fefd2a1"]
] as const) {
  it(`tiltshelf matches all ${length} stereo frames`, async () => {
    const { result, stderr, volume } = await run("asetnsamples=n=32:p=0,tiltshelf=f=1000:t=q:w=0.5:g=6", length);
    assert.equal(result.exitCode, 0, stderr);
    const pcm = volume.readFileSync("/out") as Buffer;
    assert.equal(pcm.length, length * 4);
    assert.equal(createHash("sha256").update(pcm).digest("hex"), expected);
  });
}

it("preserves rate, channels and length in a named graph node", async () => {
  const { result, stderr, volume } = await run("tiltshelf@tone=1000:q:0.5:6", 65, true, "wav");
  assert.equal(result.exitCode, 0, stderr);
  const audio = parseWav(volume.readFileSync("/out") as Buffer).tracks[0]!.decodedAudio!;
  assert.equal(audio.sampleRate, 8000);
  assert.equal(audio.channelData.length, 2);
  assert.deepEqual(audio.channelData.map(channel => channel.length), [65, 65]);
});

it("uses native defaults and applies named commands in complex graphs", async () => {
  const defaults = parsePassOptions("tiltshelf");
  assert.equal(defaults.frequency, 3000);
  assert.equal(defaults.width, 0.5);
  assert.equal(defaults.gain, 0);
  assert.equal(defaults.poles, 2);
  const { result, stderr, volume } = await run(
    "asetnsamples=n=32:p=0,asendcmd=c='0 tiltshelf@tone g 6',tiltshelf@tone=f=1000:t=q:w=0.5", 65, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(createHash("sha256").update(volume.readFileSync("/out") as Buffer).digest("hex"),
    "058a56fee31a904be31f97b30679d925fd6e812974993d8ac6898c44bdeb3a8b");
});

it("applies tilt scaling in the zero-delay transform", async () => {
  const { result, stderr, volume } = await run("tiltshelf=f=1000:t=q:w=0.5:g=6:a=zdf");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(createHash("sha256").update(volume.readFileSync("/out") as Buffer).digest("hex"),
    "058a56fee31a904be31f97b30679d925fd6e812974993d8ac6898c44bdeb3a8b");
});

for (const option of ["f=-1", "w=-1", "g=901", "p=3", "m=2", "unknown=1"]) {
  it(`rejects invalid tiltshelf ${option} without replacing output`, async () => {
    const { result, volume } = await run(`tiltshelf=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("bounds memory and honors cancellation and CPU limits", async () => {
  const channels = [new Float64Array(2048)];
  await assert.rejects(passAudio(channels, 8000, "tiltshelf=g=6", "dblp", new MediaBudgetTracker({ maxMemoryBytes: 128 })), /maxMemoryBytes/);
  await assert.rejects(passAudio(channels, 8000, "tiltshelf=g=6", "dblp", new MediaBudgetTracker(), AbortSignal.abort()));
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) throw new Error("CPU limit reached"); };
  await assert.rejects(passAudio(channels, 8000, "tiltshelf=g=6", "dblp", budget), /CPU limit reached/);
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
