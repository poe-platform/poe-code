import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { rateAudio } from "./rate.js";

// Recorded silent PCM16 output frame counts from SoX 14.4.2, for every quality
// and mono/stereo. Preserve division by the stored input/output rate factor.
const recorded = [
  { inputRate: 48000, outputRate: 44100, input: 239, output: 220 },
  { inputRate: 48000, outputRate: 44100, input: 240, output: 220 },
  { inputRate: 48000, outputRate: 44100, input: 241, output: 221 },
  { inputRate: 24000, outputRate: 44100, input: 119, output: 219 },
  { inputRate: 24000, outputRate: 44100, input: 120, output: 220 },
  { inputRate: 24000, outputRate: 44100, input: 121, output: 222 },
  { inputRate: 12000, outputRate: 44100, input: 59, output: 217 },
  { inputRate: 12000, outputRate: 44100, input: 60, output: 220 },
  { inputRate: 12000, outputRate: 44100, input: 61, output: 224 },
  { inputRate: 24000, outputRate: 22050, input: 239, output: 220 },
  { inputRate: 24000, outputRate: 22050, input: 240, output: 220 },
  { inputRate: 24000, outputRate: 22050, input: 241, output: 221 }
];

it.each(recorded.flatMap(row => ["q", "l", "m", "h", "v"].flatMap(quality =>
  [1, 2].map(channels => ({ ...row, quality, channels }))
)))("drains $input frames at $inputRate → $outputRate (-$quality, $channels channels)",
  ({ inputRate, outputRate, input, output, quality, channels }) => {
    const check = vi.fn();
    const result = rateAudio({ sampleRate: inputRate,
      channels: Array.from({ length: channels }, () => new Float64Array(input))
    }, { rate: outputRate, quality }, check, () => {});
    expect(check).toHaveBeenNthCalledWith(1, output);
    expect(result.sampleRate).toBe(outputRate);
    expect(result.channels).toEqual(Array.from({ length: channels }, () => new Float64Array(output)));
  });

it.each(["q", "l", "m", "h", "v"])("still rounds exact halves upward (-%s)", quality => {
  const result = rateAudio({ sampleRate: 48000, channels: [new Float64Array(3)] },
    { rate: 24000, quality }, () => {}, () => {});
  expect(result.channels[0]).toEqual(new Float64Array(2));
});

async function run(channels: number, limits: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const format = ["-t", "raw", "-L", "-e", "signed-integer", "-b", "16"];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox",
    args: ["-D", ...format, "-r", "12000", "-c", String(channels), "-",
      ...format, "-", "rate", "-q", "44100"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield new Uint8Array(60 * channels * 2); })(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

it.each([1, 2].flatMap(channels => [219, 220, 221].map(cap => ({ channels, cap }))))(
  "admits the drained output at maxSamples=$cap × $channels", async ({ channels, cap }) => {
    const result = await run(channels, { maxSamples: cap * channels });
    if (cap < 220) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Audio sample limit exceeded");
      expect(result.stdout).toHaveLength(0);
    } else {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toEqual(Buffer.alloc(220 * channels * 2));
    }
  }
);

it.each([1, 2])("charges quick interpolation for 220 frames across %s channels", channels => {
  const charge = vi.fn();
  rateAudio({ sampleRate: 12000,
    channels: Array.from({ length: channels }, () => new Float64Array(60))
  }, { rate: 44100, quality: "q" }, () => {}, charge);
  expect(charge.mock.calls.reduce((sum, [work]) => sum + work, 0)).toBe(220 * channels * 4);
});

it.each([1, 2])("preserves exact work and byte limits for %s channels", async channels => {
  // Decode, combine, input clipping and effect admission: 4 * 60 samples.
  // Interpolation, output clipping, concatenation and PCM16 narrowing: 7 * 220,
  // plus chain admission.
  const limits = { maxSamples: 220 * channels, maxWorkSamples: 1780 * channels + 1,
    maxInputBytes: 120 * channels, maxOutputBytes: 440 * channels };
  const result = await run(channels, limits);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toEqual(Buffer.alloc(440 * channels));
  for (const [key, error] of [
    ["maxWorkSamples", "Audio work limit exceeded"],
    ["maxInputBytes", "Input byte limit exceeded"],
    ["maxOutputBytes", "Output byte limit exceeded"]
  ] as const) {
    const rejected = await run(channels, { ...limits, [key]: limits[key] - 1 });
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain(error);
    expect(rejected.stdout).toHaveLength(0);
  }
});
