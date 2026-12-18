import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { flangerAudio } from "./flanger.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.restoreAllMocks());

async function run(
  args: string[], limits: Partial<SoxLimits> = {},
  channels = [Float64Array.of(.25)], signal = new AbortController().signal
) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  let result;
  try {
    result = await createSoxCommand({ limits }).execute({
      args: ["in.wav", "-b", "32", "out.wav", ...args],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
  } catch (error) {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  }
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const bytes = await readFuseFile(fs, "/out.wav");
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 flanger.c: width=100 balances dry and delayed equally.
// With an eight-sample delay, the first delayed sample is zero; no tail is drained.
it.each([
  ["trim", "0", "1s", "flanger", "1", "0", "0", "100", "1"],
  ["flanger", "1", "0", "0", "100", "1"]
])("applies the exact one-frame fixture: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.125)]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "1s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25)]
  });
});

it.each([
  { limits: { maxSamples: 10 }, error: "sample limit" },
  { limits: { maxWorkSamples: 21 }, error: "work limit" },
  { limits: { maxOutputBytes: 47 }, error: "Output byte limit" }
])("rejects $limits before encoding or writing output", async ({ limits, error }) => {
  const result = await run(["trim", "0", "1s", "flanger", "1", "0", "0", "100", "1"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("accepts the exact live sample and output byte budgets", async () => {
  const result = await run(["flanger", "1", "0", "0", "100", "1"], {
    maxSamples: 11, maxOutputBytes: 48
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels).toEqual([Float64Array.of(.125)]);
});

it("keeps delayed feedback independent per channel without draining a tail", async () => {
  const result = await run(["flanger", ".125", "0", "50", "100", "1"], {}, [
    Float64Array.of(.25, 0, 0, 0), new Float64Array(4)
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(.125, .0625, 0, .03125), new Float64Array(4)]
  });
});

// At quarter-cycle channel offsets, a one-sample sweep starts at delays
// 0, .5, 1, .5. Empty history gives exact linear/quadratic interpolation weights.
it.each(["sine", "triangle"])("interpolates each channel's %s phase", async (shape) => {
  for (const interpolation of ["linear", "quadratic"]) {
    const result = await run(["flanger", "0", ".125", "0", "100", "10", shape, "25", interpolation],
      {}, Array.from({ length: 4 }, () => Float64Array.of(.25)));
    expect(result.exitCode, result.stderr).toBe(0);
    const halfway = interpolation === "linear" ? .1875 : .171875;
    expect(decodePcm(result.bytes).channels).toEqual([
      Float64Array.of(.25), Float64Array.of(halfway), Float64Array.of(.125), Float64Array.of(halfway)
    ]);
  }
});

it.each([
  ["NaN"], ["Infinity"], ["-1"], ["31"], ["1", "11"],
  ["1", "0", "-96"], ["1", "0", "96"], ["1", "0", "0", "101"],
  ["1", "0", "0", "100", "0"], ["1", "0", "0", "100", "11"],
  ["1", "0", "0", "100", "1", "square"],
  ["1", "0", "0", "100", "1", "sine", "101"],
  ["1", "0", "0", "100", "1", "sine", "25", "cubic"],
  ["1", "0", "0", "100", "1", "sine", "25", "linear", "extra"]
])("rejects invalid flanger parameters: %j", async (...args) => {
  const result = await run(["flanger", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("flanger");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects more than four channels before encoding output", async () => {
  const result = await run(["flanger"], {}, Array.from({ length: 5 }, () => Float64Array.of(.25)));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("four channels");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["samples", "work"])("admits delay state before allocation under a tiny %s budget", (budget) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const allocate = vi.spyOn(globalThis, "Float64Array");
  const check = (size: number) => {
    if (budget === "samples" && size > 10) throw new Error("sample limit");
  };
  const charge = (work: number) => {
    if (budget === "work" && work > 21) throw new Error("work limit");
  };
  expect(() => flangerAudio(pcm, ["1", "0", "0", "100", "1"], check, charge)).toThrow("limit");
  expect(allocate).not.toHaveBeenCalled();
  allocate.mockRestore();
  expect(pcm.channels[0]).toEqual(Float64Array.of(.25));
});

it("cancels between bounded processing blocks without writing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel flanger processing");
  const sin = Math.sin;
  let calls = 0;
  vi.spyOn(Math, "sin").mockImplementation((value) => {
    if (++calls === 1) controller.abort(reason);
    return sin(value);
  });
  await expect(run(["flanger", "1", "0", "0", "100", "1"], {},
    [new Float64Array(1025)], controller.signal)).rejects.toBe(reason);
  expect(calls).toBe(1024);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects input exceeding its sample budget without output mutation", async () => {
  const result = await run(["flanger", "1", "0", "0", "100", "1"],
    { maxSamples: 1 }, [Float64Array.of(.25, .5)]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("sample limit");
  expect(encodeWav).not.toHaveBeenCalled();
});
