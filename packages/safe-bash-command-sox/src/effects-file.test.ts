import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture(text = "trim 1s 1s\n") {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  const input = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/effects.txt", new TextEncoder().encode(text));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const stdin = vi.fn(async function* () { yield input; });
  const budget = vi.fn();
  const context = {
    args: ["--effects-file", "effects.txt", "in.wav", "out.wav", "reverse"],
    cwd: "/", env: {}, fs, stdin: { [Symbol.asyncIterator]: stdin },
    signal: new AbortController().signal, inputBudget: { check: budget },
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, input, stdout, stderr, stdin, budget, context };
}

// SoX 14.4.2 sox.c read_user_effects replaces command-line effects.
it.each([["--effects-file", "effects.txt"], ["--effects-file=/effects.txt"]])(
  "uses the virtual effects file instead of CLI reverse: %j", async (...options) => {
    const { fs, context, stdout, stderr, stdin, budget, input } = await fixture();
    expect(await createSoxCommand().execute({ ...context, args: [...options, "in.wav", "out.wav", "reverse"] })).toEqual({ exitCode: 0 });
    const output = await readFuseFile(fs, "/out.wav");
    expect(parseAudio(output).streams[0]).toMatchObject({ codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 1 });
    expect(decodePcm(output).channels).toEqual([Float64Array.of(0.5)]);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/effects.txt"))).toBe("trim 1s 1s\n");
    expect(budget).toHaveBeenLastCalledWith(input.length + 11);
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

it.each([
  { text: "", samples: [0.25, 0.5, -0.25, -0.5] },
  { text: "trim '1s' \"1s\"\n", samples: [0.5] },
  { text: "trim 1s 1s\ntrim 1s 1s\n", samples: [0.5, -0.5] }
])("reads bounded effect chains from $text", async ({ text, samples }) => {
  const { fs, context } = await fixture(text);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([Float64Array.from(samples)]);
});

it.each([
  { text: " ".repeat(65536) + "\n", limits: {}, error: "EFBIG" },
  { text: "reverse ".repeat(4097) + "\n", limits: {}, error: "Effect token limit" },
  { text: "trim 1s 1s\n", limits: { maxWorkSamples: 2 }, error: "work limit" },
  { text: "trim 1s 1s\n", limits: { maxInputBytes: 62 }, error: "EFBIG" },
  { text: "trim 1s 1s\n", limits: { maxFiles: 1 }, error: "file limit" },
  { text: "trim 1s 1s\n", limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { text: "trim 1s 1s\n", limits: { maxSamples: 3 }, error: "maxSamplesPerTrack" },
  { text: "trim 1s 1s", limits: {}, error: "newline" }
])("rejects $error without replacing output", async ({ text, limits, error }) => {
  const { fs, context, stderr } = await fixture(text);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await createSoxCommand({ limits }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("rejects an oversized file before consuming audio stdin", async () => {
  const { context, stdin } = await fixture(" ".repeat(65537));
  expect(await createSoxCommand().execute({ ...context, args: ["--effects-file", "effects.txt", "-t", "wav", "-", "out.wav"] })).toEqual({ exitCode: 1 });
  expect(stdin).not.toHaveBeenCalled();
});

it("never reads host files or stdin for an effects filename", async () => {
  const { context, stdin, stderr } = await fixture();
  for (const file of ["/etc/passwd", "-"]) {
    expect(await createSoxCommand().execute({ ...context, args: ["--effects-file", file, "in.wav", "out.wav"] })).toEqual({ exitCode: 1 });
  }
  expect(Buffer.concat(stderr).toString()).toContain("ENOENT");
  expect(stdin).not.toHaveBeenCalled();
});

it("preserves cancellation before reading effects", async () => {
  const { context } = await fixture();
  const reason = new Error("cancel effects file");
  await expect(createSoxCommand().execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});
