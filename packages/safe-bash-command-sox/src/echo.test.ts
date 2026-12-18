import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate: 1000, channels: [Float64Array.of(.25)] },
    { bitsPerSample: 16 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/", env: {}, fs,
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

// Derived from SoX 14.4.2 echo.c flow/drain: dry input plus delayed input * decay.
it.each([
  ["trim", "0", "1s", "echo", "1", "1", "1", ".5"],
  ["echo", "1", "1", "1", ".5"]
])("renders the exact one-sample echo: %j", async (...args) => {
  const result = await run(args, { maxSamples: 2, maxOutputBytes: 52 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 1000, channels: [Float64Array.of(.25, .125)]
  });
  expect(result.bytes).toHaveLength(52);
});

it("preserves the neighboring trim identity", async () => {
  const result = await run(["trim", "0", "1s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 1000, channels: [Float64Array.of(.25)] });
});

it.each([
  { limits: { maxSamples: 1 }, error: "sample limit", delay: "1", length: 2 },
  { limits: { maxWorkSamples: 11 }, error: "work limit", delay: "1", length: 2 },
  { limits: { maxWorkSamples: 15 }, error: "work limit", delay: "4", length: 5 },
  { limits: { maxOutputBytes: 51 }, error: "Output byte limit", delay: "1", length: 2 }
])("rejects $error before echo allocation or file mutation", async ({ limits, error, delay, length }) => {
  const allocations: number[] = [];
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      if (typeof args[0] === "number") allocations.push(args[0]);
      return Reflect.construct(target, args);
    }
  }));
  const result = await run(["trim", "0", "1s", "echo", "1", "1", delay, ".5"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toContain(length);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  [], ["1", "1", "1"], ["1", "1", "1", ".5", "2"],
  ["-1", "1", "1", ".5"], ["1.1", "1", "1", ".5"],
  ["1", "-1", "1", ".5"], ["1", "1e40", "1", ".5"],
  ["1", "1", "0", ".5"], ["1", "1", ".9", ".5"],
  ["1", "1", "2560001", ".5"], ["1", "1", "1", "-.1"],
  ["1", "1", "1", "1.1"], ["NaN", "1", "1", ".5"],
  ["1", "1", "Infinity", ".5"], ["1", "1", "1", "NaN"],
  ["1", "1", ...Array(8).fill(["1", ".5"]).flat()]
])("rejects invalid echo parameters: %j", async (...args) => {
  const result = await run(["echo", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("echo");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { args: ["0", "1", "1", "1"], expected: [0, .25] },
  { args: ["1", "0", "1", ".5"], expected: [0, 0] },
  { args: [".5", "1", "1.9", "0"], expected: [.125, 0] },
  { args: ["1", "1", "1", ".5", "3", ".25"], expected: [.25, .125, 0, .0625] },
  { args: ["1", "1", "1", ".1"], expected: [.25, 209715 / 8388608] },
  { args: ["1", "4", "1", ".5"], expected: [1 - 2 ** -23, .5] }
])("handles gain, taps, delay truncation, and PCM24 precision: $args", async ({ args, expected }) => {
  const result = await run(["echo", ...args]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 1000, channels: [Float64Array.from(expected)] });
  if (args[1] === "4") expect(result.stderr).toContain("echo clipped 1 samples");
});

it("keeps stereo delay histories separate and charges both channels", () => {
  const input = encodeWav({ sampleRate: 1000, channels: [Float64Array.of(.25), Float64Array.of(-.5)] });
  const args = ["echo", "1", "1", "1", ".5"];
  const result = processAudio([input], args, { bits: 32 }, { maxSamples: 4 });
  expect(decodePcm(result.outputs[0]!)).toEqual({
    sampleRate: 1000, channels: [Float64Array.of(.25, .125), Float64Array.of(-.5, -.25)]
  });
  expect(() => processAudio([input], args, { bits: 32 }, { maxSamples: 3 })).toThrow("sample limit");
});

it("observes cancellation between bounded echo blocks before encoding", () => {
  const input = encodeWav({ sampleRate: 1000, channels: [Float64Array.of(.25)] });
  vi.mocked(encodeWav).mockClear();
  const controller = new AbortController();
  const reason = new Error("cancel echo tail");
  let echoAllocated = false, blocks = 0;
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      if (args[0] === 1025) echoAllocated = true;
      return Reflect.construct(target, args);
    }
  }));
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (echoAllocated && ++blocks === 2) controller.abort(reason);
    check();
  });
  expect(() => processAudio([input], ["echo", "1", "1", "1024", ".5"],
    { bits: 32 }, { maxSamples: 1025 }, [], { signal: controller.signal })).toThrow(reason);
  expect(blocks).toBe(2);
  expect(encodeWav).not.toHaveBeenCalled();
});
