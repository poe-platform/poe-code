import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";

const stereo = [
  [0.25, 0.5],
  [-0.5, -0.25]
];

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8,
    channels: stereo.map((channel) => Float64Array.from(channel))
  });
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "out.wav", ...args],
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

// SoX 14.4.2 delay.c: omitted channels start at zero; drain through the largest delay.
// effects_i.c lsx_parseposition: '+' uses the previous position, '-' the input end.
it.each([
  {
    args: ["delay", "1s"],
    expected: [
      [0, 0.25, 0.5],
      [-0.5, -0.25, 0]
    ]
  },
  { args: ["delay", "0"], expected: stereo },
  { args: ["delay", "-3s"], expected: stereo },
  { args: ["delay"], expected: stereo },
  {
    args: ["delay", "2s", "1s"],
    expected: [
      [0, 0, 0.25, 0.5],
      [0, -0.5, -0.25, 0]
    ]
  },
  {
    args: ["delay", "4s"],
    expected: [
      [0, 0, 0, 0, 0.25, 0.5],
      [-0.5, -0.25, 0, 0, 0, 0]
    ]
  },
  {
    args: ["delay", "0.125", "0.25"],
    expected: [
      [0, 0.25, 0.5, 0],
      [0, 0, -0.5, -0.25]
    ]
  },
  {
    args: ["delay", "1s", "+1s"],
    expected: [
      [0, 0.25, 0.5, 0],
      [0, 0, -0.5, -0.25]
    ]
  },
  {
    args: ["delay", "-1s", "=0s"],
    expected: [
      [0, 0.25, 0.5],
      [-0.5, -0.25, 0]
    ]
  },
  {
    args: ["trim", "0", "1s", "delay", "-0s"],
    expected: [
      [0, 0.25],
      [-0.5, 0]
    ]
  },
  {
    args: ["delay", "1s", "reverse"],
    expected: [
      [0.5, 0.25, 0],
      [0, -0.25, -0.5]
    ]
  },
  {
    args: ["reverse"],
    expected: [
      [0.5, 0.25],
      [-0.25, -0.5]
    ]
  }
])("places channels exactly for $args", async ({ args, expected }) => {
  const result = await run(args);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8);
  expect(pcm.channels.map((channel) => Array.from(channel))).toEqual(expected);
});

it.each([16, 24, 32] as const)("retains all PCM%i bits across three channels", (bitsPerSample) => {
  const unit = 2 ** (1 - bitsPerSample);
  const input = encodeWav(
    {
      sampleRate: 8,
      channels: [
        Float64Array.of(unit, 3 * unit),
        Float64Array.of(-unit, -3 * unit),
        Float64Array.of(5 * unit, 7 * unit)
      ]
    },
    { bitsPerSample }
  );
  const result = processAudio([input], ["delay", "1s", "2s"], {}, { maxSamples: 12 });
  expect(decodePcm(result.outputs[0]!).channels.map((channel) => Array.from(channel))).toEqual([
    [0, unit, 3 * unit, 0],
    [0, 0, -unit, -3 * unit],
    [5 * unit, 7 * unit, 0, 0]
  ]);
});

it.each([
  ["delay", "1s", "2s", "3s"],
  ["delay", "NaN"],
  ["delay", "Infinity"],
  ["delay", "9007199254740992s"],
  ["delay", "1.5s"],
  ["delay", "bogus"]
])("rejects invalid positions without replacing output: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("delay");
});

it.each([
  { limits: { maxSamples: 5 }, error: "sample limit" },
  { limits: { maxWorkSamples: 20 }, error: "work limit" },
  { limits: { maxOutputBytes: 55 }, error: "Output byte limit" }
])("rejects $error before allocating delayed samples", ({ limits, error }) => {
  const input = encodeWav({
    sampleRate: 8,
    channels: stereo.map((channel) => Float64Array.from(channel))
  });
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
  try {
    expect(() =>
      processAudio([input], ["delay", "1s"], {}, { maxSamples: 100, ...limits })
    ).toThrow(error);
    expect(allocations).not.toContain(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("accepts exact interleaved sample and output byte bounds", async () => {
  const result = await run(["delay", "1s"], { maxSamples: 6, maxOutputBytes: 56 });
  expect(result.exitCode).toBe(0);
  expect(result.bytes).toHaveLength(56);
});

it("charges successive delay expansions cumulatively", () => {
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.5)] });
  expect(() =>
    processAudio(
      [input],
      ["delay", "8s", "delay", "8s"],
      {},
      {
        maxSamples: 17,
        maxWorkSamples: 40
      }
    )
  ).toThrow("Audio work limit exceeded");
  const result = processAudio([input], ["delay", "8s", "delay", "8s"], {}, { maxSamples: 17 });
  expect(Array.from(decodePcm(result.outputs[0]!).channels[0]!)).toEqual([
    ...new Array(16).fill(0),
    0.5
  ]);
});

it.each([{ maxSamples: 5 }, { maxOutputBytes: 55 }, { maxWorkSamples: 20 }])(
  "preserves existing output when a delay quota is exceeded: %j",
  async (limits) => {
    const result = await run(["delay", "1s"], limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);
