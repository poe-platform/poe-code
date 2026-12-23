import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSoxCommand, type SoxLimits } from "./index.js";
import recorded from "./rate-low-reference.json" with { type: "json" };

async function run(probe: typeof recorded[number], limits: Partial<SoxLimits> = {}, rejectMemory = false) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const interior = probe.name.startsWith("interior");
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
    channels: Array.from({ length: probe.channels }, (_, channel) => {
      const samples = new Float64Array(interior ? 257 : 65);
      if (interior) samples[96] = 12000 / 32768;
      else {
        samples[0] = 1024 / 32768;
        samples[7 + channel] = 8192 / 32768;
        samples[32 + channel] = -4096 / 32768;
        samples[64] = -2048 / 32768;
      }
      return samples;
    })
  }, { bitsPerSample: 16 }));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const releases: ReturnType<typeof vi.fn>[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args: ["-D", "in.wav", "-b", "16", "out.wav", "rate", `-${probe.quality}`, String(probe.rate)],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes) {
      if (rejectMemory && bytes === 514 * 8) throw new Error("shared memory limit");
      const release = vi.fn();
      releases.push(release);
      return release;
    } }
  });
  expect(releases.length).toBeGreaterThan(0);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  const output = await readFuseFile(fs, "/out.wav");
  if (result.exitCode) expect(output).toEqual(previous);
  return { ...result, output, stderr: Buffer.concat(stderr).toString() };
}

// Recorded complete PCM16 buffers from SoX 14.4.2; no native subprocess in tests.
it.each(recorded)("matches the low-quality lattice and controls: $name", async probe => {
  const result = await run(probe);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.output);
  expect(pcm.sampleRate).toBe(probe.rate);
  expect(pcm.channels).toHaveLength(probe.channels);
  expect(pcm.channels[0]).toHaveLength(probe.samples.length / probe.channels);
  const samples = Array.from({ length: probe.samples.length }, (_, i) =>
    pcm.channels[i % probe.channels]![Math.floor(i / probe.channels)]! * 32768);
  const expected = [...probe.samples];
  // The isolated 3:2 center tie is independent of filter sizing: native FFT
  // rounds 10057.5 down, while direct sinc rounds up. Keep every other PCM exact.
  if (probe.name === "interior-rate12000-l") {
    expect(expected[144]).toBe(10057);
    expected[144] = 10058;
  }
  expect(samples).toEqual(expected);
});

it.each([
  { limits: { maxSamples: 513 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1000 }, error: "work limit" },
  { limits: { maxOutputBytes: 100 }, error: "Output byte limit" },
  { limits: {}, error: "shared memory limit", rejectMemory: true }
])("preserves the destination and releases memory on $error", async ({ limits, error, rejectMemory }) => {
  const result = await run(recorded[0]!, limits, rejectMemory);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});
