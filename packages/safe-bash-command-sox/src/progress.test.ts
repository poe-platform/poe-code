import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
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
    args: ["-S", "in.wav", "out.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, context, command: createSoxCommand() };
}

// SoX 14.4.2 -S / --show-progress: input metadata and final output count on stderr.
it.each(["-S", "--show-progress"])("reports completion with %s and preserves the PCM16 copy", async (option) => {
  const { fs, samples, stdout, stderr, context, command } = await fixture();
  expect(await command.execute({ ...context, args: [option, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(bytes).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(bytes).channels).toEqual([samples]);
  const report = Buffer.concat(stderr).toString();
  expect(report).toMatch(/Sample Rate\s*:\s*8\b/);
  expect(report).toMatch(/Channels\s*:\s*1\b/);
  expect(report).toContain("Out: 4 samples");
  expect(report).toContain("Done.");
  expect(stderr).toHaveLength(1);
  expect(stdout).toEqual([]);
});

it("keeps ordinary copy quiet and help available", async () => {
  const { fs, samples, stdout, stderr, context, command } = await fixture();
  expect(await command.execute({ ...context, args: ["in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels).toEqual([samples]);
  expect(stderr).toEqual([]);
  expect(stdout).toEqual([]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("--show-progress");
});

it.each(["out.wav", "-n"])("counts processed frames for %s after an effect", async (output) => {
  const { context, command, stderr } = await fixture();
  expect(await command.execute({ ...context, args: ["-S", "in.wav", output, "trim", "0", "2s"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stderr).toString()).toContain("Out: 2 samples");
});

it("awaits the progress sink and cancels a blocked write", async () => {
  const { context, command } = await fixture();
  const controller = new AbortController();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const write = vi.fn((bytes: Uint8Array) => {
    expect(new TextDecoder().decode(bytes)).toContain("Out: 4 samples");
    enter();
    return pending;
  });
  const fulfilled = vi.fn(), rejected = vi.fn();
  const execution = Promise.resolve(command.execute({ ...context, signal: controller.signal, stderr: { write } }))
    .then(fulfilled, rejected);
  try {
    await entered;
    await setImmediate();
    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    const reason = new Error("cancel progress");
    controller.abort(reason);
    await execution;
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(write).toHaveBeenCalledOnce();
  } finally {
    release();
    await execution;
  }
});

it("preserves invocation sink limits without retrying a closed sink", async () => {
  const { context, command } = await fixture();
  const error = Object.assign(new Error("output limit exceeded"), { code: "EPIPE" });
  const write = vi.fn(async () => { throw error; });
  await expect(command.execute({ ...context, stderr: { write } })).rejects.toBe(error);
  expect(write).toHaveBeenCalledOnce();
});

it.each(["-q", "--no-show-progress"])("lets %s and -S override each other in argument order", async (quiet) => {
  const { context, command, stderr } = await fixture();
  expect(await command.execute({ ...context, args: ["-S", quiet, "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: [quiet, "-S", "in.wav", "out.wav"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stderr).toString()).toContain("Out: 4 samples");
});
