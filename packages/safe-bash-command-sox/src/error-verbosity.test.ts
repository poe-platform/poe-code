import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8,
    channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])]
  }, { bitsPerSample: 16 }));
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  return {
    ...result, fs,
    stdout: Buffer.concat(stdout).toString(),
    stderr: Buffer.concat(stderr).toString()
  };
}

// SoX 14.4.2 -V1 reports errors only; successful copies have no diagnostics.
it.each([
  ["-V1", "in.wav", "out.wav"],
  ["in.wav", "-V1", "out.wav"],
  ["in.wav", "out.wav"]
])("copies PCM16 silently with %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const bytes = await readFuseFile(result.fs, "/out.wav");
  expect(parseAudio(bytes).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  const pcm = decodePcm(bytes);
  expect(pcm.channels.map(channel => Array.from(channel))).toEqual([[0.25, 0.5, -0.25, -0.5]]);
});

it("reports one missing-input error with -V1 and creates no output", async () => {
  const result = await run(["-V1", "missing.wav", "out.wav"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr.startsWith("sox: ")).toBe(true);
  expect(result.stderr).toContain("ENOENT");
  expect(result.stderr).toContain("missing.wav");
  expect(result.stderr.split("\n")).toHaveLength(2);
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toThrow();
});

it("retains ordinary help", async () => {
  const result = await run(["--help"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Usage: sox");
  expect(result.stderr).toBe("");
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toThrow();
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("preserves $error with -V1", async ({ limits, error }) => {
  const result = await run(["-V1", "in.wav", "out.wav"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(error);
  expect(result.stderr.split("\n")).toHaveLength(2);
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toThrow();
});
