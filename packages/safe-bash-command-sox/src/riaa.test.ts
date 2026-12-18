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

// Derived from SoX 14.4.2 biquads.c:343–381 and biquad.c:163–175.
// This four-frame impulse verifies the 44.1 kHz configuration, not full spectral parity.
it.each([
  ["trim", "0", "4s", "riaa"],
  ["riaa"]
])("renders the riaa impulse without a tail: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(44100);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(4);
  [0.05951530581580184, 0.05825547391923179, 0.04616795859316787, 0.03756896000494491].forEach((sample, index) => {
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

it.each([
  ["NaN"], ["Infinity"], ["1"]
])("rejects invalid riaa parameters without encoding or writing: %j", async (...args) => {
  const result = await run(["riaa", ...args]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20 }, error: "work limit" }
])("rejects $error before allocating the filter output", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "riaa"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(filterAudio).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an undersized byte budget before encoding or writing", async () => {
  const result = await run(["trim", "0", "4s", "riaa"], {
    maxOutputBytes: 59
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an unsupported sample rate without encoding or writing", async () => {
  const result = await run(["riaa"], {}, 8000);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("riaa sample rate must be");
  expect(encodeWav).not.toHaveBeenCalled();
});
