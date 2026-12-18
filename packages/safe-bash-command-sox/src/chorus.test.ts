import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function run(args: string[], limits: Partial<SoxLimits> = {},
  channels = [Float64Array.of(.25)], signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 1000, channels }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  let result;
  try {
    result = await createSoxCommand({ limits }).execute({
      args: ["in.wav", "-b", "32", "out.wav", ...args],
      cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
  } catch (error) {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  }
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const bytes = await readFuseFile(fs, "/out.wav");
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Exact vector derived from SoX 14.4.2 chorus.c:132–317, not a native recording.
it.each([
  ["trim", "0", "1s", "chorus", ".5", ".5", "20", "0", "1", "0", "-s"],
  ["chorus", ".5", ".5", "20", "0", "1", "0", "-s"]
])("renders the exact chorus fixture including its drain: %j", async (...args) => {
  const result = await run(args, { maxSamples: 42, maxOutputBytes: 128 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 1000, channels: [Float64Array.from([.0625, ...Array(20).fill(0)])]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "1s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 1000, channels: [Float64Array.of(.25)] });
});

it.each([
  { limits: { maxSamples: 41 }, error: "sample limit" },
  { limits: { maxWorkSamples: 40 }, error: "work limit" },
  { limits: { maxOutputBytes: 127 }, error: "Output byte limit" }
])("rejects $error before allocating delay/output and preserves files", async ({ limits, error }) => {
  const allocations: number[] = [];
  for (const type of ["Float32Array", "Float64Array"] as const) {
    vi.stubGlobal(type, new Proxy(globalThis[type], {
      construct(target, args) {
        if (typeof args[0] === "number") allocations.push(args[0]);
        return Reflect.construct(target, args);
      }
    }));
  }
  const result = await run(["trim", "0", "1s", "chorus", ".5", ".5", "20", "0", "1", "0", "-s"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toContain(20);
  expect(allocations).not.toContain(21);
});

// With zero depth, upstream sine looks back one whole ring and triangle
// looks back delay - 1 samples. These are source-derived exact wet vectors.
it.each(["-s", "-t"])("keeps %s delay history independent per channel", async (shape) => {
  const result = await run(["chorus", ".5", ".5", "20", ".5", "1", "0", shape], {},
    [Float64Array.of(.25), Float64Array.of(-.5)]);
  expect(result.exitCode, result.stderr).toBe(0);
  const expected = [.25, -.5].map((input) => {
    const channel = new Float64Array(21);
    channel[0] = input / 4;
    channel[shape === "-s" ? 20 : 19] = input / 4;
    return channel;
  });
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 1000, channels: expected });
});

it("sums voices and drains the longest ring", async () => {
  const result = await run(["chorus", ".5", ".5", "20", ".5", "1", "0", "-s",
    "30", ".5", "1", "0", "-t"]);
  const expected = new Float64Array(31);
  expected[0] = expected[29] = expected[30] = .0625;
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels).toEqual([expected]);
});

it("clips and reports 24-bit saturation", async () => {
  const result = await run(["chorus", "1", "8", "20", "0", "1", "0", "-s"]);
  const expected = new Float64Array(21);
  expected[0] = 1 - 2 ** -23;
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("chorus clipped 1 samples");
  expect(decodePcm(result.bytes).channels).toEqual([expected]);
});

it.each([
  [], [".5", ".5", "20", "0", "1", "0"],
  ["2", ".5", "20", "0", "1", "0", "-s"],
  [".5", "-1", "20", "0", "1", "0", "-s"],
  [".5", "1e39", "20", "0", "1", "0", "-s"],
  [".5", ".5", "19", "0", "1", "0", "-s"],
  [".5", ".5", "101", "0", "1", "0", "-s"],
  [".5", ".5", "20", "2", "1", "0", "-s"],
  [".5", ".5", "20", "0", "0", "0", "-s"],
  [".5", ".5", "20", "0", "6", "0", "-s"],
  [".5", ".5", "20", "0", "1", "11", "-s"],
  [".5", ".5", "20", "0", "1", "NaN", "-s"],
  [".5", ".5", "20", "0", "1", "0", "-x"],
  [".5", ".5", ...Array(8).fill(["20", "0", "1", "0", "-s"]).flat()]
])("rejects invalid chorus parameters: %j", async (...args) => {
  const result = await run(["chorus", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("chorus");
});

it("charges every voice over the complete drain", async () => {
  const limits = { maxWorkSamples: 300 };
  const voice = ["20", "0", "1", "0", "-s"];
  const single = await run(["chorus", ".5", ".5", ...voice], limits);
  expect(single.exitCode, single.stderr).toBe(0);
  const multiple = await run(["chorus", ".5", ".5", ...voice, ...voice], limits);
  expect(multiple.exitCode).toBe(1);
  expect(multiple.stderr).toContain("work limit");
});

it("cancels between bounded processing blocks without mutating files", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel chorus processing");
  const sin = Math.sin;
  let calls = 0;
  vi.spyOn(Math, "sin").mockImplementation((value) => {
    if (++calls === 1) controller.abort(reason);
    return sin(value);
  });
  await expect(run(["chorus", ".5", ".5", "20", "0", "1", "0", "-s"], {},
    [new Float64Array(1025)], controller.signal)).rejects.toBe(reason);
  expect(calls).toBe(1024);
});
