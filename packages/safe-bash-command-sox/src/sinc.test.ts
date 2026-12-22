import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function run(args: string[], limits: Partial<SoxLimits> = {},
  channels = [[0, 0, 0, 0, 0, 0, 0, 0]]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000,
    channels: channels.map((channel) => Float64Array.from(channel)) }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs,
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

// SoX 14.4.2 sinc.c:93-152 and dft_filter.c:96-118: zero-state
// linear FIR preserves silence and drains to exactly the input frame count.
// This invariant does not establish full frequency-response or phase parity.
it.each([
  ["trim", "0", "8s", "sinc", "-2000"],
  ["sinc", "-2000"],
  ["trim", "0", "8s"]
])("preserves the exact silent fixture or trim control: %j", async (...args) => {
  const result = await run(args, { maxSamples: 331, maxOutputBytes: 112 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [new Float64Array(8)]
  });
});

// At half Nyquist the center coefficient is exactly 1/2. With a one-frame
// input, all other FIR terms multiply zero; independent channels stay separate.
it("filters a nonzero one-frame input and accepts the kHz suffix", async () => {
  const result = await run(["sinc", "-2k"], {}, [[.25], [-.5], [0]]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(.125), Float64Array.of(-.25), Float64Array.of(0)]
  });
});

it.each([
  [], ["2000"], ["1000-2000"], ["-4000"], ["-0"], ["--2000"],
  ["-NaN"], ["-Infinity"], ["-2000", "extra"], ["-n", "11", "-2000"]
])("rejects invalid or unsupported sinc forms: %j", async (...args) => {
  const result = await run(["sinc", ...args]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 7 }, error: "sample limit" },
  { limits: { maxSamples: 330 }, error: "sample limit" },
  { limits: { maxWorkSamples: 12000 }, error: "work limit" },
  { limits: { maxOutputBytes: 111 }, error: "Output byte limit" }
])("rejects $limits before allocating taps or changing files", async ({ limits, error }) => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) { allocations(...args); return Reflect.construct(target, args); }
  }));
  const result = await run(["trim", "0", "8s", "sinc", "-2000"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toHaveBeenCalledWith(315);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([{ maxSamples: 316 }, { maxWorkSamples: 10111 }])(
  "admits tap setup even for one input frame: %j", async (limits) => {
    const allocations = vi.fn();
    vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
      construct(target, args) { allocations(...args); return Reflect.construct(target, args); }
    }));
    const result = await run(["sinc", "-2000"], limits, [[.25]]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
    expect(allocations).not.toHaveBeenCalledWith(315);
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each(["setup", "convolution"])("cancels during bounded %s blocks", async (stage) => {
  const { sincAudio } = await import("./sinc.js");
  const controller = new AbortController();
  const reason = new Error("cancel sinc");
  const operation = stage === "setup" ? "sin" : "round";
  const original = Math[operation];
  let calls = 0;
  vi.spyOn(Math, operation).mockImplementation((value) => {
    if (++calls === 1) controller.abort(reason);
    return original(value);
  });
  const channel = new Float64Array(8).fill(.25);
  expect(() => sincAudio({ sampleRate: 8000, channels: [channel] },
    ["-2000"], () => {}, () => {}, controller.signal)).toThrow(reason);
  expect(calls).toBe(stage === "setup" ? 32 : 3);
  expect(channel.every((value) => value === .25)).toBe(true);
});
