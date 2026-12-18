import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";

const samples = [0.25, 0.5, -0.25, -0.5];

async function run(args: string[], limits: Partial<SoxLimits> = {}, channels = [samples]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels: channels.map((channel) => Float64Array.from(channel)) });
  await writeFuseFile(fs, "/in.wav", input);
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "out.wav", ...args],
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

// SoX 14.4.2 sox(1): repeat COUNT adds COUNT copies; the default is one.
it.each([
  { args: ["repeat", "0"], expected: samples },
  { args: ["repeat", "1"], expected: [...samples, ...samples] },
  { args: ["repeat", "2"], expected: [...samples, ...samples, ...samples] },
  { args: ["repeat"], expected: [...samples, ...samples] },
  { args: ["repeat", "reverse", "trim", "1s", "3s"], expected: [-0.25, 0.5, 0.25] },
  { args: ["trim", "1s", "2s", "repeat", "2"], expected: [0.5, -0.25, 0.5, -0.25, 0.5, -0.25] },
  { args: ["reverse"], expected: [-0.5, -0.25, 0.5, 0.25] }
])("renders exact samples for $args", async ({ args, expected }) => {
  const result = await run(args);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8);
  expect(pcm.channels.map((channel) => Array.from(channel))).toEqual([expected]);
});

it("repeats each stereo channel independently", async () => {
  const result = await run(["repeat", "2"], {}, [[0.25, 0.5], [-0.5, -0.25]]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes).channels.map((channel) => Array.from(channel))).toEqual([
    [0.25, 0.5, 0.25, 0.5, 0.25, 0.5],
    [-0.5, -0.25, -0.5, -0.25, -0.5, -0.25]
  ]);
});

it.each(["-1", "1.5", "NaN", "Infinity", "-", "", "9007199254740991", "9007199254740992", "2x", "0x2", "1e2"])(
  "rejects invalid repeat count %j without replacing output", async (count) => {
    const result = await run(["repeat", count]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("repeat count");
  }
);

it.each([
  { limits: { maxSamples: 11 }, error: "sample limit" },
  { limits: { maxWorkSamples: 25 }, error: "work limit" },
  { limits: { maxOutputBytes: 67 }, error: "Output byte limit" }
])("rejects $error before allocating repeated samples", ({ limits, error }) => {
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.from(samples)] });
  const allocations: number[] = [];
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      if (typeof args[0] === "number") allocations.push(args[0]);
      return Reflect.construct(target, args);
    }
  }));
  try {
    expect(() => processAudio([input], ["repeat", "2"], {}, { maxSamples: 100, ...limits })).toThrow(error);
    expect(allocations).not.toContain(12);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("accepts exact sample and WAV output bounds", async () => {
  const result = await run(["repeat", "2"], { maxSamples: 12, maxOutputBytes: 68 });
  expect(result.exitCode).toBe(0);
  expect(result.bytes).toHaveLength(68);
});

it("counts all channels in expansion limits and preserves the old output", async () => {
  const result = await run(["repeat", "2"], { maxSamples: 11 }, [[0.25, 0.5], [-0.5, -0.25]]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("sample limit");
});

it("finishes empty input without looping over the repeat count", () => {
  const input = encodeWav({ sampleRate: 8, channels: [new Float64Array(0)] });
  const result = processAudio([input], ["repeat", "9007199254740990"], {}, { maxSamples: 10 });
  expect(decodePcm(result.outputs[0]!).channels[0]).toHaveLength(0);
});
