import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.clearAllMocks());

it.each([
  { name: "mono --null", output: "--null", channels: [[0.25, 0.5, -0.25, -0.5]] },
  { name: "mono -n", channels: [[0.25, 0.5, -0.25, -0.5]] },
  { name: "one sample", channels: [[0.5]] },
  { name: "stereo", channels: [[0.25, 0.5], [-0.5, -0.25]] }
])("reports statistics for discarded $name audio without encoding it", async ({ channels, output = "-n" }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels: channels.map(values => new Float64Array(values)) }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const expected = processAudio([input], ["stat"], {}, { maxSamples: 100 }).stderr;
  vi.mocked(encodeWav).mockClear();
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits: { maxOutputBytes: new TextEncoder().encode(expected).length } }).execute({
    args: ["in.wav", output, "stat"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: stdout },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(0);
  expect(Buffer.concat(stderr).toString()).toBe(expected);
  expect(expected.split("\n")[0]).toBe("Samples read:" + String(channels.flat().length).padStart(18));
  expect(encodeWav).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  await expect(readFuseFile(fs, "/-n")).rejects.toThrow();
  await expect(readFuseFile(fs, "/--null")).rejects.toThrow();
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
});

it.each(["out.wav", "-"])("still enforces the WAV byte cap for %s", async (output) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8, channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])]
  }));
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits: { maxOutputBytes: 1 } }).execute({
    args: ["in.wav", "-t", "wav", output], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: stdout },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(1);
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
  expect(stdout).not.toHaveBeenCalled();
  await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxSamples: 3 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("retains resource limits for null output: $error", async ({ limits, error }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8, channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])]
  }));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-n", "stat"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(1);
  expect(Buffer.concat(stderr).toString()).toContain(error);
});
