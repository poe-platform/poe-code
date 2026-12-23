import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

const samples = [536870912, -536870912, 1610612736, -1610612736, 1000000000, -1200000000, 100, 200, 0, 0, 0, 0];
const warning = "sox WARN vol: vol clipped 3 samples; decrease volume?\n";

async function run(input: number[], bits: 16 | 32, guard: string, effects: string[], limits: Partial<SoxLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const source = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(input, sample => sample / 2 ** 31)] }, { bitsPerSample: 32 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", source);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  let result;
  try {
    result = await createSoxCommand({ limits }).execute({
      command: "sox", args: ["--no-dither", ...(guard ? [guard] : []), "in.wav", "-b", String(bits), "out.wav", ...effects],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(), stdout: { write: async () => {} },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
    } satisfies CommandContext);
  } catch (error) {
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  }
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(source);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Recorded SoX 14.4.2, mono PCM32 input, 8000 Hz, --no-dither -G.
// PCM16 guard leaves room for conversion; PCM32 preserves both signed peaks.
it.each([
  { bits: 16 as const, effects: ["vol", "2"], output: [16384, -16384, 32767, -32767, 30517, -32767, 0, 0, 0, 0, 0, 0] },
  { bits: 16 as const, effects: ["vol", "2", "vol", "0.5"], output: [8192, -8192, 16384, -16384, 15259, -16384, 0, 0, 0, 0, 0, 0] },
  { bits: 32 as const, effects: ["vol", "2"], output: [1073741824, -1073741824, 2147483647, -2147483648, 2000000000, -2147483648, 200, 400, 0, 0, 0, 0] },
  { bits: 32 as const, effects: ["vol", "2", "vol", "0.5"], output: [536870912, -536870912, 1073741823, -1073741824, 1000000000, -1073741824, 100, 200, 0, 0, 0, 0] }
])("clips before later effects and preserves native PCM$bits: $effects", async ({ bits, effects, output }) => {
  const result = await run(samples, bits, "-G", effects);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe(warning);
  expect(Array.from(decodePcm(result.bytes).channels[0]!, sample => sample * 2 ** (bits - 1))).toEqual(output);
});

it.each(["", "-G", "--guard"])("matches independent signed saturation/truncation and literal clipped controls (%s)", async guard => {
  const clipped = samples.map(sample => Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, sample * 2)));
  const result = await run(samples, 32, guard, ["vol", "2", "vol", "0.5"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe(warning);
  expect(Array.from(decodePcm(result.bytes).channels[0]!, sample => sample * 2 ** 31))
    .toEqual(clipped.map(sample => Math.trunc(sample / 2)));
  const control = await run(clipped, 32, guard, ["vol", "0.5"]);
  expect(control.exitCode, control.stderr).toBe(0);
  expect(control.stderr).toBe("");
  expect(control.bytes).toEqual(result.bytes);
});

it.each([16, 32] as const)("preserves quiet signed samples with --guard at PCM%d", async bits => {
  const quiet = [1, -1, 3, -3, 7, -7, 19, -19, 10, -11, 0, 0];
  const result = await run(quiet, bits, "--guard", ["vol", "2", "vol", "0.5"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(Array.from(decodePcm(result.bytes).channels[0]!, sample => sample * 2 ** (bits - 1)))
    .toEqual(bits === 32 ? quiet : quiet.map(() => 0));
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "limit exceeded" },
  { limits: { maxSamples: 11 }, error: "limit exceeded" },
  { limits: { maxWorkSamples: 48 }, error: "limit exceeded" }
])("keeps guarded vol bounded without replacing output: $limits", async ({ limits, error }) => {
  const result = await run(samples, 32, "-G", ["vol", "2", "vol", "0.5"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("honors cancellation without replacing output", async () => {
  const reason = new Error("cancel guarded vol");
  await expect(run(samples, 32, "-G", ["vol", "2"], {}, AbortSignal.abort(reason))).rejects.toBe(reason);
});
