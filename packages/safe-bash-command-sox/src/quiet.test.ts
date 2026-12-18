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
    cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, context };
}

// SoX 14.4.2 sox.c: quiet disables progress without suppressing errors.
it.each(["-q", "--no-show-progress"])("copies PCM16 quietly with %s", async (quiet) => {
  const { fs, samples, stdout, stderr, context } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, args: [quiet, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(output);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it("still reports missing input and preserves output in quiet mode", async () => {
  const { fs, stdout, stderr, context } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand().execute({ ...context, args: ["-q", "missing.wav", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("ENOENT");
  expect(stdout).toEqual([]);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("keeps ordinary help available", async () => {
  const { stdout, stderr, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});

it("lets the last progress switch win", async () => {
  const { stdout, stderr, context } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, args: ["-S", "-q", "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: ["-q", "-S", "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stderr).toString()).toContain("Done.");
  expect(stdout).toEqual([]);
});
