import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio, writeAudioMetadata } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(.25, .5, -.25, -.5);
  const input = writeAudioMetadata(encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 }), { comment: "old" });
  expect(parseAudio(input).tags.comment).toBe("old");
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const stdin = vi.fn(async function* () { yield input; });
  const context = {
    args: ["in.wav", "--add-comment", "hello", "out.wav"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: stdin },
    stdout: { write: async (data: Uint8Array) => { stdout.push(data.slice()); } },
    stderr: { write: async (data: Uint8Array) => { stderr.push(data.slice()); } }
  } as unknown as CommandContext;
  return { fs, input, samples, context, stdout, stderr, stdin };
}

// SoX 14.4.2 sox.c accepts --add-comment; wav.c does not write LIST/ICMT.
it.each([["--add-comment", "hello"], ["--add-comment=hello"], ["--add-comment", ""], ["--add-comment", "hello", "--add-comment", "世界"]])(
  "accepts WAV output comments without changing PCM: %j", async (...options) => {
    const { fs, input, samples, context, stdout, stderr } = await fixture();
    const command = createSoxCommand();
    expect(await command.execute({ ...context, args: ["in.wav", ...options, "out.wav"] })).toEqual({ exitCode: 0 });
    const output = await readFuseFile(fs, "/out.wav");
    expect(parseAudio(output).streams[0]).toMatchObject({ codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4 });
    expect(decodePcm(output).channels).toEqual([samples]);
    expect(parseAudio(output).tags).toEqual({});
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
    expect(decodePcm(await readFuseFile(fs, "/copy.wav")).channels).toEqual([samples]);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
  }
);

it("keeps help available without reading audio", async () => {
  const { context, stdout, stdin } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
  expect(stdin).not.toHaveBeenCalled();
});

it("requires a comment argument before reading audio", async () => {
  const { context, stdin, stderr } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args: ["-t", "wav", "-", "out.wav", "--add-comment"] })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Missing --add-comment");
  expect(stdin).not.toHaveBeenCalled();
});

it("counts cumulative UTF-8 comments with input bytes", async () => {
  const { fs, input, context, stderr } = await fixture();
  const args = ["in.wav", "--add-comment", "é", "--add-comment=😀", "out.wav"];
  expect(await createSoxCommand({ limits: { maxInputBytes: input.length + 6 } }).execute({ ...context, args })).toEqual({ exitCode: 0 });
  const previous = await readFuseFile(fs, "/out.wav");
  expect(await createSoxCommand({ limits: { maxInputBytes: input.length + 5 } }).execute({ ...context, args })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toMatch(/EFBIG|Input byte limit/);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it.each([
  { limits: { maxInputBytes: 4 }, error: "Input byte limit" },
  { limits: { maxWorkSamples: 4 }, error: "Audio work limit" },
  { limits: { maxOutputBytes: 51 }, error: "Output byte limit" }
])("preserves output on $error", async ({ limits, error }) => {
  const { fs, context, stderr } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand({ limits }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it.each([
  ["--add-comment", "hello", "in.wav", "out.wav"],
  ["in.wav", "--add-comment", "hello", "out.flac"]
])("rejects comments outside WAV output before reading stdin: %j", async (...args) => {
  const { context, stderr, stdin } = await fixture();
  expect(await createSoxCommand().execute({ ...context, args })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toMatch(/Comment.*output/);
  expect(stdin).not.toHaveBeenCalled();
});
