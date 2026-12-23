import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function run(channels: number[][], effects: string[], bits: 16 | 32 = 32) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000,
    channels: channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** 31))
  }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: ["-D", "in.wav", "-b", String(bits), "out.wav", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(Buffer.concat(stderr).toString()).toBe("");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
  expect(pcm.sampleRate).toBe(8000);
  return pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** (bits - 1)));
}

// Recorded SoX 14.4.2 output. Quarter attenuation avoids half-integer ties:
// +/-0.75, 1.75, 2.75, 3.75 become integer PCM32 before the following FIR.
const input = [3, -3, 7, -7, 11, -11, 15, -15];
const emitted = [1, -1, 2, -2, 3, -3, 4, -4];
const recovered = [4, -4, 8, -8, 12, -12, 16, -16];

it("rounds FIR output before the next FIR", async () => {
  expect(await run([input], ["fir", "0", ".25", "0", "fir", "0", "4", "0"]))
    .toEqual([recovered]);
});

it("rounds stereo channels independently", async () => {
  expect(await run([input, input.slice().reverse()],
    ["fir", "0", ".25", "0", "fir", "0", "4", "0"]))
    .toEqual([recovered, recovered.slice().reverse()]);
});

it("matches single-stage emission and separately encoded intermediate samples", async () => {
  expect(await run([input], ["fir", "0", ".25", "0"])).toEqual([emitted]);
  expect(await run([emitted], ["fir", "0", "4", "0"])).toEqual([recovered]);
});

it("preserves exact PCM16 attenuation and recovery", async () => {
  const samples = [4, -4, 8, -8, 12, -12, 16, -16].map(sample => sample * 65536);
  expect(await run([samples], ["fir", "0", ".25", "0"], 16)).toEqual([emitted]);
  expect(await run([samples], ["fir", "0", ".25", "0", "fir", "0", "4", "0"], 16))
    .toEqual([recovered]);
});
