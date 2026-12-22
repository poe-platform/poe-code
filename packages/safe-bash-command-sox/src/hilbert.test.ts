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
  channels = [[0, 0, 0.25, 0, 0]]) {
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

// Derived from SoX 14.4.2 hilbert.c and dft_filter.c, not a native run.
// The five-tap Blackman window gives h=[0,-.34*2/pi,0,.34*2/pi,0].
it.each([
  { args: ["trim", "0", "5s", "hilbert", "-n", "5"], expected: [0, -.05411268065124442, 0, .05411268065124442, 0] },
  { args: ["hilbert", "-n", "5"], expected: [0, -.05411268065124442, 0, .05411268065124442, 0] },
  { args: ["trim", "0", "5s"], expected: [0, 0, .25, 0, 0] }
])("renders the Hilbert fixture or trim control: $args", async ({ args, expected }) => {
  const result = await run(args, { maxSamples: 5, maxOutputBytes: 100 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(5);
  expected.forEach((sample, index) => expect(Math.abs(pcm.channels[0]![index]! - sample)).toBeLessThanOrEqual(2 ** -24));
});

it("pads both edges and keeps channels independent", async () => {
  const result = await run(["hilbert", "-n", "5"], {}, [[.25, 0, 0], [0, 0, .25]]);
  expect(result.exitCode, result.stderr).toBe(0);
  const pcm = decodePcm(result.bytes);
  const expected = [[0, .05411268065124442, 0], [0, -.05411268065124442, 0]];
  expect(pcm.channels).toHaveLength(2);
  pcm.channels.forEach((channel, c) => {
    expect(channel).toHaveLength(3);
    expected[c]!.forEach((sample, i) => expect(Math.abs(channel[i]! - sample)).toBeLessThanOrEqual(2 ** -24));
  });
});

it.each([["-n"], ["-n", "2"], ["-n", "4"], ["-n", "5.5"], ["-n", "32769"], ["-n", "NaN"], ["-n", "Infinity"], ["5"], ["-x", "5"], ["-n", "5", "extra"]])(
  "rejects invalid Hilbert options: %j", async (...args) => {
    const result = await run(["hilbert", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("hilbert");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { limits: { maxSamples: 8 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20 }, error: "work limit" },
  { limits: { maxOutputBytes: 83 }, error: "Output byte limit" }
])("admits nine-tap setup for one frame before allocation: $error", async ({ limits, error }) => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) { allocations(...args); return Reflect.construct(target, args); }
  }));
  const result = await run(["hilbert", "-n", "9"], limits, [[.25]]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toHaveBeenCalledWith(9);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("charges the tap/channel/frame product before allocating filter state", async () => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) { allocations(...args); return Reflect.construct(target, args); }
  }));
  const result = await run(["hilbert", "-n", "9"], { maxWorkSamples: 50 }, [[.25, 0], [0, .25]]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("work limit");
  expect(allocations).not.toHaveBeenCalledWith(9);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("uses the sample-rate-derived default tap count", async () => {
  const implicit = await run(["hilbert"]);
  const explicit = await run(["hilbert", "-n", "107"]);
  expect(implicit.exitCode, implicit.stderr).toBe(0);
  expect(explicit.exitCode, explicit.stderr).toBe(0);
  expect(implicit.bytes).toEqual(explicit.bytes);
});

it.each([4, 7])("cancels bounded coefficient/convolution blocks at check %i", async (abortAt) => {
  const { hilbertAudio } = await import("./fir.js");
  const controller = new AbortController();
  const reason = new Error("cancel hilbert");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === abortAt) controller.abort(reason);
    checkAbort();
  });
  const channel = Float64Array.of(.25);
  expect(() => hilbertAudio({ sampleRate: 8000, channels: [channel] },
    ["-n", "4097"], () => {}, () => {}, controller.signal)).toThrow(reason);
  expect(checks).toBe(abortAt);
  expect(channel).toEqual(Float64Array.of(.25));
});
