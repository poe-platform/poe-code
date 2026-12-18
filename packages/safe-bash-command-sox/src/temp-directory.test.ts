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
  const create = vi.spyOn(fs, "create");
  const mkdir = vi.spyOn(fs, "mkdir");
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, input, create, mkdir, stdout, stderr, context };
}

// SoX 14.4.2 --temp selects storage only when an effect needs temporary files.
it.each([["--temp", "."], ["--temp=."]])("copies PCM16 without temporary files with %j", async (...options) => {
  const { fs, samples, input, create, mkdir, stdout, stderr, context } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, args: [...options, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(create).toHaveBeenCalledTimes(1);
  expect(new TextDecoder().decode(create.mock.calls[0]![1])).toBe("out.wav");
  expect(mkdir).not.toHaveBeenCalled();
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(output);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
});

it.each([["--temp"], ["--temp=", "in.wav", "out.wav"]])("rejects a missing temporary directory with %j", async (...args) => {
  const { create, mkdir, stderr, context } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Missing --temp directory");
  expect(create).not.toHaveBeenCalled();
  expect(mkdir).not.toHaveBeenCalled();
});

it("retains output byte limits with --temp", async () => {
  const { create, stderr, context } = await fixture();
  expect(await createSoxCommand({ limits: { maxOutputBytes: 1 } }).execute({
    ...context, args: ["--temp", ".", "in.wav", "out.wav"]
  })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
  expect(create).not.toHaveBeenCalled();
});
