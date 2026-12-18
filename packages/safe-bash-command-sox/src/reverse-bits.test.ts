import { expect, it, onTestFinished } from "vitest";
import { encodeWav, parseAudio, decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(-0.859375)] }, { bitsPerSample: 8 });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    cwd: "/", env: {}, fs, stdin: (async function* () {})(),
    signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, input, stdout, stderr, context };
}

// SoX 14.4.2 sox.c / formats_i.c / raw.c: -X reverses the bits in each sample byte.
it("reverses PCM8 bits without changing WAV headers, padding, or the input", async () => {
  const { fs, input, context, stdout, stderr } = await fixture();
  const command = createSoxCommand();
  expect(input[44]).toBe(0x12);
  expect(await command.execute({ ...context, args: ["in.wav", "-b", "8", "-X", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  const expected = input.slice();
  expected[44] = 0x48;
  expect(output).toEqual(expected);
  expect(parseAudio(output).streams[0]).toMatchObject({ sampleRate: 8, channels: 1, bitsPerSample: 8, samples: 1 });
  expect([...decodePcm(parseAudio(output)).channels[0]!]).toEqual([-56 / 128]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(input);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
});

it("preserves metadata and reverses bits in every byte of PCM16 stereo", async () => {
  const { fs, context } = await fixture();
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0x1234 / 32768), Float64Array.of(-0x1234 / 32768)] }, { bitsPerSample: 16, tags: { title: "Keep metadata" } });
  await writeFuseFile(fs, "/in.wav", input);
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "-X", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).tags).toEqual({ title: "Keep metadata" });
  expect([...parseAudio(output).nodes.find(node => node.type === "data")!.data]).toEqual([0x2c, 0x48, 0x33, 0xb7]);
  expect(output.subarray(0, -4)).toEqual(input.subarray(0, -4));
});

it.each([
  { maxSamples: 3 }, { maxOutputBytes: 47 }, { maxWorkSamples: 20 }
])("keeps output untouched when a budget rejects -X: %j", async limits => {
  const { fs, context, stderr } = await fixture();
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8, channels: [Float64Array.of(-.859375, 0, .5, -.5)] }, { bitsPerSample: 8 }));
  await writeFuseFile(fs, "/out.wav", Uint8Array.of(1, 2, 3));
  expect(await createSoxCommand({ limits }).execute({ ...context, args: ["in.wav", "-b", "8", "-X", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("limit");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(Uint8Array.of(1, 2, 3));
});

it.each([
  ["-X", "in.wav", "out.wav"],
  ["in.wav", "-X", "out.flac"],
  ["in.wav", "-X", "-e", "float", "-b", "32", "out.wav"]
])("rejects unsupported reversal layouts without writing output: %j", async (...args) => {
  const { fs, context, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("-X is supported only for PCM WAV output");
  await expect(readFuseFile(fs, "/" + args.at(-1))).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves cancellation before bit conversion", async () => {
  const { fs, context } = await fixture();
  const reason = new Error("stop bit conversion");
  await expect(createSoxCommand().execute({ ...context, signal: AbortSignal.abort(reason), args: ["in.wav", "-X", "out.wav"] })).rejects.toBe(reason);
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});
