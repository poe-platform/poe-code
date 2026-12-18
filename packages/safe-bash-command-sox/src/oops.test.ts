import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, remix } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav), remix: vi.fn(actual.remix) };
});
afterEach(() => vi.clearAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, channelCount = 2) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    {
      sampleRate: 8000,
      channels: [Float64Array.of(0.25, 0.5), Float64Array.of(0.5, 0.75)].slice(0, channelCount)
    },
    { bitsPerSample: 16 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/",
    env: {},
    fs,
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

// SoX 14.4.2 remix.c oops_getopts aliases remix 1,2i 1,2i.
// Explicit inverted unity gain disables averaging: both channels are left - right.
it.each([["trim", "0", "2s", "oops"], ["oops"]])(
  "produces exact twin mono differences: %j", async (...args) => {
    const result = await run(args, { maxSamples: 4, maxOutputBytes: 60 });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodePcm(result.bytes)).toEqual({
      sampleRate: 8000,
      channels: [Float64Array.of(-0.25, -0.25), Float64Array.of(-0.25, -0.25)]
    });
  }
);

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "2s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(0.25, 0.5), Float64Array.of(0.5, 0.75)]
  });
});

it.each(["1", "NaN", "Infinity"])("rejects the argument %s before mixing or writing", async (arg) => {
  const result = await run(["trim", "0", "2s", "oops", arg]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("oops takes no arguments");
  expect(remix).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects mono input before mixing or writing", async () => {
  const result = await run(["oops"], {}, 1);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Invalid remix channel");
  expect(remix).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 23 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $error before allocating the mix or writing", async ({ limits, error }) => {
  const result = await run(["trim", "0", "2s", "oops"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(remix).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});
