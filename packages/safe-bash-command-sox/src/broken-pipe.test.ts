import { describe, expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

const wav = encodeWav({
  sampleRate: 8,
  channels: [Float64Array.from([0.25, 0.5, -0.25, -0.5])]
}, { bitsPerSample: 16 });

for (const args of [
  ["in.wav", "-"],
  ["-t", "wav", "-", "-"],
  ["--help"],
  ["--version"],
  ["-D", "--version"],
  ["--i", "-r", "in.wav", "in.wav"],
  ["--i", "-V0", "-r", "in.wav", "in.wav"]
]) describe(args.join(" "), () => {
  it.each([false, true])("preserves output failure identity and cancellation precedence (abort=%s)", async (abort) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", wav);
    const release = vi.spyOn(fs, "release");
    const controller = new AbortController();
    const brokenPipe = Object.assign(new Error("broken pipe"), { code: "EPIPE" });
    const cancelled = new Error("cancelled during output");
    let inputClosed = false;
    const stdout = { write: vi.fn(async () => {
      if (abort) controller.abort(cancelled);
      throw brokenPipe;
    }) };
    const stderr = { write: vi.fn(async () => {}) };
    await expect(createSoxCommand().execute({
      args, cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: (async function* () {
        try { yield wav; } finally { inputClosed = true; }
      })(),
      stdout, stderr
    } as unknown as CommandContext)).rejects.toBe(abort ? cancelled : brokenPipe);
    expect(stdout.write).toHaveBeenCalledTimes(1);
    expect(stderr.write).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(args.includes("in.wav") ? 1 : 0);
    expect(inputClosed).toBe(args[0] === "-t");
  });
});
