import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate: 8000, channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)] },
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
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Derived from SoX 14.4.2 vol.c:45–98,150–159 (amplitude gain).
it.each([
  ["trim", "0", "4s", "vol", "-.5"],
  ["vol", "-.5"]
])("scales and inverts the exact fixture: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 96 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(-0.125, -0.25, 0.125, 0.25)]
  });
});

it.each([
  ["trim", "0", "4s"],
  ["vol", "1"]
])("preserves identity samples: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)]
  });
});

it("clips amplified samples and reports clipping", async () => {
  const result = await run(["vol", "-4"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("vol clipped 3 samples");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(-1, -1, 1 - 2 ** -31, 1 - 2 ** -31)]
  });
});

it.each([
  [], ["NaN"], ["Infinity"], ["-Infinity"], ["-.5", ".05"],
  ["dB"], ["NaNdB"], ["InfinitydB"], ["1e308dB"], ["1e308", "dB"],
  ["-3dB", "dB"], ["-3", "dB", ".05"], ["-3dbjunk"], ["-3", "unknown"]
])(
  "rejects missing, nonfinite, or unsupported arguments: %j",
  async (...args) => {
    const result = await run(["trim", "0", "4s", "vol", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("vol");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 23 }, error: "work limit" },
  { limits: { maxSamples: 3 }, error: "sample limit", gain: "-3dB" },
  { limits: { maxWorkSamples: 23 }, error: "work limit", gain: "-3dB" }
])("rejects $error before allocating scaled channels", async ({ limits, error, gain = "-.5" }) => {
  const map = vi.spyOn(Float64Array.prototype, "map");
  const result = await run(["trim", "0", "4s", "vol", gain], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(map).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an undersized byte budget before encoding or writing", async () => {
  const result = await run(["trim", "0", "4s", "vol", "-.5"], { maxOutputBytes: 95 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});
