import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { noiseProfile } from "./noiseprof.js";
import reference from "./noiseprof-reference.json" with { type: "json" };

async function run(limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(reference.inputHex, "hex");
  await writeFuseFile(fs, "/input.wav", input);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/noise.prof", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "input.wav", "-n", "noiseprof", "noise.prof"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/input.wav")).toEqual(new Uint8Array(input));
  expect(stdout).toEqual([]);
  const output = await readFuseFile(fs, "/noise.prof");
  if (result.exitCode) expect(output).toEqual(previous);
  return { ...result, profile: new TextDecoder().decode(output), stderr: Buffer.concat(stderr).toString() };
}

it("profiles the recorded two-tone PCM16 fixture entirely in the virtual filesystem", async () => {
  const result = await run();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.profile).toBe(reference.profile);
  const bins = result.profile.slice("Channel 0: ".length).trim().split(", ").map(Number);
  expect(bins).toHaveLength(1025);
  expect(bins.every(Number.isFinite)).toBe(true);
  expect(new Set(bins).size).toBeGreaterThan(1);
});

it.each([
  { limits: { maxInputBytes: 4000 }, error: "EFBIG" },
  { limits: { maxSamples: 2047 }, error: "sample limit" },
  { limits: { maxSamples: 8193 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20000 }, error: "work limit" },
  { limits: { maxOutputBytes: reference.profile.length - 1 }, error: "Output byte limit" }
])("preserves virtual files when nonsilent profiling exceeds $error", async ({ limits, error }) => {
  const result = await run(limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("admits the exact nonsilent profile output byte boundary", async () => {
  const result = await run({ maxOutputBytes: reference.profile.length });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.profile).toBe(reference.profile);
});

it.each(["success", "memory", "work", "cancel"])("releases FFT scratch after %s", (mode) => {
  const samples = new Float64Array(4096);
  samples[0] = .5;
  samples[2048] = .25;
  const pcm = { sampleRate: 8000, channels: [samples] };
  let live = 0, work = 0;
  const controller = new AbortController();
  const reason = new Error("stop profiling");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 50000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => noiseProfile(pcm, () => {}, amount => {
    work += amount;
    if (work > 200000) {
      if (mode === "work") throw reason;
      if (mode === "cancel") controller.abort(reason);
    }
  }, 20000, controller.signal, memory);
  try {
    if (mode === "success") {
      const output = execute();
      expect(live).toBe(output.byteLength);
      memory.free([output]);
    } else {
      expect(execute).toThrow(reason);
    }
    expect(live).toBe(0);
    expect(pcm.channels[0]).toBe(samples);
    expect(samples[0]).toBe(.5);
    expect(samples[2048]).toBe(.25);
  } finally {
    memory.release();
  }
});
