import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { tempoAudio } from "./tempo.js";

async function run(channels: number[][], effects: string[], stdin = false, sampleRate = 8000) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate,
    channels: channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** 31))
  }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox",
    args: [...(stdin ? ["-t", "wav", "-"] : ["in.wav"]), "-b", "32", "out.wav", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdin) for (let offset = 0; offset < input.length; offset += 29) yield input.subarray(offset, offset + 29);
    })(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
  expect(pcm.sampleRate).toBe(sampleRate);
  return pcm.channels.map(samples => Array.from(samples, sample => sample * 2 ** 31));
}

// SoX 14.4.2 sox.h SOX_SAMPLE_TO_FLOAT_32BIT rounds to multiples of 128,
// with ties upward. tempo.c flush rounds input frames / factor and pads zeroes.
it.each([
  [65, 128], [-65, -128], [63, 0], [64, 128], [-63, 0], [-64, 0]
])("quantizes one PCM32 sample %i to %i before flushing", async (sample, expected) => {
  expect(await run([[sample]], ["tempo", "0.5", "10", "0", "2"]))
    .toEqual([[expected, 0]]);
});

it.each([0.5, 1, 1.5, 2])("preserves short stereo frames and bypass at factor %s", async factor => {
  const input = [[65, -65, 63, 64, -63, -64], [-64, -63, 64, 63, -65, 65]];
  const quantized = [[128, -128, 0, 128, 0, 0], [0, 0, 128, 0, -128, 128]];
  const length = Math.round(6 / factor);
  const expected = factor === 1 ? input : quantized.map(samples =>
    Array.from({ length }, (_, i) => samples[i] ?? 0));
  expect(await run(input, ["tempo", String(factor), "10", "0", "2"], true, 16000))
    .toEqual(expected);
});

// Recorded from the SoX 14.4.2 tempo.c no-search model: 80-frame segments,
// 24-frame overlap, float32 ramp/products/sum, then SOX_FLOAT_32BIT_TO_SAMPLE.
// Already-aligned inputs isolate output truncation from input quantization.
const overlap = [128, -288, 320, -288, 1834, -3168, 832, -437,
  810, -1568, 576, -373, 1152, -1888, 576, -352,
  1493, -2848, 832, -458, 469, -608, 320, -266];
it.each([false, true])("truncates both overlap signs before the next effect (stdin=%s)", async stdin => {
  const input = Array.from({ length: 97 }, (_, i) => 128 * [1, -1, 2, -2, 17, -31, 8, -4][i % 8]!);
  const output = await run([input, input.map(sample => -sample)],
    ["tempo", "0.5", "10", "0", "3", ...(stdin ? ["remix", "1v2", "2v2"] : [])], stdin);
  expect(output.map(samples => samples.length)).toEqual([194, 194]);
  expect(output.map(samples => samples.slice(56, 80)))
    .toEqual([overlap.map(sample => sample * (stdin ? 2 : 1)), overlap.map(sample => -sample * (stdin ? 2 : 1))]);
  expect(output.map(samples => samples.slice(-8))).toEqual([Array(8).fill(0), Array(8).fill(0)]);
});

it("converts full-scale samples without wrapping and clips the returned PCM32", () => {
  const pcm = { sampleRate: 8000,
    channels: [Float64Array.from([2147483647, 2147483583, -2147483648, -2147483584],
      sample => sample / 2 ** 31)] };
  const output = tempoAudio(pcm, "tempo", ["0.5", "10", "0", "2"], () => {}, () => {}, () => {});
  expect(Array.from(output.channels[0]!, sample => sample * 2 ** 31))
    .toEqual([2147483647, 2147483520, -2147483648, -2147483520, 0, 0, 0, 0]);
});
