import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const band = "0,0 -60,-60,0,0 -6.020599913279624";
async function run(args: string[], limits: Partial<SoxLimits> = {}, samples = [.25, .5, -.25, -.5]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples)] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Derived from SoX 14.4.2 mcompand.c and compandt.c: single band, identity
// transfer, no crossover/lookahead. This does not establish full effect parity.
it.each([["trim", "0", "4s", "mcompand", band], ["mcompand", band]])(
  "halves the exact PCM fixture: %j", async (...args) => {
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodePcm(result.bytes)).toEqual({
      sampleRate: 8000, channels: [Float64Array.of(.125, .25, -.125, -.25)]
    });
  }
);
it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "4s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)]
  });
});
it.each([
  { limits: { maxSamples: 3 }, error: "sample limit" },
  { limits: { maxSamples: 8 }, error: "sample limit" },
  { limits: { maxWorkSamples: 40 }, error: "work limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("rejects $limits before allocating state or changing files", async ({ limits, error }) => {
  const allocations = vi.fn();
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      allocations(...args);
      return Reflect.construct(target, args);
    }
  }));
  const result = await run(["trim", "0", "4s", "mcompand", band], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toHaveBeenCalledWith(1);
  expect(encodeWav).not.toHaveBeenCalled();
});
it.each([{ maxSamples: 32 }, { maxWorkSamples: 48 }])(
  "admits quoted band setup before splitting for one frame: %j", async (limits) => {
    const curve = "0,0 -60,-60,-50,-50,-40,-40,-30,-30,-20,-20,-10,-10,0,0";
    const split = vi.spyOn(String.prototype, "split");
    const result = await run(["mcompand", curve], limits, [.25]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
    expect(split.mock.contexts).not.toContain(curve);
    expect(encodeWav).not.toHaveBeenCalled();
  }
);
it("accepts the exact output byte boundary and a following effect", async () => {
  const result = await run(["mcompand", band, "trim", "1s", "2s"], { maxOutputBytes: 60 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels).toEqual([Float64Array.of(.25, -.125)]);
});
it.each([
  [], [band, "1000", band], ["0,0"], [band + " 0 .1"],
  [band + " 0 0 extra"]
])("rejects unsupported bands or malformed parameters: %j", async (...args) => {
  const result = await run(["trim", "0", "4s", "mcompand", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("mcompand");
  expect(encodeWav).not.toHaveBeenCalled();
});
it("accepts spaces, tabs, and an explicit zero delay", async () => {
  const result = await run(["mcompand", " \t0,0  -60,-60,0,0\t-6.020599913279624 0 0 \t"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes).channels).toEqual([Float64Array.of(.125, .25, -.125, -.25)]);
});
it("checks cancellation between bounded processing blocks", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(2049)] }, { bitsPerSample: 16 });
  const signal = new AbortController().signal;
  const reason = new Error("cancel mcompand");
  // Allow admission to finish, then abort at the second processing block.
  let processing = false;
  let checks = 0;
  const original = Float64Array;
  vi.stubGlobal("Float64Array", new Proxy(original, {
    construct(target, args) {
      if (args[0] === 1) processing = true;
      return Reflect.construct(target, args);
    }
  }));
  vi.spyOn(signal, "throwIfAborted").mockImplementation(() => {
    if (processing && ++checks === 2) throw reason;
  });
  expect(() => processAudio([input], ["mcompand", band], { bits: 32 },
    { maxSamples: 10000 }, [], { signal })).toThrow(reason);
});
