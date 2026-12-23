import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./bend-reference.json" with { type: "json" };
import { bendAudio } from "./bend.js";
import { AudioMemory } from "./memory.js";

afterEach(() => vi.restoreAllMocks());

async function run(input: Uint8Array, limits: Partial<SoxLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.wav", input);
  await writeFuseFile(fs, "/output.wav", previous);
  const stderr: Uint8Array[] = [];
  let result;
  try {
    result = await createSoxCommand({ limits: {
      maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024,
      maxSamples: 131072, maxWorkSamples: 67108864, ...limits
    } }).execute({
      args: ["-D", "input.wav", "-b", "16", "output.wav", "bend", "0,100,.2"],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(), stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
  } catch (error) {
    expect(await readFuseFile(fs, "/input.wav")).toEqual(new Uint8Array(input));
    expect(await readFuseFile(fs, "/output.wav")).toEqual(previous);
    throw error;
  }
  const bytes = await readFuseFile(fs, "/output.wav");
  expect(await readFuseFile(fs, "/input.wav")).toEqual(new Uint8Array(input));
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches the complete recorded bend curve for $channels channels", async (fixture) => {
  const result = await run(Buffer.from(fixture.input, "base64"));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const actual = decodePcm(result.bytes);
  const expected = decodePcm(Buffer.from(fixture.output, "base64"));
  expect(actual.sampleRate).toBe(8000);
  expect(actual.channels).toHaveLength(fixture.channels);
  expect(new DataView(result.bytes.buffer, result.bytes.byteOffset).getUint16(34, true)).toBe(16);
  for (let channel = 0; channel < fixture.channels; channel++) {
    expect(actual.channels[channel]).toHaveLength(4000);
    // Different FFT arithmetic can cross a PCM16 rounding boundary. Compare
    // every frame at its original index; no alignment search or tail trimming.
    const errors = actual.channels[channel]!.map((sample, frame) =>
      Math.abs(sample - expected.channels[channel]![frame]!) * 32768);
    expect(Math.max(...errors)).toBeLessThanOrEqual(1);
    expect(errors.reduce((sum, error) => sum + error, 0)).toBeLessThanOrEqual(2);
  }
});

it.each([
  { limits: { maxSamples: 3999 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20000 }, error: "work limit" },
  { limits: { maxInputBytes: 100 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 100 }, error: "Output byte limit" }
])("preserves files when the bend exceeds $error", async ({ limits, error }) => {
  const result = await run(Buffer.from(reference.cases[0]!.input, "base64"), limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("preserves files when cancelled", async () => {
  const reason = new Error("cancel bend");
  await expect(run(Buffer.from(reference.cases[0]!.input, "base64"), {}, AbortSignal.abort(reason)))
    .rejects.toThrow(reason);
});

it("cancels during spectral processing before replacing the destination", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel bend transform");
  const atan2 = Math.atan2;
  let calls = 0;
  vi.spyOn(Math, "atan2").mockImplementation((y, x) => {
    if (++calls === 200) controller.abort(reason);
    return atan2(y, x);
  });
  await expect(run(Buffer.from(reference.cases[0]!.input, "base64"), {}, controller.signal))
    .rejects.toThrow(reason);
  expect(calls).toBeLessThanOrEqual(258);
});

it.each(["samples", "work"])("admits bend scratch storage before allocation under a tiny %s limit", (limit) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
  const reserve = vi.fn(() => () => {});
  const memory = new AudioMemory({ reserve });
  expect(() => bendAudio(pcm, ["0,100,.2"], (samples) => {
    if (limit === "samples" && samples > 1) throw new Error("sample limit");
  }, (work) => {
    if (limit === "work" && work > 1) throw new Error("work limit");
  }, memory)).toThrow(`${limit === "samples" ? "sample" : "work"} limit`);
  expect(reserve).not.toHaveBeenCalled();
  expect(pcm.channels[0]).toEqual(Float64Array.of(.25));
});
