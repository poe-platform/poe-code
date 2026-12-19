import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

const pcm = {
  sampleRate: 8000,
  channels: [Float64Array.of(0, 0.25, -0.5, 0.75), Float64Array.of(0.5, -0.25, 0, -0.75)]
};
const input = encodeWav(pcm, { bitsPerSample: 16 });
const sentinel = Uint8Array.of(1, 2, 3);

async function run(options: string[], stdin = false, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-t", "wav", stdin ? "-" : "/in.wav", "-b", "32", "-e", "signed-integer", "/out.wav", "stats", ...options],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (stdin) yield input; })(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  return { ...result, stderr: Buffer.concat(stderr).toString(), output: await readFuseFile(fs, "/out.wav") };
}

// SoX 14.4.2 stats.c uses lsx_getopt required arguments, including token remainders.
for (const stdin of [false, true]) {
  it.each([
    ["-b", "16"], ["-x", "16"], ["-w", "0.01"], ["-s", "10"],
    ["-s", "-10", "-w", "0.01", "-b", "16", "-x", "32"]
  ])(`matches separated stats options %j with ${stdin ? "stdin" : "file"} input`, async (...options) => {
    const control = await run(options, stdin);
    expect(control.exitCode, control.stderr).toBe(0);
    expect(control.stderr).toContain("Overall     Left      Right");
    expect(decodePcm(control.output)).toEqual(pcm);
    const attached = options.flatMap((option, i) => i % 2 === 0 ? [option + options[i + 1]] : []);
    expect(await run(attached, stdin)).toEqual(control);
  });
}

it.each([
  ["-b1", "Stats bit depth out of range"], ["-x33", "Stats bit depth out of range"],
  ["-b2.5", "Stats bit depth out of range"], ["-w0.001", "Stats window out of range"],
  ["-w11", "Stats window out of range"], ["-s100", "Stats scale out of range"],
  ["-s-100", "Stats scale out of range"], ["-bno", "Invalid stats -b"],
  ["-b", "Missing stats -b"], ["-q16", "Unsupported stats option -q16"]
])("rejects invalid stats option %s without replacing output", async (option, error) => {
  const result = await run([option]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.output).toEqual(sentinel);
});

it.each([
  { limits: { maxWorkSamples: 1 }, error: "work limit" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" }
])("preserves $error with attached stats options", async ({ limits, error }) => {
  const result = await run(["-b16"], false, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.output).toEqual(sentinel);
});
