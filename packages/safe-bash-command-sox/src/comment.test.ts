import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
async function fixture(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels: [samples] }, {
    bitsPerSample: 16, tags: { comment: "old" }
  });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout = vi.fn(), stderr = vi.fn();
  const readStdin = vi.fn(() => { throw new Error("must not read stdin"); });
  const context = {
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: readStdin },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  const command = createSoxCommand({ limits });
  return { fs, input, context, command, stdout, stderr, readStdin };
}

// SoX 14.4.2 accepts comments, but its WAV writer emits no LIST/ICMT.
it.each([
  ["--comment", "hello"], ["--comment=hello"], ["--comment", ""],
  ["--comment", "héllo 🎵"]
])("accepts WAV output comment %j without changing PCM", async (...options) => {
  const { fs, input, context, command, stdout, stderr, readStdin } =
    await fixture(["in.wav", ...options, "out.wav"]);
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(output).tags).toEqual({});
  expect(parseAudio(output)).toMatchObject({ streams: [{
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  }] });
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(readStdin).not.toHaveBeenCalled();
});

it("preserves ordinary copy and help", async () => {
  const { fs, context, command, stdout, stderr } = await fixture(["in.wav", "out.wav"]);
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(new TextDecoder().decode(stdout.mock.calls[0]![0])).toContain("Usage: sox");
  expect(stderr).not.toHaveBeenCalled();
});

it.each([
  { args: ["in.wav", "out.wav", "--comment"], limits: {}, error: "Missing --comment" },
  { args: ["--comment", "hello", "in.wav", "out.wav"], limits: {}, error: "output-only" },
  { args: ["in.wav", "--comment", "hello", "out.flac"], limits: {}, error: "WAV output" },
  { args: ["in.wav", "--comment", "🎵", "out.wav"], limits: { maxInputBytes: 3 }, error: "Input byte limit" },
  { args: ["in.wav", "--comment", "hello", "out.wav"], limits: { maxWorkSamples: 4 }, error: "Audio work limit" },
  { args: ["in.wav", "--comment", "hello", "out.wav"], limits: { maxOutputBytes: 51 }, error: "Output byte limit" },
  { args: ["in.wav", "in.wav", "--comment", "hello", "out.wav"], limits: { maxFiles: 1 }, error: "Expected input and output" }
])("rejects $error without writing output", async ({ args, limits, error }) => {
  const { fs, context, command, stdout, stderr } = await fixture(args, limits);
  expect(await command.execute(context)).toEqual({ exitCode: 1 });
  expect(new TextDecoder().decode(stderr.mock.calls[0]![0])).toContain(error);
  await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
  expect(stdout).not.toHaveBeenCalled();
});

it("shares the input budget between UTF-8 comment bytes and audio", async () => {
  const { fs, input, context, command, stderr } = await fixture(["in.wav", "--comment", "🎵", "out.wav"]);
  expect(await createSoxCommand({ limits: { maxInputBytes: input.length + 3 } }).execute(context))
    .toEqual({ exitCode: 1 });
  await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
  stderr.mockClear();
  expect(await createSoxCommand({ limits: { maxInputBytes: input.length + 4, maxOutputBytes: 52 } }).execute(context))
    .toEqual({ exitCode: 0 });
  expect((await readFuseFile(fs, "/out.wav")).length).toBe(52);
  const controller = new AbortController();
  controller.abort(new Error("cancelled comment conversion"));
  await expect(command.execute({ ...context, signal: controller.signal })).rejects.toThrow("cancelled comment conversion");
});
