import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, pad, trim } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, pad: vi.fn(actual.pad), trim: vi.fn(actual.trim) };
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it.each([1, 2])("admits fade padding and mapping before allocating %s channels", (channels) => {
  const map = vi.spyOn(Float64Array.prototype, "map");
  const samples = 8 * channels;
  expect(() =>
    processAudio(
      [],
      ["fade", ".125", "1", "0"],
      { rate: 8, channels },
      {
        maxSamples: samples,
        maxWorkSamples: 2 * samples
      }
    )
  ).toThrow("Audio work limit exceeded");
  expect(pad).not.toHaveBeenCalled();
  expect(map).not.toHaveBeenCalled();

  const result = processAudio(
    [],
    ["fade", ".125", "1", "0"],
    { rate: 8, channels },
    {
      maxSamples: samples,
      // PCM32 extensible WAV serialization adds 80 + 4 * samples units.
      maxWorkSamples: 81 + 8 * samples
    }
  );
  expect(decodePcm(result.outputs[0]!).channels).toEqual(
    Array.from({ length: channels }, () => new Float64Array(8))
  );
});

it.each([
  { args: ["fade", "t", ".5", "0", "0"], frames: 8, work: 8 },
  { args: ["fade", "t", ".5"], frames: 8, work: 16 },
  { args: ["fade", "t", ".5", ".5", "0"], frames: 4, work: 8 }
])("admits nonexpanding $args before copying or mapping", ({ args, frames, work }) => {
  const input = encodeWav({ sampleRate: 8, channels: [new Float64Array(8).fill(0.5)] });
  const map = vi.spyOn(Float64Array.prototype, "map");
  // Decode, combine, initial clipping, and chain admission consume 25 units.
  expect(() =>
    processAudio([input], args, {}, { maxSamples: 8, maxWorkSamples: 25 + work - 1 })
  ).toThrow("Audio work limit exceeded");
  expect(pad).not.toHaveBeenCalled();
  expect(trim).not.toHaveBeenCalled();
  expect(map).not.toHaveBeenCalled();
  const result = processAudio(
    [input],
    args,
    {},
    {
      maxSamples: 8,
      maxWorkSamples: 25 + work + 2 * frames
    }
  );
  expect(decodePcm(result.outputs[0]!).channels[0]).toEqual(
    Float64Array.from([0, 0.125, 0.25, 0.375, 0.5, 0.5, 0.5, 0.5].slice(0, frames))
  );
});

it("charges successive expanding fades cumulatively before the second allocation", () => {
  const args = ["fade", ".125", "1", "0", "fade", ".125", "2", "0"];
  const map = vi.spyOn(Float64Array.prototype, "map");
  expect(() => processAudio([], args, { rate: 8 }, { maxSamples: 16, maxWorkSamples: 56 })).toThrow(
    "Audio work limit exceeded"
  );
  expect(pad).toHaveBeenCalledTimes(1);
  expect(map).toHaveBeenCalledTimes(1);
  const result = processAudio([], args, { rate: 8 }, { maxSamples: 16, maxWorkSamples: 233 });
  expect(decodePcm(result.outputs[0]!).channels[0]).toEqual(new Float64Array(16));
});

it("retains the sample cap before fade allocation", () => {
  expect(() =>
    processAudio([], ["fade", ".125", "1", "0"], { rate: 8 }, { maxSamples: 7 })
  ).toThrow("Audio sample limit exceeded");
  expect(pad).not.toHaveBeenCalled();
});

it.each([1, 145])("executes null-input fade with work budget %s", async (maxWorkSamples) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits: { maxWorkSamples } }).execute({
    args: ["-r", "8", "-n", "out.wav", "fade", ".125", "1", "0"],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes);
      }
    }
  } as unknown as CommandContext);
  if (maxWorkSamples === 1) {
    expect(result.exitCode).toBe(1);
    expect(Buffer.concat(stderr).toString()).toContain("Audio work limit exceeded");
    await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
  } else {
    expect(result.exitCode).toBe(0);
    expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels[0]).toEqual(new Float64Array(8));
  }
});
