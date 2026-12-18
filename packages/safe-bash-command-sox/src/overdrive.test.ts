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
afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, samples = [.25]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate: 8000, channels: [Float64Array.from(samples)] }, { bitsPerSample: 16 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 overdrive.c: .25 * 10 saturates at 2/3, then .25/2 + (2/3)*.75.
// This fixture does not establish full nonlinear or spectral parity.
it.each([
  ["trim", "0", "1s", "overdrive", "20", "0"],
  ["overdrive", "20", "0"], ["overdrive"]
])("renders the bounded overdrive fixture: %j", async (...args) => {
  const result = await run(args, { maxSamples: 1, maxOutputBytes: 48 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(1);
  expect(Math.abs(pcm.channels[0]![0]! - .625)).toBeLessThanOrEqual(2 ** -24);
});

it.each([["trim", "0", "1s"], ["overdrive", "0", "100"]])(
  "preserves trim and zero-gain identities: %j", async (...args) => {
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [Float64Array.of(.25)] });
  }
);

it.each([
  ["NaN"], ["Infinity"], ["-Infinity"], ["-1"], ["101"],
  ["20", "NaN"], ["20", "Infinity"], ["20", "-1"], ["20", "101"],
  ["20", "0", "extra"]
])("rejects invalid overdrive parameters: %j", async (...args) => {
  const result = await run(["overdrive", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("overdrive");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 1 }, error: "sample", samples: [.25, .25] },
  { limits: { maxWorkSamples: 9 }, error: "work limit" },
  { limits: { maxOutputBytes: 47 }, error: "Output byte limit" }
])("rejects $error before output allocation or file mutation", async ({ limits, error, samples }) => {
  const round = vi.spyOn(Math, "round");
  const result = await run(["trim", "0", "1s", "overdrive", "20", "0"], limits, samples);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toLowerCase()).toContain(error.toLowerCase());
  expect(round).not.toHaveBeenCalledWith(.625 * 2 ** 31);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("keeps channel histories separate without appending a filter tail", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [
    Float64Array.of(.25, 0), Float64Array.of(-.25, 0)
  ] }, { bitsPerSample: 16 });
  const result = processAudio([input], ["overdrive", "20", "0"], { bits: 32 }, { maxSamples: 4 });
  const pcm = decodePcm(result.outputs[0]!);
  expect(pcm.channels.map((channel) => channel.length)).toEqual([2, 2]);
  // The second frame is the high-pass decay: +/-(.995 - 1) * (2/3) * .75.
  [[.625, -.0025], [-.625, .0025]].forEach((expected, channel) => {
    expected.forEach((sample, frame) => {
      expect(Math.abs(pcm.channels[channel]![frame]! - sample)).toBeLessThanOrEqual(2 ** -24);
    });
  });
});

it("cancels between processing blocks before encoding", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(4097).fill(.25)] });
  vi.mocked(encodeWav).mockClear();
  const controller = new AbortController();
  const reason = new Error("cancel overdrive");
  const round = Math.round;
  vi.spyOn(Math, "round").mockImplementation((value) => {
    if (value === .625 * 2 ** 31) controller.abort(reason);
    return round(value);
  });
  expect(() => processAudio([input], ["overdrive", "20", "0"], { bits: 32 },
    { maxSamples: 4097 }, [], { signal: controller.signal })).toThrow(reason);
  expect(encodeWav).not.toHaveBeenCalled();
});
