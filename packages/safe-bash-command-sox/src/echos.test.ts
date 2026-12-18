import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { echosAudio } from "./echos.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(
    { sampleRate: 1000, channels: [Float64Array.of(0.25)] },
    { bitsPerSample: 16 }
  );
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// Exact power-of-two vector derived from SoX 14.4.2 echos.c:169–245.
it.each([
  ["trim", "0", "1s", "echos", "1", "1", "1", ".5"],
  ["echos", "1", "1", "1", ".5"]
])("renders the exact one-sample echo: %j", async (...args) => {
  const result = await run(args, { maxSamples: 2, maxOutputBytes: 52 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({
    sampleRate: 1000,
    channels: [Float64Array.of(0.25, 0.125)]
  });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "1s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 1000, channels: [Float64Array.of(0.25)] });
});

it.each([
  { limits: { maxSamples: 2 }, error: "sample limit" },
  { limits: { maxWorkSamples: 15 }, error: "work limit" },
  { limits: { maxOutputBytes: 55 }, error: "Output byte limit" }
])("rejects $error before allocating the echo and preserves files", async ({ limits, error }) => {
  const allocations: number[] = [];
  vi.stubGlobal(
    "Float64Array",
    new Proxy(Float64Array, {
      construct(target, args) {
        if (typeof args[0] === "number") allocations.push(args[0]);
        return Reflect.construct(target, args);
      }
    })
  );
  const result = await run(["trim", "0", "1s", "echos", "1", "1", "2", ".5"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(allocations).not.toContain(2); // delay state
  expect(allocations).not.toContain(3); // output including drain
});

it.each([
  [],
  ["1", "1", "0", ".5"],
  ["1", "1", "1", "NaN"],
  ["2", "1", "1", ".5"],
  ["1", "-1", "1", ".5"],
  ["1", "1", "1", "2"]
])("rejects invalid echos parameters: %j", async (...args) => {
  const result = await run(["trim", "0", "1s", "echos", ...args]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("echos");
});

it("charges delay setup and drain even for a single input frame", async () => {
  const result = await run(["echos", "1", "1", "20", ".5"], { maxSamples: 21, maxWorkSamples: 40 });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("work limit");
});

it("checks cancellation during echo drain before producing output", () => {
  const pcm = { sampleRate: 1000, channels: [Float64Array.of(0.25)] };
  const controller = new AbortController();
  const check = vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (check.mock.calls.length === 3) controller.abort(new Error("cancelled drain"));
    if (controller.signal.aborted) throw controller.signal.reason;
  });
  expect(() =>
    echosAudio(
      pcm,
      ["1", "1", "1024", ".5"],
      () => {},
      () => {},
      controller.signal
    )
  ).toThrow("cancelled drain");
});

it.each([
  { args: ["0", "1", "1", "1"], expected: [0, 0.25] },
  { args: ["1", "0", "1", ".5"], expected: [0, 0] },
  { args: ["1", "1", "1.9", "0"], expected: [0.25, 0] },
  { args: ["1", "4", "1", ".5"], expected: [1 - 2 ** -23, 0.5] },
  { args: ["1", "1", "1", ".5", "3", ".25"], expected: [0.25, 0.125, 0, 0.125, 0] }
])(
  "preserves upstream gains, clipping, and tap update order: $args",
  async ({ args, expected }) => {
    const result = await run(["echos", ...args]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(decodePcm(result.bytes).channels).toEqual([Float64Array.from(expected)]);
    if (args[1] === "4") expect(result.stderr).toContain("echos clipped 1 samples");
  }
);
