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

// Derived from SoX 14.4.2 dcshift.c:123–128 (without the optional limiter).
it.each([
  ["trim", "0", "4s", "dcshift", ".125"],
  ["dcshift", ".125"]
])("adds the exact DC offset: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 96 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.375, .625, -.125, -.375)]
  });
});

it.each([["trim", "0", "4s"], ["dcshift", "0"], ["dcshift", "0", "-1"]])(
  "preserves identity samples: %j", async (...args) => {
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodePcm(result.bytes)).toEqual({
      sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
    });
  }
);

it("clips shifted samples and reports clipping", async () => {
  const result = await run(["dcshift", "-.75"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("dcshift clipped 1 samples");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(-.5, -.25, -1, -1)]
  });
});

it("limits negative peaks using SoX's signed PCM32 arithmetic", async () => {
  const result = await run(["dcshift", "-.75", "0"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("sox WARN dcshift: DCSHIFT limited 2 values (50 percent).\n");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.from([-1073741823, -536870911, -536870912, -536870912], sample => sample / 2 ** 31)]
  });
});

it.each([[], ["NaN"], ["Infinity"], ["-Infinity"],
  [".125", "NaN"], [".125", "Infinity"], [".125", "-Infinity"], [".125", ".05", ".1"]])(
  "rejects missing, nonfinite, or unsupported arguments: %j", async (...args) => {
    const result = await run(["trim", "0", "4s", "dcshift", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("dcshift");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 23 }, error: "work limit" },
  { limits: { maxSamples: 3 }, error: "sample limit", limiter: [".05"] },
  { limits: { maxWorkSamples: 23 }, error: "work limit", limiter: [".05"] }
])("rejects $error before allocating shifted channels", async ({ limits, error, limiter = [] }) => {
  const map = vi.spyOn(Float64Array.prototype, "map");
  const result = await run(["trim", "0", "4s", "dcshift", ".125", ...limiter], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(map).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects an undersized byte budget before encoding or writing", async () => {
  const result = await run(["trim", "0", "4s", "dcshift", ".125"], { maxOutputBytes: 95 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(encodeWav).not.toHaveBeenCalled();
});
