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

async function run(args: string[], limits: Partial<SoxLimits> = {}, sampleRate = 44100) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate, channels: [Float64Array.of(0.25, 0, 0, 0)] },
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

// Derived from SoX 14.4.2 biquads.c:163–179,293–304 and biquad.c:163–175.
// This impulse covers the 44.1 kHz configuration, not full effect parity.
it.each([
  ["trim", "0", "4s", "deemph"],
  ["deemph"]
])("renders the deemph impulse without a tail: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(44100);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(4);
  [0.1150876947157971, 0.0502339210324262, 0.03103610275230454, 0.019453174189978165].forEach((sample, index) => {
    expect(Math.abs(pcm.channels[0]![index]! - sample)).toBeLessThanOrEqual(2 ** -24);
  });
});

it("renders the 48 kHz DAT deemphasis impulse without a tail", async () => {
  const result = await run(["deemph"], { maxSamples: 4, maxOutputBytes: 60 }, 48000);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(48000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(4);
  [0.11192318463154817, 0.04794771960023335, 0.0306630797079551, 0.019946546883048172].forEach((sample, index) => {
    expect(Math.abs(pcm.channels[0]![index]! - sample)).toBeLessThanOrEqual(2 ** -24);
  });
});

it("preserves the neighboring trim-only impulse", async () => {
  const result = await run(["trim", "0", "4s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 44100, channels: [Float64Array.of(0.25, 0, 0, 0)]
  });
});

it.each(["NaN", "Infinity", "-Infinity", "extra"])("rejects unexpected deemph argument %s", async (arg) => {
  const result = await run(["deemph", arg]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("deemph takes no arguments");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([8000, 96000])("rejects unsupported sample rate %i without encoding or writing", async (rate) => {
  const result = await run(["deemph"], {}, rate);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("sample rate must be 44100 or 48000");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20 }, error: "work limit" }
])("rejects $error before allocating the filter output", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "deemph"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(filterAudio).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an undersized byte budget before encoding or writing", async () => {
  const result = await run(["trim", "0", "4s", "deemph"], {
    maxOutputBytes: 59
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("keeps deemphasis filter state independent for each channel", () => {
  const input = {
    sampleRate: 44100,
    channels: [Float64Array.of(0.25, 0, 0, 0), new Float64Array(4)]
  };
  const output = filterAudio(input, "deemph", []);
  expect(output.channels[1]).toEqual(new Float64Array(4));
  expect(input.channels[0]).toEqual(Float64Array.of(0.25, 0, 0, 0));
  expect(output.channels[0]![0]).toBeCloseTo(0.1150876947157971, 8);
});
