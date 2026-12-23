import { setImmediate } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { reduceNoise } from "./noisered.js";
import { AudioMemory } from "./memory.js";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./noisered-reference.json" with { type: "json" };

async function run(fixture = reference.cases.at(-2)!, limits: Partial<SoxLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = new Uint8Array(inflateSync(Buffer.from(reference.inputs[fixture.input as keyof typeof reference.inputs], "base64")));
  const profile = new TextEncoder().encode(reference.profile);
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.wav", input);
  await writeFuseFile(fs, "/profile.txt", profile);
  await writeFuseFile(fs, "/output.wav", sentinel);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let result, failure;
  try {
    result = await createSoxCommand({ limits }).execute({
      command: "sox", args: fixture.args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } }, ...overrides
    });
  } catch (error) { failure = error; }
  const bytes = await readFuseFile(fs, "/output.wav");
  expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
  expect(await readFuseFile(fs, "/profile.txt")).toEqual(profile);
  expect(stdout).toEqual([]);
  if (failure || result!.exitCode) expect(bytes).toEqual(sentinel);
  if (failure) throw failure;
  return { ...result!, bytes, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches native mono reduction, overlap and drainage: $name", async fixture => {
  const result = await run(fixture);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const expected = new Uint8Array(inflateSync(Buffer.from(fixture.output, "base64")));
  // Complete metadata and every PCM sample, including leading/trailing alignment.
  expect(decodePcm(result.bytes)).toEqual(decodePcm(expected));
  expect(result.bytes).toEqual(expected);
  if (fixture.name.startsWith("signal/"))
    expect(decodePcm(result.bytes).channels[0]!.some(sample => sample !== 0)).toBe(true);
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "file too large" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" },
  { limits: { maxFiles: 1 }, error: "file limit" }
])("preserves existing output on nonzero $error rejection", async ({ limits, error }) => {
  const result = await run(undefined, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it.each([1, 1023, 1024])("drains %i nonzero frames to empty audio", frames => {
  const pcm = { sampleRate: 8000, channels: [new Float64Array(frames).fill(.25)] };
  const output = reduceNoise(pcm, new TextEncoder().encode(reference.profile), .5, () => {}, () => {});
  expect(output).toEqual({ sampleRate: 8000, channels: [new Float64Array(0)] });
});

it.each(["samples", "work"])("admits spectral setup before allocation for one nonzero sample: %s", limit => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const profile = new TextEncoder().encode(reference.profile);
  const memory = new AudioMemory();
  const allocate = vi.spyOn(memory, "allocate");
  let work = 0;
  const check = (samples: number) => {
    if (limit === "samples" && samples > 1) throw new Error("sample limit");
  };
  const charge = (amount: number) => {
    work += amount;
    if (limit === "work" && work > profile.length + 1) throw new Error("work limit");
  };
  expect(() => reduceNoise(pcm, profile, .5, check, charge, undefined, memory)).toThrow("limit");
  expect(allocate).not.toHaveBeenCalled();
});

it.each(["work", "cancellation"])("stops within the spectral transform on %s exhaustion", mode => {
  const pcm = { sampleRate: 8000, channels: [new Float64Array(4096).fill(.25)] };
  const original = pcm.channels[0]!.slice();
  const profile = new TextEncoder().encode(reference.profile);
  const releases: ReturnType<typeof vi.fn>[] = [];
  const memory = new AudioMemory({ reserve: () => {
    const release = vi.fn();
    releases.push(release);
    return release;
  } });
  const controller = new AbortController();
  const reason = new Error("stop noise reduction");
  let work = 0;
  const charge = (amount: number) => {
    work += amount;
    if (work > 100000) {
      if (mode === "work") throw reason;
      controller.abort(reason);
    }
  };
  expect(() => reduceNoise(pcm, profile, .5, () => {}, charge, controller.signal, memory)).toThrow(reason);
  expect(releases).toHaveLength(3);
  expect(releases[0]).toHaveBeenCalledOnce(); // Profile text.
  expect(releases[1]).toHaveBeenCalledOnce(); // Spectral scratch freed on failure.
  memory.release();
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  expect(pcm.channels[0]).toEqual(original);
});

it("preserves files and releases reservations at each memory denial", async () => {
  const releases: ReturnType<typeof vi.fn>[] = [];
  const accepted = await run(undefined, {}, { memoryBudget: { reserve: () => {
    const release = vi.fn();
    releases.push(release);
    return release;
  } } });
  expect(accepted.exitCode, accepted.stderr).toBe(0);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  for (let deny = 0; deny < releases.length; deny++) {
    const allowed: ReturnType<typeof vi.fn>[] = [];
    let calls = 0;
    const reserve = () => {
      if (calls++ === deny) throw new Error("memory limit");
      const release = vi.fn();
      allowed.push(release);
      return release;
    };
    const rejected = await run(undefined, {}, { memoryBudget: { reserve } });
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain("memory limit");
    for (const release of allowed) expect(release).toHaveBeenCalledOnce();
  }
});

it("awaits nonzero output and propagates cancellation during the pending write", async () => {
  const fixture = reference.cases.at(-2)!;
  const controller = new AbortController();
  const reason = new Error("cancel noise reduction output");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  const write = vi.fn((_bytes: Uint8Array) => { enter(); return pending; });
  const fulfilled = vi.fn(), rejected = vi.fn();
  const args = ["-D", "input.wav", "-b", "16", "-t", "wav", "-", "noisered", "profile.txt", ".5"];
  const execution = run({ ...fixture, args }, {}, {
    signal: controller.signal, stdout: { write }
  }).then(fulfilled, rejected);
  try {
    await entered;
    await setImmediate();
    expect(fulfilled).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(write.mock.calls[0]![0]).toEqual(new Uint8Array(inflateSync(Buffer.from(fixture.output, "base64"))));
    controller.abort(reason);
    await execution;
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(fulfilled).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
  } finally {
    release();
    await execution;
  }
});
