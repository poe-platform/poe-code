import { expect, it, onTestFinished } from "vitest";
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
  const context = {
    cwd: "/", env: {}, fs, stdin: { async *[Symbol.asyncIterator]() {} },
    signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, context };
}

// SoX 14.4.2 sox.c and wav.c: --endian little / -L select RIFF little-endian PCM.
it.each([
  ["in.wav", "--endian", "little", "out.wav"],
  ["in.wav", "--endian=little", "out.wav"],
  ["in.wav", "-L", "out.wav"],
  ["-L", "in.wav", "out.wav"],
  ["--endian", "little", "in.wav", "out.wav"],
  ["--endian=little", "in.wav", "out.wav"],
  ["in.wav", "out.wav"]
])("preserves little-endian WAV samples with %j", async (...args) => {
  const { fs, samples, stdout, stderr, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(new TextDecoder().decode(output.subarray(0, 4))).toBe("RIFF");
  expect(new TextDecoder().decode(output.subarray(8, 12))).toBe("WAVE");
  const audio = parseAudio(output);
  expect(audio.streams[0]).toMatchObject({ codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4 });
  expect(audio.nodes.find((node) => node.type === "data")?.data).toEqual(
    Uint8Array.of(0, 32, 0, 64, 0, 224, 0, 192)
  );
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it("keeps ordinary help available", async () => {
  const { context, stdout, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});

it("rejects unsupported endian values without replacing output", async () => {
  const { context, fs, stderr } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "--endian", "invalid", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Unsupported endian");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});
