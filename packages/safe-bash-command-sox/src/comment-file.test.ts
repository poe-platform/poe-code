import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture(text = "hello\n") {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  const input = encodeWav({ sampleRate: 8, channels: [samples] }, {
    bitsPerSample: 16, tags: { comment: "old" }
  });
  const comment = new TextEncoder().encode(text);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/comment.txt", comment);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const stdin = vi.fn(async function* () { yield input; });
  const budget = vi.fn();
  const context = {
    args: ["in.wav", "--comment-file", "comment.txt", "out.wav"],
    cwd: "/", env: {}, fs, stdin: { [Symbol.asyncIterator]: stdin },
    signal: new AbortController().signal, inputBudget: { check: budget },
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, input, comment, stdout, stderr, stdin, budget, context };
}

// SoX 14.4.2 reads --comment-file, but its WAV writer omits LIST/ICMT.
it.each([["--comment-file", "comment.txt"], ["--comment-file=/comment.txt"]])(
  "reads a virtual comment file and preserves PCM: %j", async (...options) => {
    const { fs, context, samples, input, comment, stdout, stderr, stdin, budget } = await fixture();
    expect(parseAudio(input).tags.comment).toBe("old");
    expect(await createSoxCommand().execute({ ...context, args: ["in.wav", ...options, "out.wav"] })).toEqual({ exitCode: 0 });
    const output = await readFuseFile(fs, "/out.wav");
    expect(parseAudio(output).streams[0]).toMatchObject({ codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4 });
    expect(decodePcm(output).channels).toEqual([samples]);
    expect(parseAudio(output).tags.comment).toBeUndefined();
    expect(await readFuseFile(fs, "/comment.txt")).toEqual(comment);
    expect(budget).toHaveBeenLastCalledWith(input.length + comment.length);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
    expect(stdin).not.toHaveBeenCalled();
  }
);

it("keeps ordinary copy and help working", async () => {
  const { fs, context, samples, stdout, stderr } = await fixture();
  const command = createSoxCommand();
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/copy.wav")).channels).toEqual([samples]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stderr).toEqual([]);
});

it.each(["missing.txt", "/etc/passwd", "-"])("fails without output when virtual %s is absent", async (file) => {
  const { fs, context, stdout, stderr, stdin } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["in.wav", "--comment-file", file, "out.wav"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("ENOENT");
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
  expect(stdout).toEqual([]);
  expect(stdin).not.toHaveBeenCalled();
});

it.each([
  { limits: { maxFiles: 1 }, error: "file limit" },
  { limits: { maxInputBytes: 5 }, error: "EFBIG" },
  { limits: { maxWorkSamples: 5 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 3 }, error: "maxSamplesPerTrack" }
])("rejects $error without replacing output", async ({ limits, error }) => {
  const { fs, context, stderr } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand({ limits }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("charges UTF-8 file bytes against the shared audio input budget", async () => {
  const { fs, context, input, comment } = await fixture("é🎵\n");
  expect(comment.length).toBe(7);
  expect(await createSoxCommand({ limits: { maxInputBytes: input.length + comment.length - 1 } }).execute(context)).toEqual({ exitCode: 1 });
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await createSoxCommand({ limits: { maxInputBytes: input.length + comment.length } }).execute(context)).toEqual({ exitCode: 0 });
});

it("counts every comment file and effects file toward maxFiles", async () => {
  const { fs, context } = await fixture();
  await writeFuseFile(fs, "/effects.txt", new TextEncoder().encode("reverse\n"));
  for (const options of [["--comment-file", "comment.txt"], ["--effects-file", "effects.txt"]]) {
    expect(await createSoxCommand({ limits: { maxFiles: 2 } }).execute({
      ...context, args: ["in.wav", "--comment-file", "comment.txt", ...options, "out.wav"]
    })).toEqual({ exitCode: 1 });
  }
  await expect(readFuseFile(fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves cancellation before reading comments", async () => {
  const { context } = await fixture();
  const reason = new Error("cancel comment file");
  await expect(createSoxCommand().execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});

it.each([["--comment-file"], ["--comment-file="]])("requires a filename for %j", async (...args) => {
  const { context, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Missing --comment-file filename");
});
