import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  const bytes = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", bytes);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const accessInput = vi.fn(() => { throw new Error("Help must not access audio"); });
  const context = {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    get fs() { return accessInput(); },
    get stdin() { return accessInput(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { fs, samples, bytes, stdout, stderr, accessInput, context };
}

// Recorded SoX 14.4.2 controls resolve wav and WAV to the same format help
// with either argument spelling. Keep this implementation's supported PCM subset.
it.each([
  ["--help-format", "wav"],
  ["--help-format=wav"],
  ["--help-format", "WAV"],
  ["--help-format=WAV"],
  ["--help-format", "WaV"],
  ["--help-format=WaV"],
  ["--help-format", "wav", "in.wav", "out.wav"],
  ["-q", "--help-format", "wav"],
  ["in.wav", "--help-format", "wav", "out.wav"]
])("prints WAV format help without accessing audio (%j)", async (...args) => {
  const { fs, bytes, stdout, stderr, accessInput, context } = await fixture(args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toBe("Format: wav\nDescription: Microsoft WAV (RIFF WAVE)\nReads: yes\nWrites: yes\nSupported PCM encodings:\n  8-bit unsigned integer PCM\n  16-, 24-, 32-bit signed integer PCM\n  32-, 64-bit floating-point PCM\n");
  expect(stdout).toHaveBeenCalledOnce();
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/in.wav")).toEqual(bytes);
  await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
});

it.each([
  { args: ["--help-format"], error: "Missing --help-format name" },
  { args: ["--help-format="], error: "Missing --help-format name" },
  { args: ["--help-format", "unknown"], error: "Format help is unavailable for unknown" },
  { args: ["--help-format=UNKNOWN"], error: "Format help is unavailable for UNKNOWN" }
])("diagnoses unsupported or missing format names ($args)", async ({ args, error }) => {
  const { stdout, stderr, accessInput, context } = await fixture(args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr.mock.calls.map(([chunk]) => chunk)).toString()).toBe(`sox: ${error}\n`);
  expect(stdout).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it("bounds help output before writing", async () => {
  const { stdout, stderr, accessInput, context } = await fixture(["--help-format", "WAV"]);
  expect(await createSoxCommand({ limits: { maxOutputBytes: 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr.mock.calls.map(([chunk]) => chunk)).toString()).toContain("Output byte limit exceeded");
  expect(stdout).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it("cancels blocked format help without waiting for stdout", async () => {
  const { stdout, stderr, accessInput, context } = await fixture(["--help-format=WaV"]);
  const controller = new AbortController();
  const reason = new Error("stop format help");
  let release!: () => void;
  stdout.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
  const fulfilled = vi.fn(), rejected = vi.fn();
  const execution = Promise.resolve(createSoxCommand().execute(Object.create(context, { signal: { value: controller.signal } }))).then(fulfilled, rejected);
  try {
    await setImmediate();
    expect(stdout).toHaveBeenCalledOnce();
    expect(fulfilled).not.toHaveBeenCalled();
    controller.abort(reason);
    await setImmediate();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  } finally {
    release?.();
    await execution;
  }
});

it("preserves ordinary help and PCM copy", async () => {
  const { fs, samples, stdout, stderr, context } = await fixture(["--help"]);
  const command = createSoxCommand();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toContain("Usage: sox");
  expect(await command.execute(Object.create(context, {
    args: { value: ["in.wav", "out.wav"] }, fs: { value: fs },
    stdin: { value: (async function* () {})() }
  }))).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(parseAudio(output).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(stderr).not.toHaveBeenCalled();
});
