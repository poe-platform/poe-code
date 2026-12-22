import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(effects: string[], stdin = false, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000,
    channels: [Float64Array.of(.75, -.75, 0), Float64Array.of(-.25, .25, 0)]
  }, { bitsPerSample: 32 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox",
    args: [...(stdin ? ["-t", "wav", "-"] : ["in.wav"]),
      "-b", "32", "-e", "signed-integer", "out.wav", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (stdin) yield input; })(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 gain.c:start/flow: reciprocal soft limiting followed by
// signed rounding in the internal 32-bit sample domain (no native execution).
it.each([false, true])("limits both signs before PCM32 quantization (stdin=%s)", async stdin => {
  const result = await run(["gain", "-l", "6.020599913279624"], stdin,
    { maxSamples: 6, maxOutputBytes: 104 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [
      Float64Array.of(1840700269 / 2 ** 31, -1840700269 / 2 ** 31, 0),
      Float64Array.of(-858993459 / 2 ** 31, 858993459 / 2 ** 31, 0)
    ]
  });
});

it("keeps ordinary gain clipping independently of the limiter", async () => {
  const result = await run(["gain", "6.020599913279624"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("gain clipped 2 samples");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(1 - 2 ** -31, -1, 0), Float64Array.of(-.5, .5, 0)]
  });
});

it("preserves samples with the default limiter gain", async () => {
  const result = await run(["gain", "-l"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000,
    channels: [Float64Array.of(.75, -.75, 0), Float64Array.of(-.25, .25, 0)]
  });
});

it.each([["-l", "-h"], ["-h", "-l"], ["-lh"], ["-hl"], ["-l", "Infinity"]])(
  "rejects incompatible or invalid gain arguments %j", async (...args) => {
    const result = await run(["gain", ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toLowerCase()).toContain("gain");
  }
);

it.each([
  { limits: { maxSamples: 5 }, error: "sample limit" },
  { limits: { maxWorkSamples: 30 }, error: "work limit" },
  { limits: { maxOutputBytes: 103 }, error: "Output byte limit" }
])("preserves the destination on $error", async ({ limits, error }) => {
  const result = await run(["gain", "-l", "6.020599913279624"], false, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});
