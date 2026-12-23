import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import recorded from "./rate-phase-reference.json" with { type: "json" };

async function run(phase: number, signal: string) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [
    Float64Array.from({ length: 257 }, (_, i) =>
      (signal === "impulse" ? (i === 128 ? 4096 : 0) : Math.trunc(4096 * Math.sin(i * .4))) / 32768)
  ] }, { bitsPerSample: 16 }));
  const stderr: Uint8Array[] = [];
  let retained = 0;
  const result = await createSoxCommand().execute({
    command: "sox", args: ["-D", "in.wav", "-b", "16", "out.wav", "rate", "-h", "-p", String(phase), "6000"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(retained).toBe(0);
  expect(Buffer.concat(stderr).toString()).toBe("");
  const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
  expect(pcm.sampleRate).toBe(6000);
  expect(pcm.channels).toHaveLength(1);
  expect(pcm.channels[0]).toHaveLength(193);
  return Array.from(pcm.channels[0]!, sample => sample * 32768);
}

// Whole PCM16 recordings from two independent SoX 14.4.2 builds agree exactly.
// Minimum and high-intermediate phase are controls for the complementary phases.
it.each(recorded)("matches 3:4 $signal downsampling at phase $phase", async ({ phase, signal, samples }) => {
  expect(await run(phase, signal)).toEqual(samples);
});

it.each([[0, 100], [25, 75]])("reverses complementary impulse phases %i/%i", async (first, second) => {
  const forward = await run(first, "impulse");
  const reverse = await run(second, "impulse");
  expect(forward.slice(32, 161)).toEqual(reverse.slice(32, 161).reverse());
});
