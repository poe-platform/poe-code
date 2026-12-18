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

// SoX 14.4.2 src/biquad.c: coefficients b0 b1 b2 a0 a1 a2,
// normalized by a0, with zero initial state and no drain tail.
it.each([
  { args: ["trim", "0", "4s", "biquad", ".5", "0", "0", "1", "0", "0"], expected: [0.125, 0, 0, 0] },
  { args: ["biquad", "1", "0", "0", "2", "0", "0"], expected: [0.125, 0, 0, 0] },
  { args: ["biquad", "1", ".5", ".25", "1", "-.5", ".25"], expected: [0.25, 0.25, 0.125, 0] },
  { args: ["trim", "0", "4s"], expected: [0.25, 0, 0, 0] }
])("renders exact biquad coefficients or trim control: $args", async ({ args, expected }) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect(Array.from(pcm.channels[0]!)).toEqual(expected);
});

it("keeps recursive biquad state independent for each channel", async () => {
  const result = await run(["biquad", "1", "0", "0", "1", "-.5", "0"], {}, [[0.25, 0, 0, 0], [0, 0.25, 0, 0]]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels.map((channel) => Array.from(channel))).toEqual([
    [0.25, 0.125, 0.0625, 0.03125], [0, 0.25, 0.125, 0.0625]
  ]);
});

it.each([
  [], ["1", "0", "0", "1", "0"], ["1", "0", "0", "1", "0", "0", "0"],
  ["1", "0", "0", "0", "0", "0"], ["NaN", "0", "0", "1", "0", "0"],
  ["1", "Infinity", "0", "1", "0", "0"], ["1", "0", "0", "1", "0", "-Infinity"],
  ["1e308", "0", "0", "1e-308", "0", "0"]
])("rejects invalid biquad coefficients %j without replacing output", async (...args) => {
  const result = await run(["biquad", ...args]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 30 }, error: "work limit" }
])("rejects $error before filtering or publishing", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "biquad", ".5", "0", "0", "1", "0", "0"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(filterAudio).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects the output byte budget before encoding or publishing", async () => {
  const result = await run(["biquad", ".5", "0", "0", "1", "0", "0"], { maxOutputBytes: 59 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([64, 65])("retains the channel cap for %i channels", async (count) => {
  const result = await run(["biquad", ".5", "0", "0", "1", "0", "0"], {}, Array.from({ length: count }, () => [0.25]));
  expect(result.exitCode).toBe(count === 64 ? 0 : 1);
  if (count === 64) expect(decodePcm(result.bytes).channels).toHaveLength(64);
  else {
    expect(result.stderr).toContain("sample limit");
    expect(filterAudio).not.toHaveBeenCalled();
    expect(encodeWav).not.toHaveBeenCalled();
  }
});
