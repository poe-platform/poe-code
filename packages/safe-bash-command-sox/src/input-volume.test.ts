import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";
import { AudioMemory } from "./memory.js";
import reference from "./input-volume-reference.json" with { type: "json" };

function wav(channels: number[][], bits: 16 | 24 | 32 = 32) {
  return encodeWav({ sampleRate: 8000,
    channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** (bits - 1)))
  }, { bitsPerSample: bits });
}

it.each(reference.cases)("matches recorded input balancing: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, input] of Object.entries(fixture.inputs))
    await writeFuseFile(fs, name, wav(input.channels, input.bits as 16 | 24 | 32));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: fixture.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  const output = decodePcm(await readFuseFile(fs, "/out.wav"));
  expect(output.sampleRate).toBe(fixture.output.rate);
  expect(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)))
    .toEqual(fixture.output.channels);
});

// Recorded SoX 14.4.2 cancellation case: round each input before gain 120.
it.each([16, 32] as const)("rounds mix-power inputs before gain at PCM%s", bits => {
  const a = Array.from({ length: 8 }, (_, i) => (i + 1) * 12981);
  const result = processAudio([wav([a]), wav([a.map(sample => 1 - sample)])],
    ["gain", "120"], { bits }, { maxSamples: 16 }, [], { combine: "mix-power" });
  expect(Array.from(decodePcm(result.outputs[0]!).channels[0]!, sample => sample * 2 ** (bits - 1)))
    .toEqual(Array(8).fill(bits === 16 ? 15 : 1000000));
  expect(result.stderr).toBe("");
});

it.each([
  { mode: "mix", expected: [[3, -3, 3]] },
  { mode: "mix-power", expected: [[3, -3, 3]] },
  { mode: "merge", expected: [[1, -1, 2], [2, -2, 1]] },
  { mode: "concatenate", expected: [[1, -1, 2, 2, -2, 1]] },
  { mode: "sequence", expected: [[1, -1, 2, 2, -2, 1]] },
  { mode: "multiply", expected: [[1, -1, 2]] }
] as const)("rounds signed half samples before $mode", ({ mode, expected }) => {
  const second = mode === "multiply" ? [2147483647, 2147483647, 2147483647] : [3, -3, 1];
  const result = processAudio([wav([[1, -1, 3]]), wav([second])], [],
    { bits: 32 }, { maxSamples: 6 },
    [{ volume: .5 }, { volume: mode === "multiply" ? 1 : .5 }], { combine: mode });
  expect(decodePcm(result.outputs[0]!).channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)))
    .toEqual(expected);
});

it("clips input gains before combination and preserves the clipping count", () => {
  const result = processAudio([wav([[2 ** 30, -(2 ** 30)]]), wav([[-1, 1]])], [],
    { bits: 32 }, { maxSamples: 4 }, [{ name: "in.wav", volume: 4 }, { volume: 1 }], { combine: "mix" });
  expect(Array.from(decodePcm(result.outputs[0]!).channels[0]!, sample => sample * 2 ** 31))
    .toEqual([2147483646, -2147483647]);
  expect(result.stderr).toBe("sox WARN sox: `in.wav' balancing clipped 2 samples; decrease volume?\n");
});

it.each([
  { maxSamples: 5, maxWorkSamples: 1000, error: "Audio sample limit exceeded" },
  { maxSamples: 6, maxWorkSamples: 1, error: "Audio work limit exceeded" }
])("retains input balancing limits: $error", limits => {
  expect(() => processAudio([wav([[1, -1, 3]]), wav([[3, -3, 1]])], [],
    { bits: 32 }, limits, [], { combine: "mix-power" })).toThrow(limits.error);
});

it("balances inputs without reserving another sample buffer", () => {
  const reservations = [1, .5].map(volume => {
    const bytes: number[] = [];
    const memory = new AudioMemory({ reserve(size) { bytes.push(size); return () => {}; } });
    try {
      processAudio([wav([[1, -1, 3]]), wav([[3, -3, 1]])], [],
        { bits: 32 }, { maxSamples: 6 }, [{ volume }, { volume }], { combine: "mix", memory });
    } finally { memory.release(); }
    return bytes;
  });
  expect(reservations[1]).toEqual(reservations[0]);
});
