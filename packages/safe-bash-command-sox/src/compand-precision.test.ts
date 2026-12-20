import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function run(channels: number[][], effects: string[], stdin = false, sampleRate = 1000) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate,
    channels: channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** 31))
  }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox",
    args: [...(stdin ? ["-t", "wav", "-"] : ["in.wav"]), "-b", "32", "out.wav", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdin) for (let offset = 0; offset < input.length; offset += 31) yield input.subarray(offset, offset + 31);
    })(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  return decodePcm(await readFuseFile(fs, "/out.wav")).channels.map(samples =>
    Array.from(samples, sample => sample * 2 ** 31));
}

// SoX 14.4.2 compand.c assigns each emission to sox_sample_t, truncating
// toward zero. Quantization belongs before the next effect, not in the encoder.
it.each([false, true])("truncates both signs in PCM32 (stdin=%s)", async stdin => {
  const samples = [1, -1, 2, -2, 7, -7, 1000, -1000];
  expect(await run([samples], ["compand", "0,0", "-60,-60,0,0", "-6", "-12", "0"], stdin))
    .toEqual([[0, 0, 1, -1, 3, -3, 501, -501]]);
  expect(await run([samples], ["compand", "0,0", "-60,-60,0,0"], stdin)).toEqual([samples]);
});

it.each(["compand", "mcompand"])("truncates %s before amplification", async effect => {
  const parameters = ["0,0", "-60,-60,0,0", "-6"];
  expect(await run([[1, -3, 7, -7]], [effect,
    ...(effect === "mcompand" ? [parameters.join(" ")] : parameters), "remix", "1v2"]))
    .toEqual([[0, -2, 6, -6]]);
});

it("clips compand emissions before a following attenuation", async () => {
  expect(await run([[1610612736, -1610612736]],
    ["compand", "0,0", "-60,-60,0,0", "6", "gain", "-6.020599913279624"]))
    .toEqual([[1073741824, -1073741824]]);
});

// Compact recorded results from the SoX 14.4.2 compand.c / compandt.c model:
// floating attack/decay envelopes and natural-log soft-knee interpolation,
// followed by signed PCM32 truncation. Delays cover flow, drain, and a buffer
// longer than the input; the final envelope is retained throughout drain.
const stereo = [
  [10737418, -21474836, 214748365, -322122547, 1073741824, -536870912, 10737418, -21474836],
  [21474836, -10737418, 322122547, -214748365, 536870912, -1073741824, 21474836, -10737418]
];
it.each([
  { times: "0.002,0.004", delay: "0", expected: [
    [2404632, -4872328, 48753887, -73167393, 240380851, -120190425, 2403808, -4807616],
    [4809264, -2436164, 73130831, -48778262, 120190425, -240380851, 4807616, -2403808]
  ] },
  { times: "0.002,0.004", delay: "0.003", expected: [
    [2438913, -4807616, 48076170, -72114255, 240380851, -120190425, 2403808, -4807616],
    [4877826, -2403808, 72114255, -48076170, 120190425, -240380851, 4807616, -2403808]
  ] },
  { times: "0.002,0.004", delay: "0.011", expected: [
    [2403808, -4807616, 48076170, -72114255, 240380851, -120190425, 2403808, -4807616],
    [4807616, -2403808, 72114255, -48076170, 120190425, -240380851, 4807616, -2403808]
  ] },
  { times: "0.002,0.004,0.003,0.006", delay: "0", expected: [
    [2405187, -4874214, 49045064, -73459139, 240380851, -120190425, 2403808, -4843721],
    [4807616, -2413832, 72519582, -48542810, 120462631, -240380851, 4807616, -2403808]
  ] },
  { times: "0.002,0.004,0.003,0.006", delay: "0.003", expected: [
    [2448637, -4807616, 48076170, -72114255, 242186104, -121093052, 2421860, -4843721],
    [4854280, -2409252, 72114255, -48076170, 120190425, -240380851, 4807616, -2403808]
  ] },
  { times: "0.002,0.004,0.003,0.006", delay: "0.011", expected: [
    [2421860, -4843721, 48437220, -72655831, 242186104, -121093052, 2421860, -4843721],
    [4807616, -2403808, 72114255, -48076170, 120190425, -240380851, 4807616, -2403808]
  ] }
])("retains floating envelopes with times=$times and delay=$delay", async ({ times, delay, expected }) => {
  expect(await run(stereo, ["compand", times, "6:-60,-60,-20,-30,0,-10", "-3", "-12", delay]))
    .toEqual(expected);
});

// Identity transfer isolates timing admission and FIFO drain from envelope math.
it.each([8000, 16000].flatMap(sampleRate => [0, 17].flatMap(delayFrames => [
  { channelCount: 1, pairs: 1 }, { channelCount: 1, pairs: 2 },
  { channelCount: 2, pairs: 1 }, { channelCount: 2, pairs: 2 }, { channelCount: 2, pairs: 3 }
].map(configuration => ({ ...configuration, sampleRate, delayFrames })))))
("preserves PCM with $channelCount channels, $pairs pairs, $sampleRate Hz, $delayFrames delay frames",
  async ({ channelCount, pairs, sampleRate, delayFrames }) => {
    const samples = [0, 1, -1, 7, -7, 65536, -131072, 536870912, -536870912, 1073741823, -1073741824, 31, -31];
    const channels = [samples, samples.slice().reverse()].slice(0, channelCount);
    const times = Array(pairs).fill("0.01,0.02").join(",");
    expect(await run(channels, ["compand", times, "-60,-60,0,0", "0", "-90", String(delayFrames / sampleRate)],
      false, sampleRate)).toEqual(channels);
  });
