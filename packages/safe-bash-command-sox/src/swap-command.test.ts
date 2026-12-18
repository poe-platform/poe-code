import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(channels: number[][], args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(
    fs,
    "/in.wav",
    encodeWav(
      {
        sampleRate: 8,
        channels: channels.map((channel) => Float64Array.from(channel))
      },
      { bitsPerSample: 16 }
    )
  );
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", ...args],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 swap: exchange adjacent pairs and retain an unpaired last channel.
it.each([
  {
    name: "stereo",
    input: [
      [0.25, 0.5],
      [-0.5, -0.25]
    ],
    expected: [
      [-0.5, -0.25],
      [0.25, 0.5]
    ],
    effects: ["swap"]
  },
  {
    name: "mono",
    input: [[0.25, 0.5, -0.25, -0.5]],
    expected: [[0.25, 0.5, -0.25, -0.5]],
    effects: ["swap"]
  },
  {
    name: "odd channels",
    input: [[0.125], [0.25], [0.5]],
    expected: [[0.25], [0.125], [0.5]],
    effects: ["swap"]
  },
  {
    name: "multiple pairs",
    input: [[0.125], [0.25], [0.375], [0.5]],
    expected: [[0.25], [0.125], [0.5], [0.375]],
    effects: ["swap"]
  },
  {
    name: "swap then reverse",
    input: [
      [0.25, 0.5],
      [-0.5, -0.25]
    ],
    expected: [
      [-0.25, -0.5],
      [0.5, 0.25]
    ],
    effects: ["swap", "reverse"]
  },
  {
    name: "reverse then swap",
    input: [
      [0.25, 0.5],
      [-0.5, -0.25]
    ],
    expected: [
      [-0.25, -0.5],
      [0.5, 0.25]
    ],
    effects: ["reverse", "swap"]
  },
  {
    name: "two swaps",
    input: [[0.25], [-0.5]],
    expected: [[0.25], [-0.5]],
    effects: ["swap", "swap"]
  },
  {
    name: "optional gain argument",
    input: [[0.25], [-0.5]],
    expected: [[-0.5], [0.25]],
    effects: ["gain", "swap"]
  },
  {
    name: "reverse alone",
    input: [
      [0.25, 0.5],
      [-0.5, -0.25]
    ],
    expected: [
      [0.5, 0.25],
      [-0.25, -0.5]
    ],
    effects: ["reverse"]
  }
])("$name", async ({ input, expected, effects }) => {
  const result = await run(input, ["out.wav", ...effects]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8);
  expect(pcm.channels.map((channel) => Array.from(channel))).toEqual(expected);
});

it("swaps all 64 channels within a linear work budget and without expanding samples", async () => {
  const input = Array.from({ length: 64 }, (_, index) => [index / 128]);
  const result = await run(input, ["out.wav", "swap"], { maxSamples: 64, maxWorkSamples: 1024 });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes).channels.map((channel) => Array.from(channel))).toEqual(
    input.map((_, index) => input[index ^ 1])
  );
});

it.each([
  { name: "sample budget", channels: 2, limits: { maxSamples: 1 }, error: "sample limit" },
  { name: "channel cap", channels: 65, limits: {}, error: "limit" },
  { name: "work budget", channels: 2, limits: { maxWorkSamples: 1 }, error: "work limit" },
  { name: "repeated swap work", channels: 2, limits: { maxWorkSamples: 20 }, error: "work limit" }
])("rejects $name without replacing output", async ({ channels, limits, error }) => {
  const result = await run(
    Array.from({ length: channels }, () => [0.25]),
    ["out.wav", ...Array<string>(20).fill("swap")],
    limits
  );
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});
