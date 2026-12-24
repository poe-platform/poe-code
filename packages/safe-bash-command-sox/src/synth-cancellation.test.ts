import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio, processAudioCooperatively } from "./process.js";

it("preserves synchronous output through chunked multichannel synthesis and chained effects", async () => {
  const args = ["synth", ".2", "sine", "440:880", "triangle", "220", "synth", "sine", "amod", "110", "gain", "-6"];
  const output = { rate: 48000, bits: 32 };
  const limits = { maxSamples: 100_000 };
  const expected = processAudio([], args, output, limits);
  expect(expected.exitCode).toBe(0);
  expect(expected.outputs[0]!.length).toBeGreaterThan(9600 * 2 * 4);
  expect(await processAudioCooperatively([], args, output, limits)).toEqual(expected);
});

it.each([
  { output: "-", delay: 10 },
  { output: "out.raw", delay: 0 }
])("lets a timer cancel active synthesis before publishing $output", async ({ output, delay }) => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel active synthesis");
  const original = Uint8Array.of(1, 2, 3);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const command = createSoxCommand({ limits: { maxWorkSamples: 1_000_000_000 } });
  const context: CommandContext = {
    command: "sox", args: ["-D", "-n", "-r", "48000", "-c", "1", "-t", "s16", output, "synth", "5", "sine", "440"],
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let samples = 0, samplesAtAbort = 0, live = 0, peak = 0;
  const releases: ReturnType<typeof vi.fn>[] = [];
  const sine = Math.sin;
  try {
    // Load and warm the actual command before timing cancellation.
    expect(await command.execute({ ...context, args: ["-D", "-n", "-t", "s16", "-", "synth", "1s", "sine", "440"] })).toEqual({ exitCode: 0 });
    stdout.mockClear();
    stderr.mockClear();
    await writeFuseFile(fs, "/out.raw", original);
    Math.sin = value => {
      if (++samples === 1) timer = setTimeout(() => {
        samplesAtAbort = samples;
        controller.abort(reason);
      }, delay);
      return sine(value);
    };
    await expect(command.execute({
      ...context,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        peak = Math.max(peak, live);
        const release = vi.fn(() => { live -= bytes; });
        releases.push(release);
        return release;
      } }
    })).rejects.toBe(reason);
    expect(samplesAtAbort).toBeGreaterThan(0);
    expect(samplesAtAbort).toBeLessThan(240_000);
    expect(samples).toBe(samplesAtAbort);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(await readFuseFile(fs, "/out.raw")).toEqual(original);
    expect(peak).toBeGreaterThanOrEqual(240_000 * Float64Array.BYTES_PER_ELEMENT);
    expect(live).toBe(0);
    for (const release of releases) expect(release).toHaveBeenCalledOnce();
  } finally {
    clearTimeout(timer);
    Math.sin = sine;
    fs.destroy();
  }
});
