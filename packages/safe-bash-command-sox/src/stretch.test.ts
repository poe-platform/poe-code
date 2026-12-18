import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
  const input = encodeWav(pcm, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await Promise.resolve(createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/", env: {}, fs, signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext)).catch(async (error: unknown) => {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  });
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  else expect(decodePcm(bytes)).toEqual(pcm);
  return { ...result, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 stretch.c:start returns SOX_EFF_NULL for factor 1 before window allocation.
// This checks only the identity path, not nonidentity stretching or alignment.
it.each([
  ["trim", "0", "4s", "stretch", "1"],
  ["trim", "0", "4s"],
  ["stretch", "1"],
  ["stretch"],
  ["stretch", "1", "trim", "0", "4s"]
])("preserves exact samples, rate, channels and frames: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
});

it.each([["NaN"], ["Infinity"], ["-Infinity"], ["0"], ["-1"], ["2"], ["1", "20"]])(
  "rejects invalid or unsupported stretch parameters: %j", async (...args) => {
    const result = await run(["stretch", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("stretch");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $error before encoding or file mutation", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "stretch", "1"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("preserves files when cancelled", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancel stretch"));
  await expect(run(["stretch", "1"], {}, controller.signal)).rejects.toBe(controller.signal.reason);
  expect(encodeWav).not.toHaveBeenCalled();
});
