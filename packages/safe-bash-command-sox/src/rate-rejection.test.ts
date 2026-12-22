import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { AudioMemory } from "./memory.js";
import { rateAudio } from "./rate.js";

// SoX 14.4.2 documents 175 dB for -v. Its underlying 29-bit target is
// 174.597 dB; the 2001.25 and 3002.5 Hz probes use that unrounded target.
// Project whole periods after discarding the FIR's endpoint transients.
const probes = [
  ...[2011, 2011.25].flatMap(frequency => [1e9, 1.8e9, 2e9].map(amplitude => ({
    frequency, amplitude, rate: 4000, frames: 9600, start: 400,
    count: frequency === 2011 ? 4000 : 3200, minimum: 175
  }))),
  { frequency: 2001.25, amplitude: 1.8e9, rate: 4000, frames: 9600,
    start: 400, count: 3200, minimum: 29 * 20 * Math.log10(2) },
  ...[3002.5, 3007.5].map(frequency => ({
    frequency, amplitude: 1.8e9, rate: 6000, frames: 8000,
    start: 600, count: 4800, minimum: frequency === 3002.5 ? 29 * 20 * Math.log10(2) : 175
  })),
  ...[3997.5, 3990].map(frequency => ({
    frequency, amplitude: 1.8e9, rate: 16000, frames: 8000,
    start: 1600, count: 12800, minimum: 175
  }))
];

it.each(probes)("rejects $frequency Hz at $amplitude for 8000 → $rate Hz", async probe => {
  const { frequency, amplitude, rate, frames, start, count, minimum } = probe;
  const input = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++)
    input.writeInt32LE(Math.round(amplitude * Math.cos(2 * Math.PI * frequency * i / 8000)), i * 4);
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const command = createSoxCommand({ limits: { maxInputBytes: input.length, maxWorkSamples: 400e6 } });
    const result = await command.execute({
      args: ["-D", "-t", "raw", "-L", "-e", "signed-integer", "-b", "32", "-r", "8000",
        "-c", "1", "-", "-t", "raw", "-L", "-e", "signed-integer", "-b", "32", "-",
        "rate", "-v", String(rate)],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () { yield input; })(),
      stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
    expect(Buffer.concat(stderr).toString()).toBe("");
    expect(result).toEqual({ exitCode: 0 });
    const output = Buffer.concat(stdout);
    expect(output.length).toBe(frames * rate / 8000 * 4);
    const measuredFrequency = rate > 8000 ? 8000 - frequency : frequency;
    let real = 0, imaginary = 0;
    for (let j = start; j < start + count; j++) {
      const angle = 2 * Math.PI * measuredFrequency * j / rate;
      const sample = output.readInt32LE(j * 4);
      real += sample * Math.cos(angle);
      imaginary += sample * Math.sin(angle);
    }
    const rejection = -20 * Math.log10(2 * Math.hypot(real, imaginary) / (count * amplitude));
    expect(rejection).toBeGreaterThanOrEqual(minimum);
  } finally {
    fs.destroy();
  }
});

it("retains 95% bandwidth and linear phase", () => {
  const input = Float64Array.from({ length: 2400 }, (_, i) => Math.cos(2 * Math.PI * 1900 * i / 8000));
  const output = rateAudio({ sampleRate: 8000, channels: [input] },
    { rate: 4000, quality: "v" }, () => {}, () => {}).channels[0]!;
  let real = 0, imaginary = 0;
  for (let i = 200; i < 1000; i++) {
    real += output[i]! * Math.cos(2 * Math.PI * 1900 * i / 4000);
    imaginary += output[i]! * Math.sin(2 * Math.PI * 1900 * i / 4000);
  }
  expect(2 * real / 800).toBeCloseTo(10 ** (-3 / 20), 2);
  expect(imaginary).toBeCloseTo(0, 8);
});

it("admits very-high-quality work before allocating output", () => {
  const memory = new AudioMemory();
  const allocate = vi.spyOn(memory, "allocate");
  const charge = vi.fn(() => { throw new Error("work limit"); });
  expect(() => rateAudio({ sampleRate: 8000, channels: [new Float64Array(9600)] },
    { rate: 4000, quality: "v" }, () => {}, charge, 0, memory)).toThrow("work limit");
  expect(charge).toHaveBeenCalledOnce();
  expect(allocate).not.toHaveBeenCalled();
});
