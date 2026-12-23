import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./vad-reference.json" with { type: "json" };
import { vadAudio } from "./vad.js";
import { AudioMemory } from "./memory.js";

async function run(fixture = reference.cases[4]!, limits: Partial<SoxLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = new Uint8Array(inflateSync(Buffer.from(fixture.input, "base64")));
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const stderr: Uint8Array[] = [];
  let result, failure;
  try {
    result = await createSoxCommand({ limits }).execute({
    command: "sox", args: ["-D", "in.wav", "-b", "16", "out.wav", "vad"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }, ...overrides
    });
  } catch (error) { failure = error; }
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (failure || result!.exitCode) expect(bytes).toEqual(sentinel);
  if (failure) throw failure;
  return { ...result!, bytes, input, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches all native VAD frames and PCM: $name", async fixture => {
  const result = await run(fixture);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const input = decodePcm(result.input), output = decodePcm(result.bytes);
  expect(output.sampleRate).toBe(input.sampleRate);
  expect(output.channels).toHaveLength(input.channels.length);
  for (let channel = 0; channel < input.channels.length; channel++) {
    expect(output.channels[channel]).toHaveLength(fixture.frames);
    const start = fixture.start ?? input.channels[channel]!.length;
    const expected = new Float64Array(fixture.frames);
    expected.set(input.channels[channel]!.subarray(Math.max(0, start)), Math.max(0, -start));
    expect(output.channels[channel]).toEqual(expected);
  }
  // Compare the complete interleaved PCM to the native recording, independently
  // of the slice assertion, including the retained pre-trigger silence.
  const pcm = Buffer.alloc(fixture.frames * output.channels.length * 2);
  for (let frame = 0; frame < fixture.frames; frame++)
    for (let channel = 0; channel < output.channels.length; channel++)
      pcm.writeInt16LE(Math.round(output.channels[channel]![frame]! * 32768), (frame * output.channels.length + channel) * 2);
  expect(createHash("sha256").update(pcm).digest("hex")).toBe(fixture.pcmSha256);
});

it.each([
  { limits: { maxInputBytes: 100 }, error: "file too large" },
  { limits: { maxSamples: 100 }, error: "sample limit" },
  { limits: { maxWorkSamples: 100000 }, error: "work limit" },
  { limits: { maxOutputBytes: 100 }, error: "Output byte limit" }
])("preserves input and existing output on $error", async ({ limits, error }) => {
  const result = await run(undefined, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it.each(["work", "cancellation"])("stops spectral processing on %s exhaustion and releases scratch memory", mode => {
  const input = decodePcm(new Uint8Array(inflateSync(Buffer.from(reference.cases[4]!.input, "base64"))));
  const original = input.channels.map(channel => channel.slice());
  const release = vi.fn();
  const reserve = vi.fn(() => release);
  const memory = new AudioMemory({ reserve });
  const controller = new AbortController();
  const reason = new Error("stop spectral processing");
  let work = 0;
  const charge = (amount: number) => {
    work += amount;
    if (work > 200000) {
      if (mode === "work") throw reason;
      controller.abort(reason);
    }
  };
  expect(() => vadAudio(input, [], () => {}, charge, controller.signal, memory)).toThrow(reason);
  expect(reserve).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(input.channels).toEqual(original);
});

it("admits spectral sample storage before allocating it", () => {
  const input = decodePcm(new Uint8Array(inflateSync(Buffer.from(reference.cases[4]!.input, "base64"))));
  const reserve = vi.fn();
  const memory = new AudioMemory({ reserve });
  expect(() => vadAudio(input, [], (frames, channels) => {
    if (frames * channels > input.channels[0]!.length) throw new Error("sample limit");
  }, () => {}, undefined, memory)).toThrow("sample limit");
  expect(reserve).not.toHaveBeenCalled();
});

it("releases all reservations and preserves files at each memory denial", async () => {
  const releases: ReturnType<typeof vi.fn>[] = [];
  const accepted = await run(undefined, {}, { memoryBudget: { reserve: () => {
    const release = vi.fn();
    releases.push(release);
    return release;
  } } });
  expect(accepted.exitCode, accepted.stderr).toBe(0);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  for (let denied = 0; denied < releases.length; denied++) {
    let count = 0;
    const freed: ReturnType<typeof vi.fn>[] = [];
    const result = await run(undefined, {}, { memoryBudget: { reserve: () => {
      if (count++ === denied) throw new Error("shared memory exhausted");
      const release = vi.fn();
      freed.push(release);
      return release;
    } } });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("shared memory exhausted");
    for (const release of freed) expect(release).toHaveBeenCalledOnce();
  }
});

it("preserves the input and destination when the command is cancelled during detection", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel detection");
  let checks = 0;
  await expect(run(undefined, {}, {
    signal: controller.signal,
    checkBudget: () => { if (++checks === 200) controller.abort(reason); }
  })).rejects.toBe(reason);
  expect(checks).toBe(200);
});
