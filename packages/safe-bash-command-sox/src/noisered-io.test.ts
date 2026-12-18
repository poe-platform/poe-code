import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

const profile = new TextEncoder().encode("Channel 0: " + Array(1025).fill("0.000000").join(", ") + "\n");
it.each([[], ["-", ".5"]])("reads a bounded profile from stdin: %j", async (...args) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(1280)] }));
  const budget = vi.fn();
  const result = await createSoxCommand().execute({
    args: ["in.wav", "-b", "32", "out.wav", "noisered", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, inputBudget: { check: budget },
    stdin: (async function* () { yield profile.subarray(0, 50); yield profile.subarray(50); })(),
    stdout: { write: async () => {} }, stderr: { write: async () => {} }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(0);
  expect(budget).toHaveBeenLastCalledWith(2604 + profile.length);
  expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual({ sampleRate: 8000, channels: [new Float64Array(256)] });
});

it("awaits noisered stdout and propagates cancellation during the pending write", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel noisered output");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const write = vi.fn((_bytes: Uint8Array) => { enter(); return pending; });
  const fulfilled = vi.fn(), rejected = vi.fn();
  let execution: Promise<unknown> | undefined;
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(1280)] }));
    await writeFuseFile(fs, "/profile.txt", profile);
    execution = Promise.resolve(createSoxCommand().execute({
      args: ["in.wav", "-b", "32", "-t", "wav", "-", "noisered", "profile.txt", ".5"],
      cwd: "/", env: {}, fs, signal: controller.signal, stdin: (async function* () {})(),
      stdout: { write }, stderr: { write: async () => {} }
    } as unknown as CommandContext)).then(fulfilled, rejected);
    await entered;
    await setImmediate();
    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    const bytes = write.mock.calls[0]![0];
    expect(decodePcm(bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(256)] });
    controller.abort(reason);
    await execution;
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(fulfilled).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
  } finally {
    release();
    await execution;
    fs.destroy();
  }
});
