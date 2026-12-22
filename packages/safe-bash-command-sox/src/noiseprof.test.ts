import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); });

// SoX 14.4.2 noiseprof.c collect_data/stop and noisered.h FREQCOUNT:
// zero power contributes no observations, so all 1025 bins print 0.000000.
const profile = "Channel 0: " + Array(1025).fill("0.000000").join(", ") + "\n";
async function run(args: string[], limits: Partial<SoxLimits> = {},
  channels = [Array<number>(8).fill(0)], output = "out.wav") {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: channels.map((channel) => Float64Array.from(channel)) }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/profile.txt", previous);
  vi.mocked(encodeWav).mockClear();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", ...(output === "-" ? ["-t", "wav"] : []), output, ...args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  const side = await readFuseFile(fs, "/profile.txt");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) {
    expect(bytes).toEqual(previous);
    expect(side).toEqual(previous);
    expect(stdout).toEqual([]);
  }
  return { ...result, bytes, side, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

it.each([["trim", "0", "8s", "noiseprof", "profile.txt"], ["noiseprof", "profile.txt"]])(
  "passes silence through and writes the exact virtual profile: %j", async (...args) => {
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("");
    expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(8)] });
    expect(new TextDecoder().decode(result.side)).toBe(profile);
  }
);

it("preserves the neighboring trim-only identity without a profile", async () => {
  const result = await run(["trim", "0", "8s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(8)] });
  expect(result.side).toEqual(Uint8Array.of(1, 2, 3));
});

it.each([["noiseprof"], ["noiseprof", "-"]])("writes the profile to stdout with null audio output: %j", async (...args) => {
  const result = await run(args, {}, undefined, "-n");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe(profile);
});

it("writes one line per channel", async () => {
  const result = await run(["noiseprof", "profile.txt"], {}, [[0], [0]]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(result.side)).toBe(profile + profile.replace("Channel 0", "Channel 1"));
});

it.each([
  { limits: { maxSamples: 7 }, error: "sample limit" },
  { limits: { maxSamples: 1024 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1000 }, error: "work limit" },
  { limits: { maxOutputBytes: profile.length - 1 }, error: "Output byte limit" },
  { limits: { maxOutputBytes: profile.length + 111 }, error: "Output byte limit" },
  { limits: { maxFiles: 1 }, error: "file limit" }
])("rejects $error before encoding output or mutating either file", async ({ limits, error }) => {
  const result = await run(["trim", "0", "8s", "noiseprof", "profile.txt"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("admits the exact combined WAV and profile byte boundary", async () => {
  const result = await run(["noiseprof", "profile.txt"], { maxOutputBytes: profile.length + 112 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes.length + result.side.length).toBe(profile.length + 112);
});

it.each([
  { args: ["noiseprof", "profile.txt", "extra"], channels: [[0]], output: "out.wav", error: "noiseprof accepts at most one profile filename" },
  { args: ["noiseprof", "profile.txt"], channels: [[0.25]], output: "out.wav", error: "noiseprof supports only silent audio" },
  { args: ["noiseprof"], channels: [[0]], output: "-", error: "stdout already in use" }
])("rejects unsupported input without side effects: $error", async ({ args, channels, output, error }) => {
  const result = await run(args, {}, channels, output);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("charges profile formatting even for a single input frame", async () => {
  const result = await run(["noiseprof", "profile.txt"], { maxWorkSamples: 1000 }, [[0]]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("work limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects profile admission before allocating text or encoded bytes", async () => {
  const { noiseProfile } = await import("./noiseprof.js");
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  const repeat = vi.spyOn(String.prototype, "repeat");
  const reason = new Error("work limit");
  expect(() => noiseProfile({ sampleRate: 8000, channels: [Float64Array.of(0)] },
    () => {}, () => { throw reason; }, profile.length)).toThrow(reason);
  expect(encode).not.toHaveBeenCalled();
  expect(repeat).not.toHaveBeenCalled();
});

it("checks cancellation between bounded silence scanning blocks", async () => {
  const { noiseProfile } = await import("./noiseprof.js");
  const controller = new AbortController();
  const reason = new Error("cancel profiling");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === 2) controller.abort(reason);
    checkAbort();
  });
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  expect(() => noiseProfile({ sampleRate: 8000, channels: [new Float64Array(1025)] },
    () => {}, () => {}, profile.length, controller.signal)).toThrow(reason);
  expect(checks).toBe(2);
  expect(encode).not.toHaveBeenCalled();
});
