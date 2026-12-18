import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeId3, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function fixture(limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 }));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    args: ["--replay-gain", "off", "in.wav", "out.wav"],
    cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, context, command: createSoxCommand({ limits }) };
}

// SoX 14.4.2 sox.c replay_gain_mode: off never applies track or album gain.
it.each([["--replay-gain", "off"], ["--replay-gain=off"]])("copies PCM16 with %j", async (...options) => {
  const { fs, samples, stdout, stderr, context, command } = await fixture();
  expect(await command.execute({ ...context, args: [...options, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  const first = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(first).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(first).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(first);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("preserves $error with replay gain off", async ({ limits, error }) => {
  const { fs, stderr, context, command } = await fixture(limits);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await command.execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("preserves cancellation with replay gain off", async () => {
  const { fs, context, command } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const reason = new Error("stop replay gain copy");
  await expect(command.execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("ignores replay gain tags in off mode", async () => {
  const { fs, samples, context, command, stderr } = await fixture();
  const tags = { REPLAYGAIN_TRACK_GAIN: "+6.0 dB", replaygain_album_gain: "-6.0 dB", title: "Keep title" };
  const id3 = encodeId3(tags);
  const chunk = Buffer.alloc(8 + id3.length + id3.length % 2);
  chunk.write("id3 ");
  chunk.writeUInt32LE(id3.length, 4);
  chunk.set(id3, 8);
  const input = Buffer.concat([await readFuseFile(fs, "/in.wav"), chunk]);
  input.writeUInt32LE(input.length - 8, 4);
  expect(parseAudio(input).tags).toMatchObject(tags);
  await writeFuseFile(fs, "/in.wav", input);
  const result = await command.execute(context);
  expect(result, Buffer.concat(stderr).toString()).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(parseAudio(output).tags).toEqual({ title: "Keep title" });
});

it.each([
  ["--replay-gain"], ["--replay-gain="], ["--replay-gain", "track"],
  ["--replay-gain", "album"], ["--replay-gain=invalid"]
])("rejects missing or unsupported mode %j", async (...options) => {
  const { fs, context, command, stderr } = await fixture();
  expect(await command.execute({ ...context, args: options })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("--replay-gain supports only off");
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});
