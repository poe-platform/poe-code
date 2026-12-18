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
    cwd: "/", env: {}, fs, stdin: (async function* () {})(),
    signal: new AbortController().signal,
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, context };
}

// SoX 14.4.2 sox.c: --plot off selects ordinary audio processing.
it.each([["--plot", "off"], ["--plot=off"]])("copies PCM16 without plotting with %j", async (...options) => {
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

it.each([["--plot"], ["--plot="], ["--plot", "gnuplot"], ["--plot", "invalid"]])("rejects unsupported or missing plot mode %j without overwriting output", async (...options) => {
  const { fs, context, stdout } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "out.wav", ...options] })).toEqual({ exitCode: 1 });
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
  expect(stdout).toEqual([]);
});

it.each([{ maxSamples: 3 }, { maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxWorkSamples: 1 }])("keeps audio limits with --plot off: %j", async (limits) => {
  const { fs, context, stderr } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand({ limits }).execute({ ...context, args: ["--plot", "off", "in.wav", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).not.toContain("Unknown option");
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("keeps ordinary help available", async () => {
  const { context, stdout, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});
