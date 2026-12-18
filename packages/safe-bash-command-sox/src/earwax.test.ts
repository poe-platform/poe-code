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
  channels = [[0.25], [0]], sampleRate = 44100) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate, channels: channels.map((channel) => Float64Array.from(channel)) },
    { bitsPerSample: 16 }
  );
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

// SoX 14.4.2 earwax.c: interleaved taps 4,-6 divided by 64, without drain.
// This exact fixture does not establish full spectral parity.
it.each([["trim", "0", "1s", "earwax"], ["earwax"]])(
  "applies the exact one-frame earwax fixture: %j", async (...args) => {
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodePcm(result.bytes)).toEqual({
      sampleRate: 44100, channels: [Float64Array.of(0.015625), Float64Array.of(-0.0234375)]
    });
  }
);

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "1s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 44100, channels: [Float64Array.of(0.25), Float64Array.of(0)]
  });
});

it("retains FIR history across frames without adding a tail", async () => {
  const result = await run(["earwax"], {}, [[0.25, 0, 0], [0, 0, 0]]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 44100, channels: [
    Float64Array.of(0.015625, 0.015625, -0.00390625),
    Float64Array.of(-0.0234375, -0.04296875, -0.01953125)
  ] });
});

it.each([
  { args: ["earwax", "1"], channels: [[0.25], [0]], rate: 44100, error: "earwax takes no arguments" },
  { args: ["earwax"], channels: [[0.25]], rate: 44100, error: "stereo audio sampled at 44100Hz" },
  { args: ["earwax"], channels: [[0.25], [0]], rate: 48000, error: "stereo audio sampled at 44100Hz" }
])("rejects invalid earwax input: $error", async ({ args, channels, rate, error }) => {
  const result = await run(args, {}, channels, rate);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 1 }, error: "sample limit" },
  { limits: { maxSamples: 63 }, error: "sample limit" },
  { limits: { maxWorkSamples: 128 }, error: "work limit" },
  { limits: { maxOutputBytes: 51 }, error: "Output byte limit" }
])("rejects $error without allocating FIR state or changing files", async ({ limits, error }) => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      allocations(...args);
      return Reflect.construct(target, args);
    }
  }));
  const result = await run(["trim", "0", "1s", "earwax"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toHaveBeenCalledWith(64);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("admits the fixed filter state and exact output byte boundary", async () => {
  const result = await run(["earwax"], { maxSamples: 64, maxWorkSamples: 256, maxOutputBytes: 52 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes).toHaveLength(52);
});

it("checks cancellation between bounded FIR blocks", async () => {
  const { earwaxAudio } = await import("./earwax.js");
  const controller = new AbortController();
  const reason = new Error("cancel earwax");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === 3) controller.abort(reason);
    checkAbort();
  });
  const truncate = vi.spyOn(Math, "trunc");
  expect(() => earwaxAudio({
    sampleRate: 44100, channels: [new Float64Array(129), new Float64Array(129)]
  }, () => {}, () => {}, controller.signal)).toThrow(reason);
  expect(truncate).toHaveBeenCalledTimes(256);
});
