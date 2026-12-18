import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function fixture(limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8, channels: [Float64Array.of(0.25000762939453125)]
  }, { bitsPerSample: 24 });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    args: ["--no-dither", "in.wav", "-b", "16", "out.wav"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, input, stdout, stderr, context, command: createSoxCommand({ limits }) };
}

// SoX 14.4.2 sox.c: --no-dither/-D suppress automatic dither, independently
// of an explicit dither effect. The PCM24 sample rounds to exactly 0.25 in PCM16.
it.each(["--no-dither", "-D"])("reduces PCM24 deterministically with %s", async (option) => {
  const { fs, input, stdout, stderr, context: baseContext, command } = await fixture();
  const context = { ...baseContext, args: [option, ...baseContext.args.slice(1)] };
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const first = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(first).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 1
  });
  expect(decodePcm(first)).toEqual({ sampleRate: 8, channels: [Float64Array.of(0.25)] });
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/out.wav")).toEqual(first);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it("preserves ordinary copy and help", async () => {
  const { fs, input, stdout, stderr, context, command } = await fixture();
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/copy.wav"))).toEqual(decodePcm(input));
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});

it.each(["", "--no-dither", "-D"])("retains explicit dither validation with %j", async (option) => {
  const { fs, stderr, context, command } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await command.execute({
    ...context, args: [...(option ? [option] : []), "in.wav", "-b", "16", "out.wav", "dither"]
  })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("dither supports only non-reducing PCM precision");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("preserves $error with --no-dither", async ({ limits, error }) => {
  const { fs, stderr, context, command } = await fixture(limits);
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8, channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)]
  }, { bitsPerSample: 24 }));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await command.execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("preserves cancellation with --no-dither", async () => {
  const { fs, context, command } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const reason = new Error("stop no-dither conversion");
  await expect(command.execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});
