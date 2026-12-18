import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  const input = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const stdin = vi.fn(async function* () { yield input; });
  const context = {
    cwd: "/", env: {}, fs, stdin: { [Symbol.asyncIterator]: stdin },
    signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, input, stdout, stderr, stdin, context };
}

// SoX 14.4.2 sox.c: buffer sizes must exceed 16; input_bufsiz overrides bufsiz.
it.each([
  ["--buffer", "8192"],
  ["--input-buffer", "8192"],
  ["--buffer", "8192", "--input-buffer", "8192"],
  ["--input-buffer", "8192", "--buffer", "8192"],
  ["--buffer=17", "--input-buffer=17"]
])("preserves the four-frame PCM16 fixture with %j", async (...options) => {
  const { fs, samples, stdout, stderr, context } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, args: [...options, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).streams[0]).toMatchObject({ codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4 });
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(output);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it.each(["--buffer", "--input-buffer"])("rejects invalid %s before reading audio", async (option) => {
  const { context, stdin, stderr } = await fixture();
  for (const value of ["16", "0", "-1", "17.5", "NaN", "Infinity", "9007199254740992", ""]) {
    stderr.length = 0;
    expect(await createSoxCommand().execute({ ...context, args: [option, value, "-t", "wav", "-", "out.wav"] })).toEqual({ exitCode: 1 });
    expect(Buffer.concat(stderr).toString()).toContain("must be an integer > 16");
    expect(stdin).not.toHaveBeenCalled();
  }
});

it.each([
  ["--buffer", "8192", "--input-buffer", "64"],
  ["--input-buffer", "64", "--buffer", "8192"]
])("uses the explicit input buffer regardless of order: %j", async (...options) => {
  const { context, fs, samples } = await fixture();
  const command = createSoxCommand({ limits: { maxInputBytes: 64, maxOutputBytes: 8192 } });
  expect(await command.execute({ ...context, args: [...options, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([samples]);
});

it.each([
  { args: ["--buffer", "65"], limits: { maxInputBytes: 64 }, message: "Input buffer byte limit exceeded" },
  { args: ["--input-buffer", "65"], limits: { maxInputBytes: 64 }, message: "Input buffer byte limit exceeded" },
  { args: ["--buffer", "65", "--input-buffer", "17"], limits: { maxOutputBytes: 64 }, message: "Output buffer byte limit exceeded" }
])("admits requested buffers before reads: $args", async ({ args, limits, message }) => {
  const { context, stdin, stderr, fs } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand({ limits }).execute({ ...context, args: [...args, "-t", "wav", "-", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(message);
  expect(stdin).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it.each([
  { maxInputBytes: 51 }, { maxOutputBytes: 51 }, { maxSamples: 3 }
])("does not raise audio limits: %j", async (limits) => {
  const { context, stderr } = await fixture();
  expect(await createSoxCommand({ limits }).execute({ ...context, args: ["--buffer", "17", "--input-buffer", "17", "in.wav", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).not.toContain("Unknown option");
});

it("keeps ordinary help available", async () => {
  const { context, stdout, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});
