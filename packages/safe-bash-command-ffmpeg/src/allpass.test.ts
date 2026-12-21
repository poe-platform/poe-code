import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { passAudio } from "./audio-pass.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 PCM16 references, independently checked using the normalized
// allpass recurrence. Each input frame has different left/right periodic samples.
for (const [frames, digest] of [
  [65, "96f158a166c824db25dcbd3f0cd1b05eaae3e6a28b0fae4d13c38dc473fb71b6"],
  [257, "9b5ab52672627bf7a05c460c3ee241254bf72afdb6af225956ba6f360ddc5a81"],
  [1025, "0d548a085cea8b6ad53ae8ff70a85f12778730885fb19329bb0ab1666b21bf4b"]
] as const) {
  it(`preserves stereo allpass history across 32-sample frames (${frames} samples)`, async () => {
    const input = Buffer.alloc(frames * 16);
    for (let i = 0; i < frames; i++) {
      input.writeDoubleLE((i % 7 - 3) / 128, i * 16);
      input.writeDoubleLE((i % 11 - 5) / 256, i * 16 + 8);
    }
    const { result, stderr, output } = await run(input, "f64le", "asetnsamples=n=32:p=0,allpass=f=1000:t=q:w=0.5");
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, frames * 4);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
  });
}

// Recorded FFmpeg 7.0.2 output for separate 0.25 impulses in each channel.
const impulse = Buffer.alloc(64 * 4);
impulse.writeInt16LE(8192, 0);
impulse.writeInt16LE(8192, 7 * 4 + 2);
for (const [filter, digest] of [
  ["allpass=frequency=625:width=0.7", "c4415e8ab9f44f3095e75a3e4910658ad8b0739656db14a1fa5c4bc026996a72"],
  ["allpass", "5c94ca94d47e5a874906d2afc10dc88e220bdf35d55d5c86172a514f6eba991b"],
  ["allpass=frequency=625:width=0.7:mix=0", "fae8179033957fe073b2eb942907bd98d8828af8ea3a434de71d985f9b033586"],
  ["allpass=frequency=625:width=0.7:mix=0.25", "1b5f36a65b223bfdae2077faac5ed927e9400aa49962a0ea378f2fae06756634"],
  ["allpass=frequency=625:width=0.7:m=0.25", "1b5f36a65b223bfdae2077faac5ed927e9400aa49962a0ea378f2fae06756634"],
  ["allpass=frequency=625:width=0.7:channels=FL", "564be5d3d584e1701980b693ccc27887c609e3b4e19adc6dd71997cc97fe834e"],
  ["allpass=frequency=625:width=0.7:c=FL", "564be5d3d584e1701980b693ccc27887c609e3b4e19adc6dd71997cc97fe834e"],
  ["allpass=frequency=625:width=0.7:normalize=1", "c4415e8ab9f44f3095e75a3e4910658ad8b0739656db14a1fa5c4bc026996a72"],
  ["allpass=frequency=625:width=0.7:n=1", "c4415e8ab9f44f3095e75a3e4910658ad8b0739656db14a1fa5c4bc026996a72"],
  ["allpass=frequency=625:width=0.7:transform=tdii", "c4415e8ab9f44f3095e75a3e4910658ad8b0739656db14a1fa5c4bc026996a72"],
  ["allpass=frequency=625:width=0.7:a=tdii", "c4415e8ab9f44f3095e75a3e4910658ad8b0739656db14a1fa5c4bc026996a72"],
  ["allpass=frequency=625:width=0.7:precision=f32", "17055a5a7c1bd2bad76176714a510ca86864e224e5e9e5f8a4e217a4ab621eed"],
  ["allpass=frequency=625:width=0.7:r=f32", "17055a5a7c1bd2bad76176714a510ca86864e224e5e9e5f8a4e217a4ab621eed"],
  ["allpass=width=0.7:frequency=1300", "4552e55636307a79621df5049aa84caa3323e1232f643ad76da898d0a459b38f"],
  ["allpass=width=0.7:f=1300", "4552e55636307a79621df5049aa84caa3323e1232f643ad76da898d0a459b38f"],
  ["allpass=frequency=625:width=0.7:width_type=o", "30d9761bf0484dba8d24ecf21c43daf400a1885b65f6e572d6813c994f423133"],
  ["allpass=frequency=625:width=0.7:t=o", "30d9761bf0484dba8d24ecf21c43daf400a1885b65f6e572d6813c994f423133"],
  ["allpass=frequency=625:width=1.4", "8d0af7fe0b18712102e3471809dffb28ea126651a00663fe5b9407869f93cf58"],
  ["allpass=frequency=625:w=1.4", "8d0af7fe0b18712102e3471809dffb28ea126651a00663fe5b9407869f93cf58"],
  ["allpass=frequency=625:width=0.7:order=1", "5e328a701ec36eb6df247a06841fb26359978bfa04fc062d663ffe789763ebab"],
  ["allpass=frequency=625:width=0.7:o=1", "5e328a701ec36eb6df247a06841fb26359978bfa04fc062d663ffe789763ebab"]
] as const) {
  it(`matches native PCM for ${filter}`, async () => {
    const { result, stderr, output } = await run(impulse, "s16le", filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
  });
}

it("supports named allpass nodes and positional options in a graph, preserving rate and channels", async () => {
  const { result, stderr, output } = await run(impulse, "s16le", "allpass@phase=625:q:0.7:1:all:0:1:di:auto", true, "wav");
  assert.equal(result.exitCode, 0, stderr);
  const audio = parseWav(output).tracks[0]!.decodedAudio!;
  assert.equal(audio.sampleRate, 8000);
  assert.equal(audio.channelData.length, 2);
  assert.equal(audio.channelData[0]!.length, 64);
  const pcm = Buffer.alloc(64 * 4);
  for (let i = 0; i < 64; i++) for (let c = 0; c < 2; c++) pcm.writeInt16LE(audio.channelData[c]![i]! * 32768, i * 4 + c * 2);
  assert.equal(createHash("sha256").update(pcm).digest("hex"), "5e328a701ec36eb6df247a06841fb26359978bfa04fc062d663ffe789763ebab");
});

for (const option of ["f=-1", "w=-1", "o=3", "m=2", "p=1", "b=32", "unknown=1"]) {
  it(`rejects allpass ${option} without replacing output`, async () => {
    const { result, output } = await run(impulse, "s16le", `allpass=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
  });
}

it("bounds allpass memory and honors cancellation", async () => {
  await assert.rejects(passAudio([new Float64Array(64)], 8000, "allpass", "dbl",
    new MediaBudgetTracker({ maxMemoryBytes: 64 })), /maxMemoryBytes/);
  await assert.rejects(passAudio([new Float64Array(64)], 8000, "allpass", "dbl",
    new MediaBudgetTracker(), AbortSignal.abort()));
});

async function run(input: Buffer, inputFormat: string, filter: string, graph = false, format = "s16le") {
  const fs = Volume.fromJSON({ "/in.raw": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", inputFormat, "-ar", "8000", "-ac", "2", "-i", "/in.raw",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", format, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, fs);
  return { result, stderr, output: fs.readFileSync("/out") as Buffer };
}
