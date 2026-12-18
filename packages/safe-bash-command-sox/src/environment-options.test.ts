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
  const sentinel = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.125)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/out.wav", sentinel);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const read = vi.fn(async () => ({ done: true as const, value: undefined }));
  const context = {
    args: ["in.wav", "out.wav"], cwd: "/", env: { SOX_OPTS: "--no-clobber" }, fs,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: () => ({ next: read }) },
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, sentinel, stdout, stderr, read, context };
}

// SoX 14.4.2 sox.c:2627-2652 prepends virtual SOX_OPTS before explicit arguments.
it("honors virtual SOX_OPTS=--no-clobber without replacing the existing PCM16 output", async () => {
  const { fs, sentinel, stdout, stderr, read, context } = await fixture();
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
  expect(Buffer.concat(stderr).toString()).toContain("already exists");
  expect(stdout).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it.each([undefined, "", "--no-clobber"])("allows explicit --clobber over SOX_OPTS=%s", async (options) => {
  const { fs, samples, stdout, stderr, context } = await fixture();
  expect(await createSoxCommand().execute({
    ...context, env: options === undefined ? {} : { SOX_OPTS: options },
    args: ["--clobber", "in.wav", "out.wav"]
  })).toEqual({ exitCode: 0 });
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(bytes).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(bytes).channels).toEqual([samples]);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it.each([
  "  '--no-clobber' \t-r \"8\"\n",
  "--no-clobb\\er",
  "--clobber --no-clobber"
])("tokenizes quoted, escaped and ordered environment options: %s", async (options) => {
  const { fs, sentinel, stderr, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, env: { SOX_OPTS: options } })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("already exists");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});

it.each([
  { text: " ".repeat(65537), limits: {}, error: "SOX_OPTS byte limit" },
  { text: "é".repeat(32769), limits: {}, error: "SOX_OPTS byte limit" },
  { text: "-q ".repeat(4097), limits: {}, error: "SOX_OPTS token limit" },
  { text: "--no-clobber\0", limits: {}, error: "must not contain NUL" },
  { text: "--no-clobber", limits: { maxInputBytes: 10 }, error: "Input byte limit" },
  { text: "--no-clobber", limits: { maxWorkSamples: 11 }, error: "Audio work limit" },
  { text: "  ", limits: { maxInputBytes: 52 }, error: "EFBIG" },
  { text: '-t "$(touch /injected)"', limits: {}, error: "Unsupported audio format" },
  { text: "-t $AUDIODRIVER", limits: {}, error: "Unsupported audio format" }
])("rejects invalid or over-budget environment text before writing: $error", async ({ text, limits, error }) => {
  const { fs, sentinel, stdout, stderr, read, context } = await fixture();
  expect(await createSoxCommand({ limits }).execute({ ...context, env: { SOX_OPTS: text } })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
  expect(stdout).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it("keeps ordinary copy and help working with virtual device environment names", async () => {
  const { fs, samples, stdout, stderr, context } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, env: { AUDIODRIVER: "alsa", AUDIODEV: "/dev/dsp" } })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});

it("preserves cancellation before parsing environment options", async () => {
  const { fs, sentinel, context } = await fixture();
  const reason = new Error("cancelled");
  await expect(createSoxCommand().execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});
