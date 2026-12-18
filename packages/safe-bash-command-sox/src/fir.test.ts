import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function run(args: string[], limits: Partial<SoxLimits> = {},
  channels = [[0.25, 0.5, -0.25, -0.5]]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000,
    channels: channels.map((channel) => Float64Array.from(channel)) }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs,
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

// SoX 14.4.2 fir.c and dft_filter.c: centered taps, zero padding, input-length drain.
// This exact power-of-two fixture does not establish general spectral parity.
it.each([
  { args: ["trim", "0", "4s", "fir", "0", ".5", "0"], expected: [0.125, 0.25, -0.125, -0.25] },
  { args: ["fir", "0", ".5", "0"], expected: [0.125, 0.25, -0.125, -0.25] },
  { args: ["trim", "0", "4s"], expected: [0.25, 0.5, -0.25, -0.5] }
])("renders exact centered FIR or trim control: $args", async ({ args, expected }) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.from(expected)]
  });
});

it.each([
  { taps: [".25", ".5", "0"], expected: [[0.25, 0.1875, -0.25, -0.25], [0, 0.0625, 0.125, 0]] },
  { taps: [".5", ".25"], expected: [[0.125, 0.3125, 0, -0.3125], [0, 0, 0.125, 0.0625]] }
])("centers asymmetric taps, pads edges and isolates channels: $taps", async ({ taps, expected }) => {
  const result = await run(["fir", ...taps], {}, [[0.25, 0.5, -0.25, -0.5], [0, 0, 0.25, 0]]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels.map((channel) => Array.from(channel))).toEqual(expected);
});

it.each([[], [".5"], ["coefficients.txt"], ["0", "NaN"], ["0", "Infinity"], ["0", ""]])(
  "rejects unsupported file/stdin forms and invalid coefficients: %j", async (...args) => {
    const result = await run(["fir", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("fir");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 39 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $error without allocating taps or changing files", async ({ limits, error }) => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) { allocations(...args); return Reflect.construct(target, args); }
  }));
  const result = await run(["trim", "0", "4s", "fir", "0", ".5", "0"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toHaveBeenCalledWith(3);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([{ maxSamples: 8 }, { maxWorkSamples: 20 }])(
  "accounts for tap setup even for one input frame: %j", async (limits) => {
    const allocations = vi.fn();
    vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
      construct(target, args) { allocations(...args); return Reflect.construct(target, args); }
    }));
    const result = await run(["fir", ...Array<string>(9).fill(".125")], limits, [[0.25]]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
    expect(allocations).not.toHaveBeenCalledWith(9);
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it("cancels between bounded convolution blocks", async () => {
  const { firAudio } = await import("./fir.js");
  const controller = new AbortController();
  const reason = new Error("cancel fir");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === 4) controller.abort(reason);
    checkAbort();
  });
  const channel = new Float64Array(129).fill(0.25);
  expect(() => firAudio({ sampleRate: 8000, channels: [channel] },
    Array<string>(8).fill(".125"), () => {}, () => {}, controller.signal)).toThrow(reason);
  expect(checks).toBe(4);
  expect(channel.every((value) => value === 0.25)).toBe(true);
});
