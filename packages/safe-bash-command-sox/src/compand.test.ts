import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { compandAudio } from "./dynamics.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const compand = ["compand", "0,0", "-60,-60,0,0", "-6.020599913279624"];
async function run(args: string[], limits: Partial<SoxLimits> = {}, samples = [.25, .5, -.25, -.5]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples)] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 compand.c / compandt.c: identity transfer and -6.020599913279624 dB
// output gain halve the amplitude. This fixture does not establish full effect parity.
it.each([["trim", "0", "4s", ...compand], compand])("halves the exact PCM fixture: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.125, .25, -.125, -.25)]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "4s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxSamples: 8 }, error: "sample limit" },
  { limits: { maxWorkSamples: 40 }, error: "work limit" },
  { limits: { maxOutputBytes: 95 }, error: "Output byte limit" }
])("rejects $limits before allocating compand state or changing files", async ({ limits, error }) => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      allocations(...args);
      return Reflect.construct(target, args);
    }
  }));
  const result = await run(["trim", "0", "4s", ...compand], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toHaveBeenCalledWith(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { maxSamples: 32 }, { maxWorkSamples: 48 }
])("admits transfer setup before splitting even for one input frame: %j", async (limits) => {
  const curve = "-60,-60,-50,-50,-40,-40,-30,-30,-20,-20,-10,-10,0,0";
  const split = vi.spyOn(String.prototype, "split");
  const result = await run(["compand", "0,0", curve], limits, [.25]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("limit exceeded");
  expect(split.mock.contexts).not.toContain(curve);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("accepts the exact output byte boundary", async () => {
  const result = await run(compand, { maxOutputBytes: 96 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes).toHaveLength(96);
});

it.each([16, 32, 64, 128, 256])("compacts %i unique collinear points with linear work", (count) => {
  const curve = Array.from({ length: count }, (_, i) => `${i + 1 - count},${i + 1 - count}`).join(",");
  const args = ["0.001,0.015", curve, "0", "-30", "0.0"];
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const splice = Array.prototype.splice;
  let shifted = 0;
  const spy = vi.spyOn(Array.prototype, "splice").mockImplementation(function (this: unknown[], start, removed, ...items) {
    shifted += this.length - start - (removed ?? this.length - start);
    return splice.call(this, start, removed ?? this.length - start, ...items);
  });
  let work = 0;
  let result;
  try {
    result = compandAudio(pcm, args, () => {}, (amount) => { work += amount; });
  } finally {
    spy.mockRestore();
  }
  expect(result).toEqual(pcm);
  expect(shifted).toBeLessThanOrEqual(count);
  expect(work - args.reduce((sum, arg) => sum + arg.length, 0)).toBeLessThanOrEqual(20 * count + 100);
});

it.each([32, 4096, 16384])("bounds streamed identity transfer setup with work budget %i", async (maxWorkSamples) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const curve = Array.from({ length: 256 }, (_, i) => `${i - 255},${i - 255}`).join(",");
  // Recorded native SoX identity output from the fragmented PCM16 reproduction.
  const input = Uint8Array.of(0xab, 0xd2);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const split = vi.spyOn(String.prototype, "split");
  const result = await createSoxCommand({ limits: { maxWorkSamples } }).execute({
    args: ["-D", "-t", "raw", "-L", "-e", "signed-integer", "-b", "16", "-r", "8000", "-c", "1", "-",
      "-t", "raw", "-L", "-e", "signed-integer", "-b", "16", "-", "compand", "0.001,0.015", curve, "0", "-30", "0.0"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      let offset = 0;
      while (offset < input.length) for (const size of [1, 3, 7, 13]) {
        if (offset >= input.length) break;
        yield input.subarray(offset, offset + size);
        offset += size;
      }
    })(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  if (maxWorkSamples < 16384) {
    expect(result.exitCode).toBe(1);
    expect(Buffer.concat(stderr).toString()).toContain("Audio work limit exceeded");
    expect(stdout).toEqual([]);
    expect(split.mock.contexts).not.toContain(curve);
  } else {
    expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
    expect(Buffer.concat(stdout)).toEqual(Buffer.from(input));
    expect(stderr).toEqual([]);
  }
});

it.each([false, true])("checks cancellation during compand processing, drain=%s", (drain) => {
  const controller = new AbortController();
  const reason = new Error("cancel compand");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  const logarithm = vi.spyOn(Math, "log10");
  const stopAfter = drain ? 2049 : 1024;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (logarithm.mock.calls.length >= stopAfter) controller.abort(reason);
    checkAbort();
  });
  expect(() => compandAudio({ sampleRate: 8000, channels: [new Float64Array(2049)] },
    [...compand.slice(1), ...(drain ? ["0", "1"] : [])],
    () => {}, () => {}, controller.signal)).toThrow(reason);
  expect(logarithm).toHaveBeenCalledTimes(stopAfter);
});

it.each([
  { channels: 1, times: "0.01,0.02,0.03" },
  { channels: 2, times: "0.01,0.02,0.03,0.04,0.05" },
  { channels: 3, times: "0.01,0.02,0.03,0.04" }
])("rejects incomplete timing pairs for $channels channels: $times", ({ channels, times }) => {
  expect(() => compandAudio({ sampleRate: 8000,
    channels: Array.from({ length: channels }, () => Float64Array.of(.25)) },
  [times, "-60,-60,0,0"], () => {}, () => {})).toThrow("attack/decay pair");
});
