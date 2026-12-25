import { afterEach, expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { wavToRifx } from "./rifx.js";
import { processAudio, type FormatOptions, type ProcessingOptions } from "./process.js";
import { AudioMemory } from "./memory.js";

const values = [-32768, -32767, -256, -1, 0, 1, 255, 256, 32766, 32767];
function fixture(channels = 1) {
  return encodeWav({ sampleRate: 8000,
    channels: Array.from({ length: channels }, () => Float64Array.from(values, value => value / 32768))
  }, { bitsPerSample: 16 });
}
const limits = { maxSamples: 100000 };
afterEach(() => vi.restoreAllMocks());

it.each([1, 2])("copies every PCM16 boundary byte without decoding %i channels", channels => {
  const input = fixture(channels);
  const decode = vi.spyOn(Float64Array, "from");
  const result = processAudio([input], [], { type: "raw" }, limits);
  expect(result).toMatchObject({ stderr: "", exitCode: 0, outputClips: [0], profiles: [] });
  expect(result.outputs).toEqual([input.slice(44)]);
  expect(result.outputs[0]!.buffer).not.toBe(input.buffer);
  expect(decode).not.toHaveBeenCalled();
});

it.each([
  { output: { endian: "be" } }, { output: { encoding: "unsigned-integer" } },
  { output: { bits: 8 } }, { output: { rate: 16000 } }, { output: { channels: 2 } },
  { input: { volume: .5 } }, { input: { rate: 16000 } },
  { processing: { guard: true } }, { processing: { norm: -6 } },
  { processing: { replayGain: "track" } }, { processing: { combine: "mix" } },
  { effects: ["gain", "-6"] }, { effects: ["dither"] }
] satisfies { output?: FormatOptions; input?: FormatOptions; processing?: ProcessingOptions; effects?: string[] }[])(
  "keeps requested transformations on the decoded path: %j", settings => {
    const input = fixture();
    const decode = vi.spyOn(Float64Array, "from");
    const run = () => processAudio([input], settings.effects ?? [], { type: "raw", ...settings.output },
      limits, [settings.input ?? {}], settings.processing);
    // Explicit dither on raw output retains its existing diagnostic.
    if (settings.effects?.[0] === "dither") expect(run).toThrow("dither supports only PCM WAV output");
    else if (settings.processing?.combine === "mix") expect(run).toThrow("Combining requires at least two input files");
    else expect(run().exitCode).toBe(0);
    expect(decode).toHaveBeenCalled();
  }
);

it.each([0, 1, 2, 3, 4])("matches the decoder for %i missing payload bytes", missing => {
  const input = fixture(2).slice(0, 84 - missing);
  const actual = processAudio([input], [], { type: "raw" }, limits);
  const decoded = processAudio([input], [], { type: "raw", bits: 16 }, limits);
  expect(actual).toEqual(decoded);
});

it.each([
  { maxSamples: 9, error: "Audio sample limit exceeded" },
  { maxWorkSamples: 9, error: "Audio work limit exceeded" },
  { maxOutputBytes: 19, error: "Output byte limit exceeded" },
  { maxFiles: 0, error: "Output file limit exceeded" }
])("enforces resource limits: $error", ({ error, ...budget }) => {
  expect(() => processAudio([fixture()], [], { type: "raw" }, { ...limits, ...budget })).toThrow(error);
});

it("admits the payload before allocation and releases its retained storage", () => {
  const input = fixture();
  let live = 0;
  const memory = new AudioMemory({ reserve(bytes) {
    if (live + bytes > input.length * 32 + 20) throw new Error("memory exhausted");
    live += bytes;
    return () => { live -= bytes; };
  } });
  try {
    expect(processAudio([input], [], { type: "raw" }, limits, [], { memory }).outputs[0]).toEqual(input.slice(44));
    expect(live).toBe(input.length * 32 + 20);
  } finally { memory.release(); }
  expect(live).toBe(0);
});

it("checks cancellation and the owner before copying output", () => {
  const input = fixture();
  const reason = new Error("owner stopped audio");
  const controller = new AbortController();
  controller.abort(reason);
  expect(() => processAudio([input], [], { type: "raw" }, limits, [], { signal: controller.signal })).toThrow(reason);
  expect(() => processAudio([input], [], { type: "raw" }, limits, [], { checkBudget() { throw reason; } })).toThrow(reason);
});

it.each([false, true])("respects a shortened data declaration (ignore length: %s)", ignoreLength => {
  const input = fixture();
  new DataView(input.buffer, input.byteOffset, input.byteLength).setUint32(40, 8, true);
  const options = [{ ignoreLength }];
  const actual = processAudio([input], [], { type: "raw" }, limits, options);
  expect(actual).toEqual(processAudio([input], [], { type: "raw", bits: 16 }, limits, options));
  expect(actual.outputs[0]).toEqual(input.slice(44, ignoreLength ? undefined : 52));
});

it("excludes metadata and odd chunk padding from the payload", () => {
  const original = fixture();
  const input = new Uint8Array(original.length + 12);
  input.set(original.subarray(0, 36));
  input.set([74, 85, 78, 75, 3, 0, 0, 0, 1, 2, 3, 0], 36); // JUNK
  input.set(original.subarray(36), 48);
  new DataView(input.buffer).setUint32(4, input.length - 8, true);
  expect(processAudio([input], [], { type: "raw" }, limits).outputs).toEqual([original.slice(44)]);
});

it.each([0, 12, 22])("retains invalid WAV header failures at byte %i", offset => {
  const input = fixture();
  input[offset] = 0;
  const run = (output: FormatOptions) => {
    try { return processAudio([input], [], output, limits); }
    catch (error) { return (error as Error).message; }
  };
  const expected = run({ type: "raw", bits: 16 });
  expect(typeof expected).toBe("string");
  expect(run({ type: "raw" })).toEqual(expected);
});

it.each([8, 24, 32])("leaves %i-bit WAV on the decoded path", bits => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(-.5, 0, .5)] },
    { bitsPerSample: bits as 8 | 24 | 32 });
  const decode = vi.spyOn(Float64Array, "from");
  expect(processAudio([input], [], { type: "raw" }, limits).exitCode).toBe(0);
  expect(decode).toHaveBeenCalled();
});

it("retains concatenation and progress diagnostics", () => {
  const input = fixture();
  expect(processAudio([input, input], [], { type: "raw" }, limits).outputs[0])
    .toEqual(Uint8Array.from([...input.slice(44), ...input.slice(44)]));
  const result = processAudio([input], [], { type: "raw" }, limits, [], { progress: true });
  expect(result.outputs[0]).toEqual(input.slice(44));
  expect(result.stderr).toBe("Input 1\nChannels       : 1\nSample Rate    : 8000\n\nOut: 10 samples\nDone.\n");
});

it("propagates a budget refusal during packet copying and releases memory", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(16384)] }, { bitsPerSample: 16 });
  let live = 0, allocated = false;
  const reason = new Error("stop copying");
  const memory = new AudioMemory({ reserve(bytes) {
    live += bytes;
    if (bytes === 32768) allocated = true;
    return () => { live -= bytes; };
  } });
  try {
    expect(() => processAudio([input], [], { type: "raw" }, limits, [], {
      memory, checkBudget() { if (allocated) throw reason; }
    })).toThrow(reason);
  } finally { memory.release(); }
  expect(live).toBe(0);
});


it("decodes big-endian PCM16 before writing little-endian raw", () => {
  const input = fixture();
  const expected = input.slice(44);
  wavToRifx(input, 2);
  const decode = vi.spyOn(Float64Array, "from");
  expect(processAudio([input], [], { type: "raw" }, limits).outputs).toEqual([expected]);
  expect(decode).toHaveBeenCalled();
});

it("preserves an empty PCM16 payload", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(0)] }, { bitsPerSample: 16 });
  expect(processAudio([input], [], { type: "raw" }, limits))
    .toEqual(processAudio([input], [], { type: "raw", bits: 16 }, limits));
});

it.each(["-", "out.raw"])("writes owned PCM bytes to %s and releases invocation memory", async output => {
  const input = fixture();
  const fs = createMemoryFuseFileSystem();
  let live = 0;
  const stdout = vi.fn(async (_bytes: Uint8Array) => { expect(live).toBeGreaterThanOrEqual(input.length - 44); });
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const context: CommandContext = {
      command: "sox", args: ["in.wav", "-t", "raw", output], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: stdout }, stderr: { write: stderr },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
    };
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(output === "-" ? stdout.mock.calls[0]![0] : await readFuseFile(fs, "/out.raw")).toEqual(input.slice(44));
    expect(stderr).not.toHaveBeenCalled();
    expect(live).toBe(0);
  } finally { fs.destroy(); }
});
