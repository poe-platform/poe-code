import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav), decodePcm: vi.fn(actual.decodePcm) };
});
afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  vi.mocked(decodePcm).mockClear();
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

// SoX 14.4.2 bend.c:start returns SOX_EFF_NULL when there are no bends.
// Exact powers of two survive PCM16 input and PCM32 output without tolerance.
it.each([
  ["trim", "0", "4s", "bend"],
  ["bend"],
  ["bend", "0,100,0"],
  ["bend", "0,100,0", "0,-100,0"],
  ["bend", "trim", "0", "4s"],
  ["trim", "0", "4s"]
])("preserves bend/trim identity: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 96 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
  expect(new DataView(result.bytes.buffer, result.bytes.byteOffset).getUint16(34, true)).toBe(32);
});

it("retains native startup silence and warns when the input cannot finish the bend", async () => {
  const result = await run(["bend", "0,100,.2"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("sox WARN bend: Input audio too short; bends not applied: 1\n");
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(4)] });
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 3 }, error: "work limit" },
  { limits: { maxOutputBytes: 95 }, error: "Output byte limit" }
])("rejects $error before output allocation or file mutation", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "bend"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
  if (limits.maxOutputBytes === undefined) expect(decodePcm).not.toHaveBeenCalled();
});

it.each([["NaN"], ["Infinity"], ["-Infinity"], ["0,0,1"], ["1,100,=0"], ["0,Infinity,1"],
  ["0,1e9,1"], ["0,-1e9,1"], ["-f", "25"], ["-o", "16"]])(
  "rejects invalid or unsupported bend parameters: %j", async (...args) => {
    const result = await run(["bend", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toLowerCase()).toContain("bend");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it("retains the channel cap before encoding", () => {
  const input = encodeWav({
    sampleRate: 8000, channels: Array.from({ length: 65 }, () => Float64Array.of(.25))
  }, { bitsPerSample: 16 });
  vi.mocked(encodeWav).mockClear();
  expect(() => processAudio([input], ["bend"], { bits: 32 }, { maxSamples: 65 }))
    .toThrow("Audio sample limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("retains cancellation before encoding", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25)] });
  vi.mocked(encodeWav).mockClear();
  const reason = new Error("cancel bend identity");
  expect(() => processAudio([input], ["bend"], { bits: 32 }, { maxSamples: 65 }, [],
    { signal: AbortSignal.abort(reason) })).toThrow(reason);
  expect(encodeWav).not.toHaveBeenCalled();
});
