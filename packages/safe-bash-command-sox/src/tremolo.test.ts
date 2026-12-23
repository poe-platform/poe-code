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

async function run(
  args: string[], limits: Partial<SoxLimits> = {},
  channels = [Float64Array.of(.25, .25, .25, .25)],
  signal = new AbortController().signal
) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand({ limits }).execute({
      args: ["in.wav", "-b", "32", "out.wav", ...args],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
    const bytes = await readFuseFile(fs, "/out.wav");
    if (result.exitCode) expect(bytes).toEqual(previous);
    return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
  } catch (error) {
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  } finally {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  }
}

// SoX 14.4.2 tremolo.c:22–42 and synth.c:463–492,626–633:
// factor = .5 + .5 * sin(2*pi*(n*2/8 + .25)). No full spectral parity claim.
it.each([
  ["trim", "0", "4s", "tremolo", "2", "100"],
  ["tremolo", "2", "100"]
])("applies the exact four-sample tremolo fixture: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 96 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8, channels: [Float64Array.of(.25, .125, 0, .125)]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "4s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8, channels: [Float64Array.of(.25, .25, .25, .25)]
  });
});

it.each([
  { limits: { maxSamples: 3 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 23 }, error: "work limit" },
  { limits: { maxOutputBytes: 95 }, error: "Output byte limit" }
])("rejects $limits before modulation or output allocation", async ({ limits, error }) => {
  const sine = vi.spyOn(Math, "sin");
  const result = await run(["trim", "0", "4s", "tremolo", "2", "100"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(sine).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  [], ["NaN"], ["Infinity"], ["-Infinity"], ["-1"], ["5"],
  ["2", "NaN"], ["2", "Infinity"], ["2", "0"], ["2", "-1"],
  ["2", "101"], ["2", "50", "extra"]
])("rejects invalid tremolo parameters: %j", async (...args) => {
  const sine = vi.spyOn(Math, "sin");
  const result = await run(["tremolo", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("tremolo");
  expect(sine).not.toHaveBeenCalled();
  expect(encodeWav).not.toHaveBeenCalled();
});

it("uses the default 40 percent depth on every channel", async () => {
  const result = await run(["tremolo", "2"], {}, [
    Float64Array.of(.25, .25, .25, .25), Float64Array.of(-.5, -.5, -.5, -.5)
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8);
  expect(pcm.channels).toHaveLength(2);
  [[.25, .2, .15, .2], [-.5, -.4, -.3, -.4]].forEach((samples, channel) => {
    expect(pcm.channels[channel]).toHaveLength(4);
    samples.forEach((sample, frame) => {
      expect(Math.abs(pcm.channels[channel]![frame]! - sample)).toBeLessThanOrEqual(2 ** -24);
    });
  });
});

it("accepts zero speed as an identity", async () => {
  const result = await run(["tremolo", "0", "100"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels).toEqual([Float64Array.of(.25, .25, .25, .25)]);
});

it("retains the 64-channel cap", async () => {
  const result = await run(["tremolo", "2"], {}, Array.from({ length: 65 }, () => Float64Array.of(.25)));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("sample limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("cancels processing before encoding or writing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel tremolo");
  const sin = Math.sin;
  vi.spyOn(Math, "sin").mockImplementation((value) => {
    controller.abort(reason);
    return sin(value);
  });
  await expect(run(["tremolo", "2"], {}, undefined, controller.signal)).rejects.toBe(reason);
  expect(encodeWav).not.toHaveBeenCalled();
});
