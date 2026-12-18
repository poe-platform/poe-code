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

async function run(
  effects: string[], limits: Partial<SoxLimits> = {}, rate: number | null = 16000,
  signal = new AbortController().signal
) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand({ limits }).execute({
      args: ["in.wav", ...(rate ? ["-r", String(rate)] : []), "-b", "32", "out.wav", ...effects],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
    const bytes = await readFuseFile(fs, "/out.wav");
    if (result.exitCode) expect(bytes).toEqual(previous);
    return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
  } catch (error) {
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  } finally {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  }
}

// SoX 14.4.2 speed.c:53–74 changes the rate while preserving sample values/count.
it.each([
  ["trim", "0", "4s", "speed", "2"],
  ["speed", "2"],
  ["speed", "1200c"]
])("preserves exact PCM at the matching output rate: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 16000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "4s"], {}, 8000);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
});

it.each([
  { effects: ["speed", "0.5"], rate: 4000 },
  { effects: ["speed", "-1200c"], rate: 4000 },
  { effects: ["speed", "2", "speed", "0.5"], rate: 8000 },
  { effects: ["speed", "1"], rate: 8000 }
])("preserves samples for $effects at $rate Hz", async ({ effects, rate }) => {
  const result = await run(effects, { maxSamples: 4 }, rate);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: rate, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
});

it("uses the changed rate for following time-based effects", async () => {
  const result = await run(["speed", "2", "trim", "0", "0.000125"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 16000, channels: [Float64Array.of(.25, .5)]
  });
});

it("resamples to the input rate when no output rate is specified", async () => {
  const result = await run(["speed", "2"], {}, null);
  expect(result.exitCode, result.stderr).toBe(0);
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels[0]).toHaveLength(2);
});

it("uses an explicit rate effect after speed", async () => {
  const result = await run(["speed", "2", "rate", "-q", "8000"], {}, null);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25, -.25)]
  });
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 12 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $limits before encoding or writing", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "speed", "2"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([[], ["0"], ["-1"], ["NaN"], ["Infinity"], ["1e308"], ["1e-308"],
  ["NaNc"], ["Infinityc"], ["1e308c"], ["-1e308c"], ["2", "3"]])(
  "rejects invalid speed parameters: %j", async (...args) => {
    const result = await run(["speed", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("speed");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it("honors cancellation without changing files", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel speed");
  controller.abort(reason);
  await expect(run(["speed", "2"], {}, 16000, controller.signal)).rejects.toBe(reason);
  expect(encodeWav).not.toHaveBeenCalled();
});
