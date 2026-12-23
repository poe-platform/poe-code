import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, bits = 16) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", String(bits), "out.wav", ...args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 dither.c:start returns SOX_EFF_NULL when input precision <= output
// precision, or output precision > 24.
it.each([
  ["trim", "0", "4s", "dither"],
  ["dither"],
  ["dither", "trim", "0", "4s"],
  ["trim", "0", "4s"]
])("preserves PCM16 dither/trim identity: %j", async (...args) => {
  const result = await run(args, { maxSamples: 4, maxOutputBytes: 52 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
  expect(new DataView(result.bytes.buffer, result.bytes.byteOffset).getUint16(34, true)).toBe(16);
});

it("accepts precision above 24 after sample processing", async () => {
  const result = await run(["vol", "0.5", "dither"], {}, 32);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels[0]).toEqual(Float64Array.of(.125, .25, -.125, -.25));
});

it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 3 }, error: "work limit" },
  { limits: { maxOutputBytes: 51 }, error: "Output byte limit" }
])("rejects $error before output allocation or file mutation", async ({ limits, error }) => {
  const result = await run(["trim", "0", "4s", "dither"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([["NaN"], ["Infinity"], ["-p", "NaN"], ["-p", "8"], ["-s"]])(
  "rejects unsupported dither options: %j", async (...args) => {
    const result = await run(["dither", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("dither takes no arguments");
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([
  { args: ["dither"], bits: 8 },
  { args: ["vol", "0.5", "dither"], bits: 16 },
  { args: ["vol", "0.5", "dither"], bits: 24 }
])("dithers to $bits bits: $args", async ({ args, bits }) => {
  const result = await run(args, {}, bits);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const gain = args[0] === "vol" ? .5 : 1;
  for (const [index, sample] of decodePcm(result.bytes).channels[0]!.entries())
    expect(Math.abs(sample - [.25, .5, -.25, -.5][index]! * gain)).toBeLessThanOrEqual(2 ** (1 - bits));
});

it("dithers when a later input has higher precision and skips a second dither", () => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const inputs = [encodeWav(pcm, { bitsPerSample: 16 }), encodeWav(pcm, { bitsPerSample: 24 })];
  const once = processAudio(inputs, ["dither"], { bits: 16 }, { maxSamples: 4 }, [], { repeatable: true });
  const twice = processAudio(inputs, ["dither", "dither"], { bits: 16 }, { maxSamples: 4 }, [], { repeatable: true });
  expect(twice).toEqual(once);
  expect(once.exitCode).toBe(0);
  expect(once.stderr).toBe("");
  expect(decodePcm(once.outputs[0]!).channels[0]).toHaveLength(2);
});

it("retains cancellation and the channel cap", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25)] });
  const reason = new Error("cancel dither identity");
  expect(() => processAudio([input], ["vol", ".333", "dither"], { bits: 16 }, { maxSamples: 65 }, [],
    { signal: AbortSignal.abort(reason) })).toThrow(reason);
  const wide = encodeWav({
    sampleRate: 8000, channels: Array.from({ length: 65 }, () => Float64Array.of(.25))
  }, { bitsPerSample: 16 });
  expect(() => processAudio([wide], ["dither"], { bits: 16 }, { maxSamples: 65 }))
    .toThrow("Audio sample limit exceeded");
});
