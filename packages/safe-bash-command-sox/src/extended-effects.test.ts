import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";
import reference from "./extended-effects-reference.json" with { type: "json" };

const sources: Record<string, number[][]> = {
  stereo: [
    [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000],
    [8000, 7000, 6000, 5000, 4000, 3000, 2000, 1000]
  ],
  impulse: [Array.from({ length: 512 }, (_, i) => (i === 256 ? 12000 : 0))],
  tone: [
    Array.from(
      { length: 512 },
      (_, i) =>
        Math.round(6000 * Math.sin((2 * Math.PI * i) / 16)) +
        Math.round(2000 * Math.sin((2 * Math.PI * i) / 7))
    )
  ]
};

it.each(reference.cases)("matches recorded $source: $args", (fixture) => {
  const input = encodeWav({
    sampleRate: 8000,
    channels: sources[fixture.source]!.map((channel) =>
      Float64Array.from(channel, (n) => n / 32768)
    )
  });
  const result = processAudio([input], fixture.args, {}, { maxSamples: 4 * 1024 * 1024 });
  expect(result.stderr).toBe(fixture.stderr);
  const pcm = decodePcm(result.outputs[0]!);
  expect(pcm.sampleRate).toBe(fixture.rate);
  expect(pcm.channels).toHaveLength(fixture.channels);
  for (let c = 0; c < fixture.channels; c++) {
    expect(pcm.channels[c]).toHaveLength(fixture.frames);
    for (const [j, index] of fixture.indices.entries())
      expect(
        Math.abs(pcm.channels[c]![index]! * 32768 - fixture.samples[c]![j]!)
      ).toBeLessThanOrEqual(2);
  }
});

async function run(args: string[], limits: Partial<SoxLimits> = {}, stdin = false) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000,
    channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)]
  });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  const stdout: Uint8Array[] = [],
    stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: [stdin ? "-" : "in.wav", "out.wav", ...args],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdin) yield input;
    })(),
    stdout: {
      write: async (bytes: Uint8Array) => {
        stdout.push(bytes);
      }
    },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes);
      }
    }
  } as unknown as CommandContext);
  expect(stdout).toEqual([]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const bytes = await readFuseFile(fs, "/out.wav");
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

it.each([false, true])("runs positioned padding and clamped trim from stdin=%s", async (stdin) => {
  const result = await run(["trim", "-40s", "pad", "1s@1s", "2s@-1s"], {}, stdin);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes).channels[0]).toEqual(
    Float64Array.of(0.25, 0, 0.5, -0.25, 0, 0, -0.5)
  );
});

it.each([
  ["pad", "1s@3s", "1s@2s"],
  ["pad", "1s@2s", "1s@2s"],
  ["pad", "1s@5s"],
  ["pad", "-1s"],
  ["pad", "1s@"],
  ["rate", "-p", "101", "4k"],
  ["rate", "-b", "73", "4k"],
  ["rate", "-q", "-M", "4k"],
  ["rate", "-a", "-b", "80", "4k"]
])("rejects invalid extended effects without replacing output: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("sox:");
});

it.each([
  { args: ["pad", "10s@2s"], limits: { maxSamples: 10 } },
  { args: ["pad", "100s@2s"], limits: { maxWorkSamples: 50 } },
  { args: ["rate", "-M", "4k"], limits: { maxWorkSamples: 50 } },
  { args: ["rate", "-s", "4k"], limits: { maxSamples: 100 } }
])("bounds allocation and work for $args", async ({ args, limits }) => {
  const result = await run(args, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("limit exceeded");
});
