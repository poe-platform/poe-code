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

async function run(args: string[], limits: Partial<SoxLimits> = {},
  channels = [new Float64Array(8)], sampleRate = 16000) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate, channels }, { bitsPerSample: 16 });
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

// SoX 14.4.2 vad.c start/flowTrigger/drain: the first measurement needs
// round(rate * .1) frames. Before a trigger, draining emits no samples.
// https://github.com/chirlu/sox/blob/sox-14.4.2/src/vad.c
it.each([
  { args: ["trim", "0", "8s", "vad"], frames: 0 },
  { args: ["vad"], frames: 0 },
  { args: ["trim", "0", "8s"], frames: 8 }
])("renders the exact silent VAD fixture or trim control: $args", async ({ args, frames }) => {
  const result = await run(args, { maxSamples: 8, maxOutputBytes: 44 + frames * 4 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.bytes.length).toBe(44 + frames * 4);
  expect(new DataView(result.bytes.buffer, result.bytes.byteOffset).getUint16(34, true)).toBe(32);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 16000, channels: [new Float64Array(frames)] });
});

it.each([8000, 16000, 44100])("drops nonzero audio before the first measurement at %i Hz", async (sampleRate) => {
  const length = Math.round(sampleRate * .1) - 1;
  const result = await run(["vad"], {}, [new Float64Array(length).fill(.25), new Float64Array(length).fill(-.5)], sampleRate);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate, channels: [new Float64Array(0), new Float64Array(0)] });
});

it("drops digital silence after measurement and boot boundaries without a tail", async () => {
  // Zero spectrum/cepstrum keeps every measurement at zero, below default level 7.
  const result = await run(["vad"], {}, [new Float64Array(8000)]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 16000, channels: [new Float64Array(0)] });
});

it("rejects unimplemented voice detection at the first measurement instead of dropping audio", async () => {
  const result = await run(["vad"], {}, [new Float64Array(1600), new Float64Array(1600).fill(.25)]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("vad supports only digital silence or audio shorter than the first measurement");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([["-t", "0"], ["-m", ".01"], ["-p", "1"], ["7"]])("rejects unsupported VAD options: %j", async (...args) => {
  const result = await run(["vad", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("vad takes no arguments");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxSamples: 7 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" },
  { limits: { maxOutputBytes: 43 }, error: "Output byte limit" }
])("rejects $error before encoding or changing files", async ({ limits, error }) => {
  const result = await run(["trim", "0", "8s", "vad"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("rejects sample rates with no default cepstrum bins", async () => {
  const result = await run(["vad"], {}, [new Float64Array(8)], 300);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("vad sample rate is too low");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("admits silent-scan work before creating output views", async () => {
  const { vadAudio } = await import("./vad.js");
  const channel = new Float64Array(1600);
  const view = vi.spyOn(channel, "subarray");
  const charge = vi.fn(() => { throw new Error("Audio work limit exceeded"); });
  expect(() => vadAudio({ sampleRate: 16000, channels: [channel] }, [], () => {}, charge))
    .toThrow("Audio work limit exceeded");
  expect(charge).toHaveBeenCalledExactlyOnceWith(1601);
  expect(view).not.toHaveBeenCalled();
});

it("cancels between bounded silent-scan blocks before creating output views", async () => {
  const { vadAudio } = await import("./vad.js");
  const channel = new Float64Array(2049);
  const view = vi.spyOn(channel, "subarray");
  const controller = new AbortController();
  const reason = new Error("cancel vad");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === 3) controller.abort(reason);
    checkAbort();
  });
  expect(() => vadAudio({ sampleRate: 16000, channels: [channel] }, [], () => {}, () => {}, controller.signal))
    .toThrow(reason);
  expect(checks).toBe(3);
  expect(view).not.toHaveBeenCalled();
  expect(channel.every((sample) => sample === 0)).toBe(true);
});
