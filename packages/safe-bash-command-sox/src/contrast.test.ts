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
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Derived from SoX 14.4.2 contrast.c:23–43, including truncation to int32.
// This four-frame fixture does not establish full nonlinear or spectral parity.
it.each([
  ["trim", "0", "4s", "contrast", "0"],
  ["contrast", "0"]
])("applies contrast even with zero enhancement: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(4);
  [0.3826834322, 0.7071067809, -0.3826834322, -0.7071067809].forEach((sample, index) => {
    expect(Math.abs(pcm.channels[0]![index]! - sample)).toBeLessThanOrEqual(2 ** -24);
  });
});

it("preserves the neighboring trim-only samples", async () => {
  const result = await run(["trim", "0", "4s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)]
  });
});

it.each(["NaN", "Infinity", "-Infinity", "-1", "101", "75 extra"])(
  "rejects invalid enhancement %s before processing or writing", async (arg) => {
    const sine = vi.spyOn(Math, "sin");
    const result = await run(["contrast", ...arg.split(" ")]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("contrast enhancement");
    expect(sine).not.toHaveBeenCalled();
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 23 }, error: "work limit" }
])("rejects $error before contrast processing", async ({ limits, error }) => {
  const sine = vi.spyOn(Math, "sin");
  const result = await run(["trim", "0", "4s", "contrast", "0"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(sine).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an undersized byte budget before encoding or writing", async () => {
  const result = await run(["trim", "0", "4s", "contrast", "0"], { maxOutputBytes: 59 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});
