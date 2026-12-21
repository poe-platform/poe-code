import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { passAudio } from "./audio-pass.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const coefficients = "a0=1:a1=-0.25:a2=0.125:b0=0.5:b1=0.25:b2=0.125";

// FFmpeg 7.0.2 and an independent Python recurrence agree byte-for-byte.
for (const [length, hash] of [
  [65, "75252a1cd979268e8f3fb30e510d8f897351951c4d71753ea78098ec99613719"],
  [257, "0ac541dbc73af9c595af85474900d0928112e83487754bfd2a2451bb1ab2b4ff"],
  [1025, "26f0fd4f0cd14813b5d3fac40baf2af40387000c4ba87d8c7b0bc7b884f9a488"]
] as const) {
  it(`keeps independent biquad channel history across 32-sample frames (${length} samples)`, async () => {
    const { result, stderr, output } = await run(`asetnsamples=n=32:p=0,biquad=${coefficients}`, length);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, length * 4);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

it("normalizes by a0 and supports positional coefficients in complex graphs", async () => {
  const { result, stderr, output } = await run("biquad@one=2:-0.5:0.25:1:0.5:0.25", 65, true, "wav");
  assert.equal(result.exitCode, 0, stderr);
  const audio = parseWav(output).tracks[0]!.decodedAudio!;
  assert.equal(audio.sampleRate, 8000);
  assert.equal(audio.channelData.length, 2);
  const expected = await run(`biquad=${coefficients}`);
  for (let channel = 0; channel < 2; channel++) {
    assert.deepEqual(Array.from(audio.channelData[channel]!, value => value * 32768),
      Array.from({ length: 65 }, (_, n) => expected.output.readInt16LE((n * 2 + channel) * 2)));
  }
});

for (const [filter, gain] of [["biquad", 0], ["biquad=b0=1", 1], ["biquad=b0=0.25:normalize=1", 1], ["biquad=m=0", 1]] as const) {
  it(`applies ${filter}`, async () => {
    const { result, stderr, output } = await run(filter);
    assert.equal(result.exitCode, 0, stderr);
    for (let n = 0; n < 65; n++) {
      assert.equal(output.readInt16LE(n * 4), (n % 7 - 3) * 256 * gain || 0);
      assert.equal(output.readInt16LE(n * 4 + 2), (n % 11 - 5) * 128 * gain || 0);
    }
  });
}

for (const option of ["a0=NaN", "a1=2147483648", "b2=-2147483649", "b0=Infinity", "f=500", "p=1", "mix=2"]) {
  it(`rejects invalid biquad ${option} without replacing output`, async () => {
    const { result, fs } = await run(`biquad=${option}`, 65, false, "s16le", "/out.raw");
    assert.notEqual(result.exitCode, 0);
    assert.equal(fs.readFileSync("/out.raw", "utf8"), "KEEP");
  });
}

// Recorded FFmpeg 7.0.2 stereo PCM16 impulses at samples 0 (left) and 7 (right).
for (const [filter, expected] of [
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025", [4505, 0, 2580, 0, 528, 0, -99, 0, -82, 0, -14, 0, 3, 0, 2, 4505, 0, 2580, 0, 528, 0, -99, 0, -82, 0, -14, 0, 3, 0, 2]],
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025:mix=0.25", [7270, 0, 645, 0, 132, 0, -24, 0, -20, 0, -3, 0, 0, 0, 0, 7270, 0, 645, 0, 132, 0, -24, 0, -20, 0, -3]],
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025:channels=FL", [4505, 0, 2580, 0, 528, 0, -99, 0, -82, 0, -14, 0, 3, 0, 2, 8192]],
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025:normalize=1", [4971, 0, 2847, 0, 583, 0, -109, 0, -91, 0, -16, 0, 4, 0, 2, 4971, 0, 2847, 0, 583, 0, -109, 0, -91, 0, -16, 0, 4, 0, 2]],
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025:transform=tdii", [4505, 0, 2580, 0, 528, 0, -99, 0, -82, 0, -14, 0, 3, 0, 2, 4505, 0, 2580, 0, 528, 0, -99, 0, -82, 0, -14, 0, 3, 0, 2]],
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025:precision=f32", [4506, 0, 2580, 0, 528, 0, -100, 0, -83, 0, -15, 0, 4, 0, 3, 4506, 0, 2580, 0, 528, 0, -100, 0, -83, 0, -15, 0, 4, 0, 3]],
  ["biquad=a0=1:a1=-0.3:a2=0.1:b0=0.55:b1=0.15:b2=0.025:blocksize=32", [3326, 1, 1580, 2, 254, -6, -81, -49, -49, -81, -6, 254, 2, 1580, 1, 3326, 0, 1580, 0, 254, 0, -81, 0, -49, 0, -6, 0, 2, 0, 1]]
] as const) {
  it(`matches native impulse options ${filter}`, async () => {
    const channels = [new Float64Array(64), new Float64Array(64)];
    channels[0]![0] = channels[1]![7] = 0.25;
    const result = await passAudio(channels, 8000, filter, "s16", new MediaBudgetTracker());
    const output = Array.from({ length: 128 }, (_, n) =>
      Math.round(result.channels[n % 2]![Math.floor(n / 2)]! * 32768) || 0);
    assert.deepEqual(output, [...expected, ...Array<number>(128 - expected.length).fill(0)]);
  });
}

it("uses the supplied ZDF coefficients without a0 or DC normalization", async () => {
  const result = await passAudio([Float64Array.of(1, 0, 0)], 8000,
    "biquad=a0=0.5:a1=0.25:a2=0.125:b0=0.5:b1=0.25:b2=0.125:a=zdf:n=1:r=f64", "dbl",
    new MediaBudgetTracker());
  assert.deepEqual(Array.from(result.channels[0]!), [0.578125, 0.08984375, 0.0009765625]);
});

it("bounds biquad memory and honors cancellation", async () => {
  await assert.rejects(passAudio([new Float64Array(64)], 8000, `biquad=${coefficients}`, "dbl",
    new MediaBudgetTracker({ maxMemoryBytes: 64 })), /maxMemoryBytes/);
  await assert.rejects(passAudio([new Float64Array(64)], 8000, `biquad=${coefficients}`, "dbl",
    new MediaBudgetTracker(), AbortSignal.abort()));
});

async function run(filter: string, length = 65, graph = false, format = "s16le", destination = "pipe:1") {
  const input = Buffer.alloc(length * 16);
  for (let n = 0; n < length; n++) {
    input.writeDoubleLE((n % 7 - 3) / 128, n * 16);
    input.writeDoubleLE((n % 11 - 5) / 256, n * 16 + 8);
  }
  const fs = Volume.fromJSON({ "/in": input, "/out.raw": "KEEP" });
  const chunks: Buffer[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in", ...(graph
      ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", format, destination],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(data: Uint8Array) { chunks.push(Buffer.from(data)); } },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, fs);
  return { fs, result, stderr, output: Buffer.concat(chunks) };
}
