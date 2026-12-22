import { createHash } from "node:crypto";
import { decodePcm, encodeWav, probeAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./tagged-wav-reference.json" with { type: "json" };

async function convert(fixture: typeof reference.cases[number], limits: Partial<SoxLimits> = {}, flags: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const [path, hex] = Object.entries(fixture.files)[0]!;
  const input = Buffer.from(hex!, "hex");
  await writeFuseFile(fs, path, input);
  await writeFuseFile(fs, "/out.wav", new TextEncoder().encode("sentinel"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: ["-D", path, ...flags, "/out.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  const result = await createSoxCommand({ limits }).execute(context);
  expect(await readFuseFile(fs, path)).toEqual(new Uint8Array(input));
  const output = await readFuseFile(fs, "/out.wav");
  if (result.exitCode === 0) {
    expect(await createSoxCommand().execute({ ...context, args: ["--i", "-a", "/out.wav"] })).toEqual({ exitCode: 0 });
    expect(Buffer.concat(stdout).toString()).toBe(fixture.annotations);
  }
  return { ...result, stderr: Buffer.concat(stderr).toString(), output };
}

it.each(reference.cases)("converts $name with native PCM and no WAV annotations", async fixture => {
  const result = await convert(fixture, {}, fixture.args.slice(2, -1));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(probeAudio(result.output)).toMatchObject({
    tags: {}, streams: [{ sampleRate: 8000, channels: 1, samples: fixture.samples, bitsPerSample: fixture.bits }]
  });
  const samples = decodePcm(result.output).channels[0]!;
  const pcm = Buffer.alloc(samples.length * 3);
  samples.forEach((sample, index) => pcm.writeIntLE(Math.round(sample * 2 ** 23), index * 3, 3));
  expect(createHash("sha256").update(pcm).digest("hex")).toBe(fixture.pcm24Sha256);
  // Explicit comment suppression already converts these clips. Annotation
  // inheritance must not change its PCM, including the decoder's Vorbis timing.
  const explicit = await convert(fixture, {}, [...fixture.args.slice(2, -1), "--comment", ""]);
  expect(explicit.exitCode, explicit.stderr).toBe(0);
  expect(result.output).toEqual(explicit.output);
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 2047 }, error: "Output byte limit exceeded" },
  { limits: { maxSamples: 1023 }, error: "Audio sample limit exceeded" },
  { limits: { maxWorkSamples: 1023 }, error: "Audio work limit exceeded" },
  { limits: {}, flags: ["-b", "7"], error: "Unsupported WAV precision" }
])("preserves the destination on $error for tagged input", async ({ limits, error, flags }) => {
  const result = await convert(reference.cases[0]!, limits, flags);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(new TextDecoder().decode(result.output)).toBe("sentinel");
});

it("keeps unsupported-tag validation in the shared WAV serializer", () => {
  expect(() => encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0)] }, {
    tags: { TITLE: "First" }
  })).toThrow("Unsupported WAV tag: TITLE");
});
