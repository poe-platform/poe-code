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
import reference from "./combine-reference.json" with { type: "json" };

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const inputs = Object.entries(reference.inputs).map(([name, audio]) => ({
    name,
    bytes: encodeWav({
      sampleRate: audio.rate,
      channels: audio.channels.map((c) => Float64Array.from(c, (n) => n / 32768))
    })
  }));
  for (const input of inputs) await writeFuseFile(fs, "/" + input.name, input.bytes);
  const stdout: Uint8Array[] = [],
    stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      yield inputs[0]!.bytes;
    })(),
    stdout: {
      write: async (b: Uint8Array) => {
        stdout.push(b.slice());
      }
    },
    stderr: {
      write: async (b: Uint8Array) => {
        stderr.push(b.slice());
      }
    }
  } as unknown as CommandContext);
  for (const input of inputs) expect(await readFuseFile(fs, "/" + input.name)).toEqual(input.bytes);
  return { ...result, fs, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches recorded SoX combination and chains: $label", async (fixture) => {
  const result = await run(fixture.args);
  expect(result.exitCode, result.stderr).toBe(fixture.status);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toBe(fixture.stderr);
  const directory = await resolveFusePath(result.fs, "/");
  const handle = await result.fs.opendir(directory.ino);
  const page = await result.fs.readdir(directory.ino, handle, 0n, 100);
  await result.fs.releasedir(directory.ino, handle);
  const names = page.entries
    .map((entry) => new TextDecoder().decode(entry.name))
    .filter((name) => name.startsWith("out"));
  expect(names.sort()).toEqual(Object.keys(fixture.outputs).sort());
  for (const [name, audio] of Object.entries(fixture.outputs)) {
    const pcm = decodePcm(await readFuseFile(result.fs, "/" + name));
    expect(pcm.sampleRate).toBe(audio.rate);
    expect(pcm.channels).toHaveLength(audio.channels.length);
    for (const [channel, samples] of pcm.channels.entries()) {
      expect(samples).toHaveLength(audio.channels[channel]!.length);
      for (const [frame, sample] of samples.entries())
        expect(
          Math.abs(Math.round(sample * 32768) - audio.channels[channel]![frame]!)
        ).toBeLessThanOrEqual(fixture.sampleTolerance);
    }
  }
});

it("combines stdin and writes WAV to stdout", async () => {
  const result = await run(["--combine=mix", "-", "b.wav", "-t", "wav", "-"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.stdout).channels[0]![0]).toBe(0.375);
});

it.each([
  { args: ["--combine", "invalid", "a.wav", "out.wav"], limits: {} },
  { args: ["-m", "a.wav", "out.wav"], limits: {} },
  { args: ["--combine", "merge", "a.wav", "rate.wav", "out.wav"], limits: {} },
  { args: ["a.wav", "stereo.wav", "out.wav"], limits: {} },
  { args: ["-v", "NaN", "a.wav", "out.wav"], limits: {} },
  { args: ["a.wav", "-v", "2", "out.wav"], limits: {} },
  { args: ["a.wav", "out.wav", "newfile", "reverse"], limits: {} },
  { args: ["a.wav", "out.wav", "trim", "0", "0", ":", "restart"], limits: {} },
  {
    args: ["a.wav", "out.wav", "trim", "0", "1s", ":", "newfile", ":", "restart"],
    limits: { maxFiles: 2 }
  },
  {
    args: ["a.wav", "out.wav", "trim", "0", "1s", ":", "newfile", ":", "restart"],
    limits: { maxOutputBytes: 100 }
  },
  { args: ["a.wav", "out.wav", "trim", "0", "1s", ":", "restart"], limits: { maxWorkSamples: 20 } },
  { args: ["-M", "a.wav", "stereo.wav", "out.wav"], limits: { maxSamples: 20 } }
])("rejects invalid or over-budget processing before writing: $args", async ({ args, limits }) => {
  const result = await run(args, limits);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toMatch(/^sox: /);
  await expect(resolveFusePath(result.fs, "/out.wav")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(resolveFusePath(result.fs, "/out001.wav")).rejects.toMatchObject({ code: "ENOENT" });
});
