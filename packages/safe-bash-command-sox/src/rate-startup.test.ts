import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { rateAudio } from "./rate.js";
import { processAudio } from "./process.js";
import recorded from "./rate-startup-reference.json" with { type: "json" };

// Complete PCM16 recordings from two independent SoX 14.4.2 builds, with -D.
// Aligned zero prefixes distinguish startup handling from the interior response.
// Neighboring ratio/quality controls were recorded with upstream SoX's Wasm build.
it.each(recorded)("matches staged resampler startup: $name", probe => {
  const input = encodeWav({ sampleRate: probe.rate,
    channels: Array.from({ length: probe.channels }, (_, channel) =>
      Float64Array.from({ length: probe.input.length / probe.channels }, (_, frame) =>
        probe.input[frame * probe.channels + channel]! / 32768))
  }, { bitsPerSample: 16 });
  const result = processAudio([input], probe.effects, { bits: 16 }, { maxSamples: 10000 });
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.outputs[0]!);
  expect(pcm.sampleRate).toBe(probe.outputRate);
  expect(pcm.channels).toHaveLength(probe.channels);
  expect(pcm.channels[0]).toHaveLength(probe.samples.length / probe.channels);
  for (let i = 0; i < probe.samples.length; i++) {
    expect(Math.abs(pcm.channels[i % probe.channels]![Math.floor(i / probe.channels)]! * 32768
      - probe.samples[i]!), `sample ${i}`).toBeLessThanOrEqual(2);
  }
});

async function run(limits: Partial<SoxLimits> = {}, denyAt = -1, stopAt = -1) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 5000, channels: [Float64Array.from({ length: 24 },
    (_, i) => 512 * ((3 * i) % 11 - 5) / 32768)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const releases: ReturnType<typeof vi.fn>[] = [];
  const stderr: Uint8Array[] = [];
  let allocations = 0, checkpoints = 0;
  const reason = new Error("CPU budget exhausted");
  const execution = createSoxCommand({ limits }).execute({
    command: "sox", args: ["-D", "in.wav", "-b", "16", "out.wav", "rate", "8000"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    checkBudget() { if (checkpoints++ === stopAt) throw reason; },
    memoryBudget: { reserve() {
      if (allocations++ === denyAt) throw new Error("shared memory exhausted");
      const release = vi.fn();
      releases.push(release);
      return release;
    } }
  });
  let exitCode = 1;
  if (stopAt >= 0) await expect(execution).rejects.toBe(reason);
  else ({ exitCode } = await execution);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  if (exitCode) expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  return { exitCode, allocations, checkpoints, stderr: Buffer.concat(stderr).toString() };
}

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 408 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1000 }, error: "work limit" }
])("preserves the destination and releases storage on $error", async ({ limits, error }) => {
  const result = await run(limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("unwinds every memory denial and owner cancellation in the staged conversion", async () => {
  const accepted = await run();
  expect(accepted.exitCode, accepted.stderr).toBe(0);
  for (let i = 0; i < accepted.allocations; i++) {
    const denied = await run({}, i);
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toContain("shared memory exhausted");
  }
  for (let i = 0; i < accepted.checkpoints; i++) await run({}, -1, i);
});

it("keeps only a filter and rolling window besides the output for a long conversion", () => {
  const allocations: number[] = [];
  let live = 0;
  const memory = new AudioMemory({ reserve(bytes) {
    allocations.push(bytes);
    live += bytes;
    return () => { live -= bytes; };
  } });
  const input = Float64Array.from({ length: 4096 }, (_, i) => i === 0 ? .25 : 0);
  const output = rateAudio({ sampleRate: 5000, channels: [input] }, { rate: 8000 },
    () => {}, () => {}, 0, memory);
  expect(allocations.filter(bytes => bytes >= input.byteLength)).toEqual([output.channels[0]!.byteLength]);
  expect(live).toBe(output.channels[0]!.byteLength);
  memory.release();
  expect(live).toBe(0);
});
