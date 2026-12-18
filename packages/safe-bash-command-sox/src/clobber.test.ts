import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

// SoX 14.4.2: --clobber replaces an existing output without prompting.
it.each([{ options: [] }, { options: ["--clobber"] }])("replaces virtual PCM16 output with $options", async ({ options }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  const input = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
  const sentinel = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.125)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const readStdin = vi.fn(() => { throw new Error("must not read stdin"); });
  const stdout = vi.fn(), stderr = vi.fn();
  const context = {
    args: [...options, "in.wav", "out.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: readStdin },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  const command = createSoxCommand();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(output).not.toEqual(sentinel);
  expect(parseAudio(output).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(new TextDecoder().decode(stdout.mock.calls[0]![0])).toContain("Usage: sox");
  expect(stderr).not.toHaveBeenCalled();
  expect(readStdin).not.toHaveBeenCalled();
});
