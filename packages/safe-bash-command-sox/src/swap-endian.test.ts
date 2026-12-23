import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

// SoX 14.4.2 sox.c: -x selects the opposite of native byte order.
const nativeLittleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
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

it("writes platform-opposite WAV PCM16 with -x and preserves ordinary copy/help", async () => {
  const { fs, input, context, stdout, stderr } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, args: ["in.wav", "-x", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(new TextDecoder().decode(output.subarray(0, 4))).toBe(nativeLittleEndian ? "RIFX" : "RIFF");
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  expect(view.getUint32(24, !nativeLittleEndian)).toBe(8);
  expect(view.getUint16(34, !nativeLittleEndian)).toBe(16);
  expect([...output.subarray(-8)]).toEqual(nativeLittleEndian
    ? [0x20, 0, 0x40, 0, 0xe0, 0, 0xc0, 0]
    : [0, 0x20, 0, 0x40, 0, 0xe0, 0, 0xc0]);
  expect(wavAst().parse(output).tracks[0]!.decodedAudio!.channelData.map(channel => Array.from(channel))).toEqual([Array.from(samples)]);
  expect(await command.execute({ ...context, args: ["in.wav", nativeLittleEndian ? "-B" : "-L", "explicit.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/explicit.wav")).toEqual(output);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(input);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
});

it("keeps the sample limit with -x", async () => {
  const { context, stderr, fs } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand({ limits: { maxSamples: 3 } }).execute({ ...context, args: ["in.wav", "-x", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("maxSamplesPerTrack");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("applies -x to raw input without carrying it into the output", async () => {
  const { context, fs, stderr } = await fixture();
  await writeFuseFile(fs, "/in.raw", Uint8Array.from(nativeLittleEndian
    ? [0x20, 0, 0x40, 0, 0xe0, 0, 0xc0, 0]
    : [0, 0x20, 0, 0x40, 0, 0xe0, 0, 0xc0]));
  expect(await createSoxCommand().execute({ ...context, args: ["-r", "8", "-c", "1", "-b", "16", "-x", "in.raw", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(new TextDecoder().decode(output.subarray(0, 4))).toBe("RIFF");
  expect(wavAst().parse(output).tracks[0]!.decodedAudio!.channelData.map(channel => Array.from(channel))).toEqual([Array.from(samples)]);
  expect(stderr).toEqual([]);
});
