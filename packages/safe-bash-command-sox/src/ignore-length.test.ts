import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function fixture(limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(.25, .5, -.25, -.5);
  const bytes = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
  // SoX 14.4.2 wav.c: ignore_length reads to EOF, regardless of data length.
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(40, 4, true);
  await writeFuseFile(fs, "/in.wav", bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    args: ["--ignore-length", "in.wav", "out.wav"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout.push(data.slice()); } },
    stderr: { write: async (data: Uint8Array) => { stderr.push(data.slice()); } }
  } as unknown as CommandContext;
  return { fs, bytes, samples, stdout, stderr, context, command: createSoxCommand({ limits }) };
}

it("reads all four PCM16 frames despite a two-frame data length", async () => {
  const { fs, bytes, samples, stdout, stderr, context, command } = await fixture();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(bytes);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  await writeFuseFile(fs, "/ordinary.wav", encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 }));
  expect(await command.execute({ ...context, args: ["ordinary.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(output);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("--ignore-length");
});

it.each([4, 0xffffffff])("reads chunked stdin through EOF with declared length %i", async (length) => {
  const { fs, bytes, samples, context, command } = await fixture();
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(40, length, true);
  let ended = false;
  const stdin = (async function* () {
    for (let i = 0; i < bytes.length; i += 3) yield bytes.subarray(i, i + 3);
    ended = true;
  })();
  expect(await command.execute({ ...context, args: ["--ignore-length", "-t", "wav", "-", "out.wav"], stdin })).toEqual({ exitCode: 0 });
  expect(ended).toBe(true);
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([samples]);
});

it("does not invent a sample from an incomplete final PCM16 frame", async () => {
  const { fs, bytes, samples, context, command } = await fixture();
  await writeFuseFile(fs, "/in.wav", bytes.subarray(0, bytes.length - 1));
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([samples.slice(0, 3)]);
});

it("applies ignore-length only to the next input", async () => {
  const { fs, samples, context, command } = await fixture();
  expect(await command.execute({ ...context, args: ["--ignore-length", "in.wav", "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([
    Float64Array.of(...samples, ...samples.slice(0, 2))
  ]);
});

it.each([
  { limits: { maxInputBytes: 51 }, error: "EFBIG" },
  { limits: { maxSamples: 3 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 3 }, error: "work limit" },
  { limits: { maxOutputBytes: 51 }, error: "Output byte limit" }
])("preserves $error using actual input length", async ({ limits, error }) => {
  const { fs, stderr, context, command } = await fixture(limits);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await command.execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("enforces the byte budget while reading stdin through EOF", async () => {
  const { fs, bytes, stderr, context, command } = await fixture({ maxInputBytes: 51 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const stdin = (async function* () { yield bytes.subarray(0, 48); yield bytes.subarray(48); })();
  expect(await command.execute({ ...context, args: ["--ignore-length", "-t", "wav", "-", "out.wav"], stdin })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Input byte limit");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("preserves cancellation during stdin reads", async () => {
  const { fs, bytes, context, command } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const controller = new AbortController(), reason = new Error("stop reading");
  const stdin = (async function* () { yield bytes.subarray(0, 48); controller.abort(reason); yield bytes.subarray(48); })();
  await expect(command.execute({ ...context, args: ["--ignore-length", "-t", "wav", "-", "out.wav"], stdin, signal: controller.signal })).rejects.toBe(reason);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});
