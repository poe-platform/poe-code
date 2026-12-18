import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import * as runtime from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

vi.mock("@poe-code/safe-fs/runtime-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/runtime-core")>();
  return { ...actual, writeFuseFile: vi.fn(actual.writeFuseFile) };
});
afterEach(() => { vi.restoreAllMocks(); });

it.each(["profile.txt", "-"])("awaits profile writes to %s and stops subsequent output on cancellation", async (name) => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel profile output");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const write = vi.fn(async () => { enter(); await pending; controller.signal.throwIfAborted(); });
  const fulfilled = vi.fn(), rejected = vi.fn();
  let execution: Promise<unknown> | undefined;
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }));
    const previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/out.wav", previous);
    await writeFuseFile(fs, "/profile.txt", previous);
    if (name !== "-") vi.mocked(runtime.writeFuseFile).mockImplementationOnce(write);
    execution = Promise.resolve(createSoxCommand().execute({
      args: ["in.wav", "out.wav", "noiseprof", name], cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { write }, stderr: { write: async () => {} }
    } as unknown as CommandContext)).then(fulfilled, rejected);
    await entered;
    await setImmediate();
    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    controller.abort(reason);
    release();
    await execution;
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(fulfilled).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    expect(await readFuseFile(fs, "/profile.txt")).toEqual(previous);
  } finally {
    release();
    await execution;
    fs.destroy();
  }
});
