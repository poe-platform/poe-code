import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

function fixture(args = ["--help-format", "all"]) {
  const accessInput = vi.fn(() => { throw new Error("Help must not access audio"); });
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const controller = new AbortController();
  const context = {
    args, cwd: "/", env: {}, signal: controller.signal,
    get fs() { return accessInput(); },
    get stdin() { return accessInput(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { context, stdout, stderr, accessInput, controller };
}

// Recorded SoX 14.4.2 controls accept both spellings and include Format: aiff,
// Format: raw and Format: wav. List only this implementation's available formats,
// without native-only devices, aliases as duplicate entries, or extra encodings.
it.each([["--help-format", "all"], ["--help-format=all"]])(
  "lists available formats once without accessing audio (%j)", async (...args) => {
    const { context, stdout, stderr, accessInput } = fixture(args);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(stdout).toHaveBeenCalledOnce();
    const text = new TextDecoder().decode(stdout.mock.calls[0]![0]);
    expect(text.split("\n").filter(line => line.startsWith("Format: "))).toEqual([
      "Format: aiff", "Format: au", "Format: flac",
      "Format: raw", "Format: vorbis", "Format: wav"
    ]);
    expect(text.split("Reads: yes\n")).toHaveLength(7);
    expect(text.split("Writes:")).toHaveLength(7);
    expect(text).not.toContain("GSM");
    expect(text).not.toContain("alsa");
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  }
);

it("admits the complete encoded listing before publishing any entries", async () => {
  const { context, stdout, stderr, accessInput } = fixture();
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  const bytes = stdout.mock.calls[0]![0];
  const text = new TextDecoder().decode(bytes);
  const largestEntry = Math.max(...text.split("\n\n").map(entry => new TextEncoder().encode(entry).length));
  expect(largestEntry).toBeLessThan(bytes.length - 1);
  for (const limit of [largestEntry, bytes.length - 1]) {
    stdout.mockClear();
    stderr.mockClear();
    expect(await createSoxCommand({ limits: { maxOutputBytes: limit } }).execute(context)).toEqual({ exitCode: 1 });
    expect(stdout).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(stderr.mock.calls[0]![0])).toContain("Output byte limit exceeded");
  }
  stderr.mockClear();
  expect(await createSoxCommand({ limits: { maxOutputBytes: bytes.length } }).execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toHaveBeenCalledExactlyOnceWith(bytes);
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it("does not publish an already cancelled listing", async () => {
  const { context, stdout, stderr, accessInput, controller } = fixture();
  const reason = new Error("stop format listing");
  controller.abort(reason);
  await expect(createSoxCommand().execute(context)).rejects.toBe(reason);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it("cancels a blocked listing without waiting for stdout", async () => {
  const { context, stdout, stderr, accessInput, controller } = fixture(["--help-format=all"]);
  const reason = new Error("stop format listing");
  let release!: () => void;
  stdout.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  const fulfilled = vi.fn(), rejected = vi.fn();
  const execution = Promise.resolve(createSoxCommand().execute(context)).then(fulfilled, rejected);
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
