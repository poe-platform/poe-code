import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { filterAudio } from "./filter.js";

vi.mock("./filter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./filter.js")>();
  return { ...actual, filterAudio: vi.fn(actual.filterAudio) };
});
vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.clearAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, channels = [[0.25, 0, 0, 0]]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: channels.map((channel) => Float64Array.from(channel)) }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 biquads.c filter_BPF_SPK and band.h; recorded analytic impulse.
// At 2000 Hz with 2000 Hz width, a2 = exp(-pi/2), a1 = 0, b0 = 1-a2.
it.each([
  { args: ["trim", "0", "4s", "band", "2000", "2000h"], expected: [0.19803010591230952, 0, -0.041166414521747415, 0] },
  { args: ["band", "2k", "2000"], expected: [0.19803010591230952, 0, -0.041166414521747415, 0] },
  { args: ["band", "2000", "2k"], expected: [0.19803010591230952, 0, -0.041166414521747415, 0] },
  { args: ["band", "2000", "1q"], expected: [0.19803010591230952, 0, -0.041166414521747415, 0] },
  { args: ["trim", "0", "4s"], expected: [0.25, 0, 0, 0] }
])("renders the recorded band impulse or trim control: $args", async ({ args, expected }) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(4);
  expected.forEach((sample, index) => expect(Math.abs(pcm.channels[0]![index]! - sample)).toBeLessThanOrEqual(2 ** -24));
});

it("keeps filter state independent for each channel", async () => {
  const result = await run(["band", "2000", "2000h"], {}, [[0.25, 0, 0, 0], [0, 0.25, 0, 0]]);
  expect(result.exitCode, result.stderr).toBe(0);
  const pcm = decodePcm(result.bytes);
  expect(pcm.channels).toHaveLength(2);
  const expected = [[0.19803010591230952, 0, -0.041166414521747415, 0], [0, 0.19803010591230952, 0, -0.041166414521747415]];
  expected.forEach((channel, c) => channel.forEach((sample, i) =>
    expect(Math.abs(pcm.channels[c]![i]! - sample)).toBeLessThanOrEqual(2 ** -24)));
});

it.each([
  ["NaN", "1q"], ["Infinity", "1q"], ["4000", "1q"], ["0", "1q"],
  ["2000", "NaNq"], ["2000", "Infinityq"], ["2000", "0q"], ["2000", "-1q"],
  ["2000", "1e300o"], ["2000", "1e300h"], ["2000", "1e300k"], ["-n", "2000"], ["-1", "2000"], ["2000", "1q", "extra"]
])("rejects invalid band parameters %j %j without replacing output", async (...args) => {
  const result = await run(["band", ...args]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 30 }, error: "work limit" }
])("rejects $error before filtering or publishing", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "band", "2000", "2000h"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(filterAudio).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects the output byte budget before encoding or publishing", async () => {
  const result = await run(["band", "2000", "2000h"], { maxOutputBytes: 59 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([64, 65])("retains the channel cap for %i channels", async (count) => {
  const result = await run(["band", "2000", "2000h"], {}, Array.from({ length: count }, () => [0.25]));
  expect(result.exitCode).toBe(count === 64 ? 0 : 1);
  if (count === 64) expect(decodePcm(result.bytes).channels).toHaveLength(64);
  else {
    expect(result.stderr).toContain("sample limit");
    expect(filterAudio).not.toHaveBeenCalled();
    expect(encodeWav).not.toHaveBeenCalled();
  }
});
