import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { phaserAudio } from "./phaser.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.restoreAllMocks());

async function run(
  args: string[], limits: Partial<SoxLimits> = {},
  channels = [Float64Array.of(.25, .5, -.25, -.5)],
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

// SoX 14.4.2 phaser.c: decay=0 leaves input * gain-in * gain-out.
it.each([
  ["trim", "0", "4s", "phaser", ".5", ".5", "2", "0", "1"],
  ["phaser", ".5", ".5", "2", "0", "1"]
])("applies the exact zero-decay fixture: %j", async (...args) => {
  const result = await run(args, { maxSamples: 8016, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.0625, .125, -.0625, -.125)]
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
  { limits: { maxSamples: 8015 }, error: "sample limit" },
  { limits: { maxWorkSamples: 8015 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $limits without encoding or writing output", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "phaser", ".5", ".5", "2", "0", "1"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

// With a one-sample delay, d[n] = x[n] * .5 + d[n-1] * .5.
it.each(["-s", "-t"])("keeps feedback independent per channel with %s modulation", async (shape) => {
  const result = await run(["phaser", ".5", ".5", ".125", ".5", "1", shape], {}, [
    Float64Array.of(.25, .5, -.25, -.5), new Float64Array(4)
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(.0625, .15625, .015625, -.1171875), new Float64Array(4)]
  });
});

it.each([
  ["NaN"], ["Infinity"], ["-1"], ["1.01"], [".5", "-1"],
  [".5", ".5", "0"], [".5", ".5", "5.01"],
  [".5", ".5", "2", "1"], [".5", ".5", "2", "0", "0"],
  [".5", ".5", "2", "0", "2.1"], [".5", ".5", "2", "0", "1", "-x"]
])("rejects invalid phaser parameters: %j", async (...args) => {
  const result = await run(["phaser", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("phaser");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["samples", "work"])("admits setup before allocation under a tiny %s budget", (budget) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const allocate = vi.spyOn(globalThis, "Int32Array");
  const check = (size: number) => {
    if (budget === "samples" && size > 8015) throw new Error("sample limit");
  };
  const charge = (work: number) => {
    if (budget === "work" && work > 8015) throw new Error("work limit");
  };
  expect(() => phaserAudio(pcm, [".5", ".5", "2", "0", "1"], check, charge)).toThrow("limit");
  expect(allocate).not.toHaveBeenCalled();
  expect(pcm.channels[0]).toEqual(Float64Array.of(.25));
});

it("cancels modulation setup between bounded blocks without writing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel phaser setup");
  const sin = Math.sin;
  let calls = 0;
  vi.spyOn(Math, "sin").mockImplementation((value) => {
    if (++calls === 1) controller.abort(reason);
    return sin(value);
  });
  await expect(run(["phaser", ".5", ".5", "2", "0", "1"], {}, undefined, controller.signal))
    .rejects.toBe(reason);
  expect(calls).toBe(4096);
  expect(encodeWav).not.toHaveBeenCalled();
});
