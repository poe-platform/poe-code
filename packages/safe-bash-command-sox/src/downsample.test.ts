import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";
import { AudioMemory } from "./memory.js";

const left = [4096, -8192, 12288, -16384, 20480, -24576];
const right = [-1024, 2048, -3072, 4096, -5120, 6144];

function wav(channels = 1, frames = 5, rate = 12000) {
  return encodeWav({ sampleRate: rate, channels: [left, right].slice(0, channels).map(samples =>
    Float64Array.from(samples.slice(0, frames), sample => sample / 32768))
  }, { bitsPerSample: 16 });
}

async function run(args: string[], input = wav(), limits: Partial<SoxLimits> = {}, context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.raw", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand({ limits }).execute({
      command: "sox", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } }, ...context
    });
    const file = await readFuseFile(fs, "/out.raw");
    if (result.exitCode) {
      expect(file).toEqual(previous);
      expect(stdout).toEqual([]);
    }
    return { ...result, file, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } catch (error) {
    expect(await readFuseFile(fs, "/out.raw")).toEqual(previous);
    expect(stdout).toEqual([]);
    throw error;
  } finally {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  }
}

function command(effects: string[], rate = 6000, output = "-") {
  return ["-D", "-R", "/in.wav", "-r", String(rate), "-t", "s16", "-L", output, ...effects];
}

function samples(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: bytes.length / 2 }, (_, index) => view.getInt16(index * 2, true));
}

// Native SoX 14.4.2: -D -R in.wav -r RATE -t s16 -L - [trim 0 Ns] downsample [FACTOR].
// Explicit output rates avoid the CLI's automatic resampling back to the input rate.
for (const channels of [1, 2]) for (const frames of [5, 6]) for (const leadingTrim of [false, true]) {
  it.each([
    { factor: [], rate: 6000, mono: [4096, 12288, 20480], stereo: [4096, -1024, 12288, -3072, 20480, -5120] },
    { factor: ["1"], rate: 12000, mono: left.slice(0, frames), stereo: left.slice(0, frames).flatMap((value, index) => [value, right[index]!]) },
    { factor: ["2"], rate: 6000, mono: [4096, 12288, 20480], stereo: [4096, -1024, 12288, -3072, 20480, -5120] },
    { factor: ["3"], rate: 4000, mono: [4096, -16384], stereo: [4096, -1024, -16384, 4096] }
  ])(`matches native factor $factor (${channels} channels, ${frames} frames, trim=${leadingTrim})`, async ({ factor, rate, mono, stereo }) => {
    const effects = [...(leadingTrim ? ["trim", "0", `${frames}s`] : []), "downsample", ...factor];
    const result = await run(command(effects, rate), wav(channels, frames));
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(samples(result.stdout)).toEqual(channels === 1 ? mono : stereo);
  });
}

it.each([
  { effects: ["trim", "1s", "4s", "downsample", "2"], expected: [-8192, 2048, -16384, 4096] },
  { effects: ["downsample", "2", "trim", "1s", "2s"], expected: [12288, -3072, 20480, -5120] }
])("selects complete stereo frames through $effects", async ({ effects, expected }) => {
  const result = await run(command(effects, 6000, "/out.raw"), wav(2));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(samples(result.file)).toEqual(expected);
});

it("accepts factor 16384 and keeps a short final frame", async () => {
  const result = await run(command(["downsample", "16384"], 2), wav(2, 5, 32768));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(samples(result.stdout)).toEqual([4096, -1024]);
});

it("keeps empty stereo input empty", async () => {
  const result = await run(command(["downsample", "2"]), wav(2, 0));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toHaveLength(0);
});

it("uses the original output rate when -r is omitted", async () => {
  const explicit = await run(command(["downsample", "2"], 12000));
  const implicit = await run(["-D", "-R", "/in.wav", "-t", "s16", "-L", "-", "downsample", "2"]);
  expect(explicit.exitCode, explicit.stderr).toBe(0);
  expect(implicit.exitCode, implicit.stderr).toBe(0);
  expect(implicit.stdout).toEqual(explicit.stdout);
  expect(implicit.stdout).toHaveLength(12);
});

it("preserves PCM precision through explicit dither", async () => {
  const result = await run(["-D", "-R", "/in.wav", "-r", "6000", "-b", "16", "-t", "wav", "-", "downsample", "2", "dither"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toEqual(Buffer.from(encodeWav({ sampleRate: 6000, channels: [Float64Array.of(.125, .375, .625)] }, { bitsPerSample: 16 })));
});

it.each([[], ["--help-effect", "downsample"], ["--help-effect=downsample"], ["--help-effect", "all"]])("documents downsample in help %j", async (...args) => {
  const result = await run(args.length ? args : ["--help"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("downsample");
});

it.each([["0"], ["-1"], ["1.5"], ["16385"], ["NaN"], ["Infinity"], ["bad"], ["2", "3"]])("rejects invalid factors %j without writing", async (...args) => {
  const result = await run(command(["downsample", ...args], 6000, "/out.raw"));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("downsample");
});

it.each([
  { limits: { maxSamples: 4 }, error: "sample", rate: 6000 },
  { limits: { maxWorkSamples: 1 }, error: "work limit", rate: 6000 },
  { limits: { maxOutputBytes: 5 }, error: "Output byte limit", rate: 6000 },
  { limits: { maxSamples: 5 }, error: "sample limit", rate: 24000 }
])("preserves the destination on $error at $rate Hz", async ({ limits, error, rate }) => {
  const result = await run(command(["downsample", "2"], rate, "/out.raw"), wav(), limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("preserves files and stdout when cancelled", async () => {
  const signal = AbortSignal.abort(new Error("cancel downsample"));
  await expect(run(command(["downsample", "2"], 6000, "/out.raw"), wav(), {}, { signal })).rejects.toBe(signal.reason);
});

it("rejects automatic upsampling before allocating the expanded samples", () => {
  const reservations: number[] = [];
  const memory = new AudioMemory({ reserve(bytes) {
    reservations.push(bytes);
    return () => {};
  } });
  try {
    expect(() => processAudio([wav()], ["downsample", "2"], { rate: 24000 }, { maxSamples: 5 }, [], { memory })).toThrow("sample limit");
    expect(reservations).not.toContain(12 * Float64Array.BYTES_PER_ELEMENT);
  } finally {
    memory.release();
  }
});

it("lets a timer cancel frame selection and releases its memory before publishing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel active downsample");
  const frames = 131073;
  const input = encodeWav({ sampleRate: 12000, channels: [new Float64Array(frames)] }, { bitsPerSample: 16 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let live = 0;
  try {
    await expect(run(command(["downsample", "2"], 6000, "/out.raw"), input, {}, {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        if (bytes === Math.ceil(frames / 2) * Float64Array.BYTES_PER_ELEMENT)
          timer = setTimeout(() => controller.abort(reason), 0);
        return () => { live -= bytes; };
      } }
    })).rejects.toBe(reason);
    expect(timer).toBeDefined();
    expect(live).toBe(0);
  } finally {
    clearTimeout(timer);
  }
});
