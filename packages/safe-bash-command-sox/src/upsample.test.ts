import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { processAudio } from "./process.js";
import reference from "./upsample-reference.json" with { type: "json" };

afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, bytes] of Object.entries(reference.fixtures))
    await writeFuseFile(fs, `/${name}`, Buffer.from(bytes, "base64"));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand({ limits }).execute({
      command: "sox", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
      ...overrides
    });
    const bytes = await readFuseFile(fs, "/out.wav");
    if (result.exitCode) {
      expect(bytes).toEqual(previous);
      expect(stdout).toEqual([]);
    }
    return { ...result, bytes, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } catch (error) {
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    expect(stdout).toEqual([]);
    throw error;
  } finally {
    for (const [name, bytes] of Object.entries(reference.fixtures))
      expect(await readFuseFile(fs, `/${name}`)).toEqual(new Uint8Array(Buffer.from(bytes, "base64")));
  }
}

// Recorded SoX 14.4.2 PCM16 output: mono/stereo, odd/even frame counts,
// default/1/2/3 factors, and first-effect/after-trim positions. No native process.
it.each(reference.cases)("matches native zero insertion: $name", async ({ args, expected }) => {
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(expected.exitCode);
  expect(result.stderr).toBe(expected.stderr);
  expect(result.stdout).toEqual(Buffer.from(expected.stdout, "base64"));
});

it("uses the expanded rate for a following trim and retains PCM precision through dither", async () => {
  const result = await run(["c1n5.wav", "-r", "24000", "out.wav", "upsample", "trim", "0.000125", "4s", "dither"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 24000, channels: [Float64Array.of(0, .375, 0, -.5)] });
});

it("supports the maximum factor, including the final zero frames", async () => {
  const result = await run(["-D", "c1n5.wav", "-r", "3072000", "-t", "s16", "-", "upsample", "256"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const expected = Buffer.alloc(5 * 256 * 2);
  [4096, -8192, 12288, -16384, 20480].forEach((sample, frame) => expected.writeInt16LE(sample, frame * 256 * 2));
  expect(result.stdout).toEqual(expected);
});

it("resamples to the input rate when no output rate is specified", async () => {
  const result = await run(["-D", "c1n5.wav", "out.wav", "upsample"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(12000);
  expect(pcm.channels[0]).toHaveLength(5);
});

it.each([["0"], ["-1"], ["1.5"], ["257"], ["NaN"], ["Infinity"], [""], ["2", "3"]])(
  "rejects invalid factors without publishing output: %j", async (...values) => {
    const result = await run(["c1n5.wav", "out.wav", "upsample", ...values]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("upsample");
  }
);

it.each([
  { limits: { maxSamples: 14 }, error: "sample limit" },
  { limits: { maxWorkSamples: 30 }, error: "work limit" },
  { limits: { maxOutputBytes: 73 }, error: "Output byte limit" }
])("checks $error before allocating expanded samples", ({ limits, error }) => {
  const memory = new AudioMemory();
  const allocate = vi.spyOn(memory, "allocate");
  expect(() => processAudio(
    [Buffer.from(reference.fixtures["c1n5.wav"], "base64")], ["upsample", "3"],
    { rate: 36000 }, { maxSamples: 100, ...limits }, [], { memory }
  )).toThrow(error);
  expect(allocate.mock.calls.map(([bytes]) => bytes)).not.toContain(15 * 8);
});

it("enforces the output byte limit for raw output without publishing", async () => {
  const result = await run(["c2n5.wav", "-r", "24000", "-t", "s16", "-", "upsample"], { maxOutputBytes: 39 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Output byte limit");
});

it("honors an already cancelled invocation", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel upsample");
  controller.abort(reason);
  await expect(run(["c1n5.wav", "out.wav", "upsample"], {}, { signal: controller.signal })).rejects.toBe(reason);
});

it("lets a timer cancel expansion and releases its memory before publishing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel active upsample");
  const frames = 1048576, factor = 2;
  const input = encodeWav({ sampleRate: 12000, channels: [new Float64Array(frames).fill(.25)] }, { bitsPerSample: 16 });
  let live = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const releases: ReturnType<typeof vi.fn>[] = [];
  try {
    await expect(run(["-t", "wav", "-", "-r", "24000", "out.wav", "upsample", String(factor)], {}, {
      signal: controller.signal, stdin: (async function* () { yield input; })(),
      memoryBudget: { reserve(bytes) {
        if (bytes === frames * factor * 8) timer = setTimeout(() => controller.abort(reason), 0);
        live += bytes;
        const release = vi.fn(() => { live -= bytes; });
        releases.push(release);
        return release;
      } }
    })).rejects.toBe(reason);
    expect(timer).toBeDefined();
    expect(live).toBe(0);
    for (const release of releases) expect(release).toHaveBeenCalledOnce();
  } finally { clearTimeout(timer); }
});
