import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

it.each([
  { name: "unchanged raw PCM", args: ["in.wav", "-t", "raw", "-"], stream: "stdout" },
  { name: "annotated AU audio", args: ["in.wav", "-t", "au", "-"], stream: "stdout" },
  { name: "gnuplot report", args: ["--plot=gnuplot", "in.wav", "-n", "lowpass", "1000"], stream: "stdout" },
  { name: "tremolo audio", args: ["in.wav", "-t", "wav", "-", "tremolo", "2", "100"], stream: "stdout" },
  { name: "chorus audio", args: ["in.wav", "-t", "wav", "-", "chorus", ".5", ".5", "20", "0", "1", "0", "-s"], stream: "stdout" },
  { name: "sinc audio", args: ["in.wav", "-t", "wav", "-", "sinc", "-2000"], stream: "stdout" },
  { name: "reverb audio", args: ["in.wav", "-t", "wav", "-", "reverb", "-w", "50", "50", "100", "0", "1"], stream: "stdout" },
  { name: "dither identity", args: ["in.wav", "-t", "wav", "-", "dither"], stream: "stdout" },
  { name: "splice identity", args: ["in.wav", "-t", "wav", "-", "splice"], stream: "stdout" },
  { name: "loudness identity", args: ["in.wav", "-t", "wav", "-", "loudness", "0"], stream: "stdout" },
  { name: "bend identity", args: ["in.wav", "-t", "wav", "-", "bend"], stream: "stdout" },
  { name: "vad audio", args: ["in.wav", "-t", "wav", "-", "vad"], stream: "stdout" },
  { name: "silence audio", args: ["in.wav", "-t", "wav", "-", "silence", "1", ".001", "1%"], stream: "stdout" },
  { name: "speed audio", args: ["in.wav", "-r", "16000", "-t", "wav", "-", "speed", "2"], stream: "stdout" },
  { name: "tempo audio", args: ["in.wav", "-t", "wav", "-", "tempo", "2"], stream: "stdout" },
  { name: "mcompand audio", args: ["in.wav", "-t", "wav", "-", "mcompand", "0,0 -60,-60,0,0"], stream: "stdout" },
  { name: "compand audio", args: ["in.wav", "-t", "wav", "-", "compand", "0,0", "-60,-60,0,0"], stream: "stdout" },
  { name: "overdrive audio", args: ["in.wav", "-t", "wav", "-", "overdrive", "20", "0"], stream: "stdout" },
  { name: "flanger audio", args: ["in.wav", "-t", "wav", "-", "flanger", "1", "0", "0", "100", "1"], stream: "stdout" },
  { name: "phaser audio", args: ["in.wav", "-t", "wav", "-", "phaser", ".5", ".5", "2", "0", "1"], stream: "stdout" },
  { name: "echo audio", args: ["in.wav", "-t", "wav", "-", "echo", "1", "1", "1", ".5"], stream: "stdout" },
  { name: "earwax audio", args: ["-r", "44100", "-c", "2", "-n", "-t", "wav", "-", "synth", "1s", "earwax"], stream: "stdout" },
  { name: "help", args: ["--help"], stream: "stdout" },
  { name: "version", args: ["--version"], stream: "stdout" },
  { name: "version after input", args: ["in.wav", "--version"], stream: "stdout" },
  { name: "audio info", args: ["--i", "-r", "in.wav"], stream: "stdout" },
  { name: "info warning", args: ["--i", "-Tr", "in.wav"], stream: "stderr" },
  { name: "info file error", args: ["--i", "missing.wav"], stream: "stderr" },
  { name: "statistics", args: ["in.wav", "-n", "stat"], stream: "stderr" },
  { name: "command error", args: ["--invalid"], stream: "stderr" }
])("cancels blocked $name output without waiting for the sink", async ({ args, stream }) => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel blocked text output");
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const write = vi.fn(() => {
    enter();
    return pending;
  });
  const otherWrite = vi.fn(async () => {});
  const fulfilled = vi.fn();
  const rejected = vi.fn();
  let execution: Promise<unknown> | undefined;
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8000,
      channels: [new Float64Array([0.25, -0.25])]
    }));
    execution = Promise.resolve(createSoxCommand().execute({
      args, cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: (async function* () {})(),
      stdout: { write: stream === "stdout" ? write : otherWrite },
      stderr: { write: stream === "stderr" ? write : otherWrite }
    } as unknown as CommandContext)).then(fulfilled, rejected);
    await entered;
    await setImmediate();
    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();

    controller.abort(reason);
    await setImmediate();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(fulfilled).not.toHaveBeenCalled();

    release();
    await execution;
    await setImmediate();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(fulfilled).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
    expect(otherWrite).not.toHaveBeenCalled();
  } finally {
    release();
    await execution;
    fs.destroy();
  }
});
