import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 }));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const read = vi.fn(async () => ({ done: true as const, value: undefined }));
  const context = {
    args: ["--no-clobber", "in.wav", "out.wav"],
    cwd: "/", env: {}, fs, terminal: () => false,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: () => ({ next: read }) },
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, read, context, command: createSoxCommand() };
}

// SoX 14.4.2 sox.c:1425-1440,2380: nonterminal no-clobber never asks for confirmation.
it("copies PCM16 to a new virtual destination with --no-clobber", async () => {
  const { fs, samples, stdout, stderr, read, context, command } = await fixture();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(bytes).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(bytes).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(bytes);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
});

it.each(["out.wav", "/out.wav"])("preserves existing %s without reading stdin or prompting", async (output) => {
  const { fs, stdout, stderr, read, context, command } = await fixture();
  const sentinel = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.125)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/out.wav", sentinel);
  expect(await command.execute({ ...context, args: ["--no-clobber", "in.wav", output] })).toEqual({ exitCode: 1 });
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
  expect(Buffer.concat(stderr).toString()).toContain("already exists");
  expect(stdout).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it("rejects an existing destination before processing or consuming audio stdin", async () => {
  const { fs, read, stderr, context } = await fixture();
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const command = createSoxCommand({ limits: { maxOutputBytes: 1 } });
  expect(await command.execute({ ...context, args: ["--no-clobber", "-t", "wav", "-", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("already exists");
  expect(read).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});

it("retains the output budget for a new destination", async () => {
  const { stderr, context } = await fixture();
  expect(await createSoxCommand({ limits: { maxOutputBytes: 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit");
});

it.each([
  { options: ["--no-clobber", "--clobber"], exitCode: 0 },
  { options: ["--clobber", "--no-clobber"], exitCode: 1 }
])("uses the last overwrite option: $options", async ({ options, exitCode }) => {
  const { fs, samples, context, command } = await fixture();
  const sentinel = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.125)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/out.wav", sentinel);
  expect(await command.execute({ ...context, args: [...options, "in.wav", "out.wav"] })).toEqual({ exitCode });
  const bytes = await readFuseFile(fs, "/out.wav");
  if (exitCode) expect(bytes).toEqual(sentinel);
  else expect(decodePcm(bytes).channels).toEqual([samples]);
});

it.each(["-", "-n"])("allows the %s output device", async (output) => {
  const { stdout, stderr, context, command } = await fixture();
  expect(await command.execute({ ...context, args: ["--no-clobber", "in.wav", output] })).toEqual({ exitCode: 0 });
  expect(stderr).toEqual([]);
  if (output === "-") expect(decodePcm(Buffer.concat(stdout)).channels[0]).toHaveLength(4);
  else expect(stdout).toEqual([]);
});
