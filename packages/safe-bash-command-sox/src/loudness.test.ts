import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./loudness-reference.json" with { type: "json" };
import { loudnessAudio } from "./loudness.js";
import { AudioMemory } from "./memory.js";

afterEach(() => vi.restoreAllMocks());

async function run(limits: Partial<SoxLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = new Uint8Array(Buffer.from(reference.input, "base64"));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.wav", input);
  await writeFuseFile(fs, "/output.wav", previous);
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  let result;
  try {
    result = await createSoxCommand({ limits }).execute({
      args: ["-D", "input.wav", "-b", "16", "output.wav", "loudness", "-6", "65", "127"],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(),
      stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
  } catch (error) {
    expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
    expect(await readFuseFile(fs, "/output.wav")).toEqual(previous);
    throw error;
  }
  const bytes = await readFuseFile(fs, "/output.wav");
  expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString(), stdout: Buffer.concat(stdout).toString() };
}

it("matches every recorded PCM16 frame for loudness -6 65 127", async () => {
  const result = await run();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe("");
  expect(decodePcm(result.bytes)).toEqual(decodePcm(Buffer.from(reference.output, "base64")));
  expect(new DataView(result.bytes.buffer, result.bytes.byteOffset).getUint16(34, true)).toBe(16);
});

it.each([
  { limits: { maxSamples: 2047 }, error: "sample limit" },
  { limits: { maxWorkSamples: 10000 }, error: "work limit" },
  { limits: { maxInputBytes: 100 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 100 }, error: "Output byte limit" }
])("preserves files when loudness exceeds $error", async ({ limits, error }) => {
  const result = await run(limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("preserves files when cancelled", async () => {
  const reason = new Error("cancel loudness");
  await expect(run({}, AbortSignal.abort(reason))).rejects.toThrow(reason);
});

it("cancels during filter design before replacing the destination", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel loudness filter");
  const log = Math.log;
  let calls = 0;
  vi.spyOn(Math, "log").mockImplementation((value) => {
    if (++calls === 100) controller.abort(reason);
    return log(value);
  });
  await expect(run({}, controller.signal)).rejects.toThrow(reason);
  expect(calls).toBeLessThan(1200);
});

it.each([[], ["1"], ["-10"], ["-50", "50", "2047"], ["15", "75", "127"]])(
  "filters both channels independently with parameters %j", (...args) => {
    const left = Float64Array.of(.25, -.5, .125, 0);
    const right = left.map(sample => -sample);
    const pcm = { sampleRate: 48000, channels: [left, right] };
    const result = loudnessAudio(pcm, args, () => {}, () => {});
    expect(result.sampleRate).toBe(pcm.sampleRate);
    expect(result.channels).toHaveLength(2);
    expect(result.channels[0]).toHaveLength(left.length);
    expect(result.channels[0]).not.toEqual(left);
    expect(result.channels[1]).toEqual(result.channels[0]!.map(sample => -sample));
    expect([...result.channels[0]!].every(Number.isFinite)).toBe(true);
    expect(pcm.channels).toEqual([left, right]);
  }
);

it.each(["samples", "work"])("admits filter scratch and convolution before allocation under a tiny %s limit", (limit) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const reserve = vi.fn(() => () => {});
  expect(() => loudnessAudio(pcm, ["-6", "65", "127"], samples => {
    if (limit === "samples" && samples > 1) throw new Error("sample limit");
  }, work => {
    if (limit === "work" && work > 1) throw new Error("work limit");
  }, undefined, new AudioMemory({ reserve }))).toThrow(limit === "samples" ? "sample limit" : "work limit");
  expect(reserve).not.toHaveBeenCalled();
  expect(pcm.channels[0]).toEqual(Float64Array.of(.25));
});
