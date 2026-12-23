import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./dither-reference.json" with { type: "json" };

async function run(repeatable: boolean, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.from({ length: 2048 }, (_, i) =>
    Math.round(1700 * Math.sin(2 * Math.PI * 440 * i / 8000) +
      300 * Math.sin(2 * Math.PI * 2900 * i / 8000)) / 32768);
  const input = encodeWav({ sampleRate: 8000, channels: [samples] }, { bitsPerSample: 16 });
  expect(createHash("sha256").update(input).digest("hex")).toBe(reference.inputSha256);
  await writeFuseFile(fs, "/input.wav", input);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/output.wav", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: [...(repeatable ? ["-R"] : []), "-D", "input.wav", "-b", "16", "output.wav", "vol", ".333", "dither"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/output.wav");
  expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
  expect(stdout).toEqual([]);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, samples, stderr: Buffer.concat(stderr).toString() };
}

it.each([false, true])("dithers volume-scaled PCM16 (repeatable=%s)", async repeatable => {
  for (let repetition = 0; repetition < 2; repetition++) {
    const result = await run(repeatable);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(parseAudio(result.bytes).streams[0]).toMatchObject({
      codec: "pcm", sampleRate: 8000, channels: 1, bitsPerSample: 16, samples: 2048
    });
    const samples = decodePcm(result.bytes).channels[0]!;
    let changed = 0;
    for (let i = 0; i < samples.length; i++) {
      const scaled = result.samples[i]! * .333 * 32768;
      const actual = samples[i]! * 32768;
      expect(Number.isInteger(actual)).toBe(true);
      expect(Math.abs(actual - scaled)).toBeLessThan(1.5);
      if (actual !== Math.round(scaled)) changed++;
    }
    expect(changed).toBeGreaterThan(100);
    if (repeatable) {
      const native = Buffer.from(reference.outputPcm16Base64, "base64");
      expect(Array.from(samples, value => value * 32768)).toEqual(
        Array.from({ length: native.length / 2 }, (_, i) => native.readInt16LE(i * 2)));
    }
  }
});

it.each([
  { limits: { maxInputBytes: 4139 }, error: "EFBIG" },
  { limits: { maxSamples: 2047 }, error: "sample limit" },
  { limits: { maxWorkSamples: 8192 }, error: "work limit" },
  { limits: { maxOutputBytes: 4139 }, error: "Output byte limit" }
])("preserves $error during reducing dither", async ({ limits, error }) => {
  const result = await run(true, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});
