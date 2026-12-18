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

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate: 8000, channels: [Float64Array.of(0.25, 0, 0, 0)] },
    { bitsPerSample: 16 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Derived from SoX 14.4.2 biquads.c:282–304 and biquad.c:163–175.
// This impulse covers the 6 dB, 2000 Hz, 1q configuration, not full effect parity.
it.each([
  ["trim", "0", "4s", "treble", "6", "2000", "1q"],
  ["treble", "6", "2000", "1q"]
])("renders the treble impulse without a tail: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(4);
  [0.35313438615568854, -0.16182125364664063, 0.03707670388154381, 0.046509862532000124].forEach((sample, index) => {
    expect(Math.abs(pcm.channels[0]![index]! - sample)).toBeLessThanOrEqual(2 ** -24);
  });
});

it("preserves the neighboring trim-only impulse", async () => {
  const result = await run(["trim", "0", "4s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(0.25, 0, 0, 0)]
  });
});

it.each([
  ["NaN", "1q"], ["Infinity", "1q"], ["2000", "NaNq"], ["2000", "Infinityq"],
  ["2000", "0q"], ["2000", "-1q"], ["4000", "1q"], ["0", "1q"],
  ["2000", "2s"], ["2000", "1e308o"], ["2000", "1q", "extra"]
])("rejects invalid treble parameters without encoding or writing: %j", async (...args) => {
  const result = await run(["treble", "6", ...args]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20 }, error: "work limit" }
])("rejects $error before allocating the filter output", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "treble", "6", "2000", "1q"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(filterAudio).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an undersized byte budget before encoding or writing", async () => {
  const result = await run(["trim", "0", "4s", "treble", "6", "2000", "1q"], {
    maxOutputBytes: 59
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["NaN", "Infinity", "-Infinity", "1e308", "-1e308"])("rejects invalid treble gain %s", async (gain) => {
  const result = await run(["treble", gain, "2000", "1q"]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("keeps zero-gain treble at its default frequency and width unchanged", async () => {
  const result = await run(["treble", "0"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(0.25, 0, 0, 0)]
  });
});

it("keeps treble filter state independent for each channel", () => {
  const input = {
    sampleRate: 8000,
    channels: [Float64Array.of(0.25, 0, 0, 0), new Float64Array(4)]
  };
  const output = filterAudio(input, "treble", ["6", "2000", "1q"]);
  expect(output.channels[1]).toEqual(new Float64Array(4));
  expect(input.channels[0]).toEqual(Float64Array.of(0.25, 0, 0, 0));
  expect(output.channels[0]![0]).toBeGreaterThan(0.25);
});
