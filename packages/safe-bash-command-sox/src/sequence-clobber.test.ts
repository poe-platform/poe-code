import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

const samples = Float64Array.from([1000, -2000, 3000, -4000, 5000, -6000, 7000, -8000], n => n / 32768);

async function run(flags: string[], rate = 16000, channels = 1, limits: Partial<SoxLimits> = {}, effects: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [samples] }, { bitsPerSample: 16 }));
  await writeFuseFile(fs, "/other.wav", encodeWav({
    sampleRate: rate, channels: Array.from({ length: channels }, () => samples.map(n => -n))
  }, { bitsPerSample: 16 }));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "--combine", "sequence", ...flags, "in.wav", "other.wav", "out.wav", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => { throw new Error("unexpected stdout"); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  return { ...result, fs, stderr: Buffer.concat(stderr).toString() };
}

// Recorded SoX 14.4.2: a new output succeeds, but reopening it fails with status 2.
it.each([{ rate: 16000, channels: 1 }, { rate: 8000, channels: 2 }])(
  "preserves the first output when a sequence changes to $rate Hz / $channels channels",
  async ({ rate, channels }) => {
    const result = await run(["--no-clobber"], rate, channels);
    const bytes = await readFuseFile(result.fs, "/out.wav");
    expect(parseAudio(bytes).streams[0]).toMatchObject({ sampleRate: 8000, channels: 1, bitsPerSample: 16, samples: 8 });
    expect(decodePcm(bytes).channels).toEqual([samples]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("out.wav");
    expect(result.stderr).toContain("already exists");
  }
);

it.each([{ flags: [] }, { flags: ["--clobber"] }, { flags: ["--no-clobber", "--clobber"] }])("retains the final group with overwrite options $flags", async ({ flags }) => {
  const result = await run(flags);
  expect(result.exitCode, result.stderr).toBe(0);
  const pcm = decodePcm(await readFuseFile(result.fs, "/out.wav"));
  expect(pcm.sampleRate).toBe(16000);
  expect(pcm.channels).toEqual([samples.map(n => -n)]);
});

it("concatenates matching sequence formats without reopening", async () => {
  const result = await run(["--no-clobber"], 8000);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(await readFuseFile(result.fs, "/out.wav")).channels).toEqual([
    Float64Array.from([...samples, ...samples.map(n => -n)])
  ]);
});

it.each([
  { maxOutputBytes: 1 }, { maxSamples: 1 }, { maxWorkSamples: 1 }
])("keeps output admission with %j", async limits => {
  const result = await run(["--no-clobber"], 16000, 1, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("limit exceeded");
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
});

it("allows distinct numbered outputs in no-clobber sequence mode", async () => {
  const result = await run(["--no-clobber"], 16000, 1, {}, ["trim", "0", "8s", ":", "newfile"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(await readFuseFile(result.fs, "/out001.wav")).channels).toEqual([samples]);
  expect(decodePcm(await readFuseFile(result.fs, "/out002.wav")).channels).toEqual([samples.map(n => -n)]);
});

it("admits the completed first output without charging for the refused replacement", async () => {
  const result = await run(["--no-clobber"], 16000, 1, { maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(2);
  expect(decodePcm(await readFuseFile(result.fs, "/out.wav")).channels).toEqual([samples]);
});
