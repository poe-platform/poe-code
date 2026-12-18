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
    { bitsPerSample: 16 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  vi.mocked(reverbAudio).mockClear();
  const stderr: Uint8Array[] = [];
  const execution = Promise.resolve(createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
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
