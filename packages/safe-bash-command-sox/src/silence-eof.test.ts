import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import {
  createMemoryFuseFileSystem,
  readFuseFile,
  resolveFusePath,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./silence-eof-reference.json" with { type: "json" };

function pcm(runs: number[][], channels: number) {
  return {
    sampleRate: 8000,
    channels: Array.from({ length: channels }, (_, channel) =>
      Float64Array.from(runs.flatMap(([count, ...samples]) =>
        Array<number>(count!).fill(samples[channel]! / 32768))))
  };
}

async function run(fixture: typeof reference.cases[number], limits: Partial<SoxLimits> = {},
  signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const channels = fixture.input[0]!.length - 1;
  const input = encodeWav(pcm(fixture.input, channels), { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: fixture.args, cwd: "/", env: {}, fs, signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(Buffer.concat(stdout)).toHaveLength(0);
  const directory = await resolveFusePath(fs, "/");
  const handle = await fs.opendir(directory.ino);
  const page = await fs.readdir(directory.ino, handle, 0n, 100);
  await fs.releasedir(directory.ino, handle);
  const names = page.entries.map(entry => new TextDecoder().decode(entry.name))
    .filter(name => name.startsWith("out")).sort();
  return { ...result, fs, channels, names, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches recorded silence EOF filenames and PCM: $name", async fixture => {
  const result = await run(fixture);
  expect(result.exitCode, result.stderr).toBe(0);
  // Warning counts for the next empty trim belong to the separate trim issue.
  if (fixture.name !== "control/silence-next-copy") expect(result.stderr).toBe("");
  expect(result.names).toEqual(Object.keys(fixture.outputs).sort());
  for (const [name, runs] of Object.entries(fixture.outputs)) {
    expect(decodePcm(await readFuseFile(result.fs, "/" + name)))
      .toEqual(pcm(runs!, result.channels));
  }
});

const endpoint = reference.cases.find(fixture => fixture.name === "endpoint/mono/tail161/splitTrue")!;

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" },
  { limits: { maxFiles: 1 }, error: "file limit" }
])("rejects silence EOF output under $limits", async ({ limits, error }) => {
  const result = await run(endpoint, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.names).toEqual([]);
});

it("cancels silence EOF chains", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel silence EOF");
  controller.abort(reason);
  await expect(run(endpoint, {}, controller.signal)).rejects.toBe(reason);
});

it("counts the empty restarted WAV in the cumulative output byte budget", async () => {
  const baseline = await run(endpoint);
  expect(baseline.exitCode).toBe(0);
  expect(baseline.names).toEqual(["out01.wav", "out02.wav"]);
  let bytes = 0;
  for (const name of baseline.names) bytes += (await readFuseFile(baseline.fs, "/" + name)).length;
  const admitted = await run(endpoint, { maxOutputBytes: bytes, maxFiles: 2 });
  expect(admitted.exitCode, admitted.stderr).toBe(0);
  expect(admitted.names).toEqual(baseline.names);
  const rejected = await run(endpoint, { maxOutputBytes: bytes - 1 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("Output byte limit exceeded");
  expect(rejected.names).toEqual([]);
});
