import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { reverbAudio } from "./reverb.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
vi.mock("./reverb.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./reverb.js")>();
  return { ...actual, reverbAudio: vi.fn(actual.reverbAudio) };
});
afterEach(() => vi.restoreAllMocks());

async function run(
  args: string[], limits: Partial<SoxLimits> = {},
  channels = [Float64Array.of(.25)],
  signal = new AbortController().signal
) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate: 8000, channels },
    { bitsPerSample: 32 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  vi.mocked(reverbAudio).mockClear();
  const stderr: Uint8Array[] = [];
  const execution = Promise.resolve(createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "-c", String(channels.length), "out.wav", ...args],
    cwd: "/",
    env: {},
    fs,
    signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext));
  let result;
  try {
    result = await execution;
  } catch (error) {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  }
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 reverb.c: wet-only, zero stereo depth, 8-sample predelay.
// Its handler has no drain, so the one-frame input produces one zero frame.
it.each([
  ["trim", "0", "1s", "reverb", "-w", "50", "50", "100", "0", "1"],
  ["reverb", "-w", "50", "50", "100", "0", "1"]
])("preserves the exact wet-only fixture: %j", async (...args) => {
  const result = await run(args, { maxSamples: 2293, maxOutputBytes: 48 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(0)]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "1s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25)]
  });
});

it("retains the dry sample before the predelay", async () => {
  const result = await run(["reverb", "50", "50", "100", "0", "1"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25)]
  });
});

it.each([
  { limits: { maxSamples: 2292 }, error: "sample limit" },
  { limits: { maxWorkSamples: 2290 }, error: "work limit" },
  { limits: { maxOutputBytes: 47 }, error: "Output byte limit" }
])("rejects $limits without encoding or writing output", async ({ limits, error }) => {
  const result = await run(["trim", "0", "1s", "reverb", "-w", "50", "50", "100", "0", "1"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["samples", "work"])("admits combined buffers and filter setup before allocation: %s", (budget) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const floats = vi.spyOn(globalThis, "Float32Array");
  const output = vi.spyOn(globalThis, "Float64Array");
  const check = (frames: number, channels = 1) => {
    if (budget === "samples" && frames * channels > 2292) throw new Error("sample limit");
  };
  const charge = (work: number) => {
    if (budget === "work" && work > 2290) throw new Error("work limit");
  };
  expect(() => reverbAudio(pcm, ["-w", "50", "50", "100", "0", "1"], check, charge))
    .toThrow("limit");
  expect(floats).not.toHaveBeenCalled();
  expect(output).not.toHaveBeenCalled();
  expect(Array.from(pcm.channels[0]!)).toEqual([.25]);
});

it("rejects the output byte budget before allocating reverb state", async () => {
  const result = await run(["reverb", "-w", "50", "50", "100", "0", "1"], { maxOutputBytes: 47 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
  expect(reverbAudio).not.toHaveBeenCalled();
});

it("cancels reverb between bounded processing blocks without writing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel reverb processing");
  const fround = Math.fround;
  let calls = 0;
  vi.spyOn(Math, "fround").mockImplementation((value) => {
    if (++calls === 4) controller.abort(reason);
    return fround(value);
  });
  await expect(run(["reverb", "-w", "50", "50", "100", "0", "1"], {},
    [new Float64Array(1025)], controller.signal)).rejects.toBe(reason);
  expect(calls).toBeLessThan(20000);
  expect(encodeWav).not.toHaveBeenCalled();
});

// SoX 14.4.2 sox.h SOX_SAMPLE_TO_FLOAT_32BIT rounds signed PCM32 to
// multiples of 128 before either dry or wet processing; ties round upward.
const lowBits = [65, -65, 64, 63, -64, -63];
const quantized = [128, -128, 128, 0, 0, 0];

it.each([1, 2])("quantizes dry PCM32 input independently for %i channels", async (count) => {
  const channels = Array.from({ length: count }, (_, c) =>
    Float64Array.from(c ? [...lowBits].reverse() : lowBits, value => value / 2 ** 31));
  const result = await run(["reverb", "50", "50", "0", "0", "1"], {}, channels);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000,
    channels: Array.from({ length: count }, (_, c) =>
      Float64Array.from(c ? [...quantized].reverse() : quantized, value => value / 2 ** 31)) });
});

it.each([
  { count: 1, depth: "0", delay: "0", wet: false },
  { count: 1, depth: "0", delay: "1", wet: true },
  { count: 2, depth: "0", delay: "1", wet: false },
  { count: 2, depth: "100", delay: "0", wet: true }
])("matches aligned impulses through the full response: %j", async ({ count, depth, delay, wet }) => {
  const planes = (samples: number[]) => Array.from({ length: count }, (_, c) => {
    const channel = new Float64Array(512);
    samples.forEach((sample, i) => { channel[[0, 255, 51, 102, 153, 204][i]! + c * 7] = sample / 2 ** 31; });
    return channel;
  });
  const args = ["reverb", ...(wet ? ["-w"] : []), "50", "50", "0", depth, delay, "0"];
  const actual = await run(args, {}, planes(lowBits));
  const aligned = await run(args, {}, planes(quantized));
  expect(actual.exitCode, actual.stderr).toBe(0);
  expect(aligned.exitCode, aligned.stderr).toBe(0);
  expect(actual.bytes).toEqual(aligned.bytes);
  const pcm = decodePcm(actual.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(count);
  for (const channel of pcm.channels) expect(channel).toHaveLength(512);
  if (wet) {
    // The shortest comb is 20 frames at 8 kHz and room scale zero.
    const firstEcho = 20 + Number(delay) * 8;
    expect(Array.from(pcm.channels[0]!.slice(0, firstEcho))).toEqual(Array(firstEcho).fill(0));
    expect(pcm.channels[0]![firstEcho]).toBeGreaterThan(0);
  }
});

it("preserves low PCM32 bits for neighboring effects", async () => {
  const channels = [Float64Array.from(lowBits, value => value / 2 ** 31)];
  const result = await run(["trim", "0", "6s"], {}, channels);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels });
});

it("converts full-scale input without wrapping its sign", () => {
  const pcm = { sampleRate: 8000,
    channels: [Float64Array.from([2147483647, 2147483583, -2147483648, -2147483584],
      value => value / 2 ** 31)] };
  const output = reverbAudio(pcm, ["50", "50", "0", "0"], () => {}, () => {});
  expect(output.channels[0]).toEqual(Float64Array.of(1, 1 - 2 ** -24, -1, -1 + 2 ** -24));
});

it("cancels input conversion between bounded blocks before allocating output", () => {
  const pcm = { sampleRate: 8000, channels: [new Float64Array(1025).fill(65 / 2 ** 31)] };
  const output = vi.spyOn(globalThis, "Float64Array");
  const controller = new AbortController();
  const reason = new Error("cancel input conversion");
  const charge = () => {
    if (pcm.channels[0]![0] === 128 / 2 ** 31) controller.abort(reason);
  };
  expect(() => reverbAudio(pcm, [], () => {}, charge, controller.signal)).toThrow(reason);
  expect(output).not.toHaveBeenCalled();
  expect(pcm.channels[0]![1024]).toBe(65 / 2 ** 31);
});

it("retains the first wet response at the native predelay rounding boundary", async () => {
  const input = new Float64Array(521);
  input[0] = .5;
  const result = await run(["reverb", "-w", "50", "50", "0", "0", "62.5625", "0"], {}, [input]);
  expect(result.exitCode, result.stderr).toBe(0);
  const expected = new Float64Array(521);
  expected[520] = 16106127 / 2 ** 31;
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [expected] });
});
