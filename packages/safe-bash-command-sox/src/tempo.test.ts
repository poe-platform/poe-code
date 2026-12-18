import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";
import { tempoAudio } from "./tempo.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const allocate = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      allocate(...args);
      return Reflect.construct(target, args);
    }
  }));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, allocate, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 tempo.c flush rounds samples_in / factor. Silence remains exactly
// zero; this fixture does not establish waveform alignment or pitch parity.
it.each([
  { args: ["trim", "0", "8s", "tempo", "2"], frames: 4 },
  { args: ["tempo", "2"], frames: 4 },
  { args: ["trim", "0", "8s"], frames: 8 },
  { args: ["tempo", "1"], frames: 8 }
])("preserves the exact tempo/trim contract: $args", async ({ args, frames }) => {
  const result = await run(args, { maxOutputBytes: 44 + 4 * frames });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(frames)] });
});

it.each([
  { limits: { maxSamples: 7 }, error: "sample limit" },
  { limits: { maxSamples: 8 }, error: "sample limit" },
  { limits: { maxWorkSamples: 100 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $error before allocating tempo output or changing files", async ({ limits, error }) => {
  const result = await run(["trim", "0", "8s", "tempo", "2"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.allocate).not.toHaveBeenCalledWith(4);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([[], ["0"], ["NaN"], ["Infinity"], ["-1"], ["2", "9"], ["2", "82", "31"]])(
  "rejects invalid tempo parameters: %j", async (...args) => {
    const result = await run(["tempo", ...args]);
    expect(result.exitCode).toBe(1);
    expect(encodeWav).not.toHaveBeenCalled();
  }
);

it.each([false, true])("cancels during bounded tempo processing (quick=%s)", (quick) => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(2048).fill(.25)] });
  vi.mocked(encodeWav).mockClear();
  const controller = new AbortController();
  const reason = new Error("cancel tempo");
  const fround = Math.fround;
  let calls = 0;
  vi.spyOn(Math, "fround").mockImplementation((value) => {
    // The first segment needs 1680 float operations. Abort inside the next
    // segment's correlation search, then require a bounded response.
    if (++calls === 1800) controller.abort(reason);
    return fround(value);
  });
  expect(() => processAudio([input], ["tempo", ...(quick ? ["-q"] : []), "2"], { bits: 32 },
    { maxSamples: 4096 }, [], { signal: controller.signal })).toThrow(reason);
  expect(calls).toBeLessThan(6000);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["samples", "work"])("admits the tempo window for a one-frame input under a tiny %s budget", (budget) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(0)] };
  const allocate = vi.spyOn(globalThis, "Float64Array");
  expect(() => tempoAudio(pcm, "tempo", ["2"], (frames) => {
    if (budget === "samples" && frames > 1) throw new Error("sample limit");
  }, (work) => {
    if (budget === "work" && work > 1) throw new Error("work limit");
  }, () => {})).toThrow("limit");
  expect(allocate).not.toHaveBeenCalled();
});
