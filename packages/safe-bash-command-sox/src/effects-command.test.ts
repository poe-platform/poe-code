import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(effects: string[], limits: Partial<SoxLimits> = {}, output = "out.wav") {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const source = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800).fill(0.25)] });
  await writeFuseFile(fs, "/in.wav", source);
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out.wav", previous);
  const stdout: Uint8Array[] = [],
    stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", output, ...effects],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: {
      write: async (bytes: Uint8Array) => {
        stdout.push(bytes.slice());
      }
    },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(source);
  const bytes = await readFuseFile(fs, "/out.wav");
  if (result.exitCode || output === "-") expect(bytes).toEqual(previous);
  return {
    ...result,
    bytes: output === "-" ? Buffer.concat(stdout) : bytes,
    stdout: Buffer.concat(stdout),
    stderr: Buffer.concat(stderr).toString()
  };
}

it("runs a numeric gain and filter chain through the command entry point", async () => {
  const result = await run([
    "gain",
    "-6.020599913279624",
    "lowpass",
    "1000",
    "trim",
    "100s",
    "100s"
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toBe("");
  const channel = decodePcm(result.bytes).channels[0]!;
  expect(channel).toHaveLength(100);
  expect(channel[50]).toBeCloseTo(0.125, 4);
});

it("treats rate -h as an effect quality option and writes WAV to stdout", async () => {
  const result = await run(["rate", "-h", "4000"], {}, "-");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(4000);
  expect(pcm.channels[0]).toHaveLength(400);
});

it.each([
  ["equalizer", "4000", "1q", "6"],
  ["lowpass", "1000", "0q"],
  ["tempo", "0"],
  ["pitch", "Infinity"],
  ["silence", "-1", "0.1", "1%"],
  ["reverb", "101"],
  ["compand", "-1,0", "-80,-80,0,0"],
  ["gain", "Infinity"],
  ["remix", "2v0.5"],
  ["trim", "4s", "=2s"],
  ["rate", "-invalid", "4000"]
])("rejects invalid parameters without replacing output: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toMatch(/^sox: /);
});

it.each([
  { effects: ["tempo", "0.1"], limits: { maxSamples: 1000 } },
  { effects: ["reverb"], limits: { maxSamples: 1000 } },
  { effects: ["compand", "0,0", "-80,-80,0,0", "0", "0", "1000"], limits: { maxSamples: 1000 } },
  { effects: ["silence", "1", "1000", "1%"], limits: { maxSamples: 1000 } },
  ...["equalizer", "tempo", "pitch", "reverb", "compand", "rate"].map((effect) => ({
    effects:
      effect === "equalizer"
        ? [effect, "1000", "1q", "6"]
        : effect === "tempo"
          ? [effect, "0.5"]
          : effect === "pitch"
            ? [effect, "1200"]
            : effect === "compand"
              ? [effect, "0,0", "-80,-80,0,0"]
              : effect === "rate"
                ? [effect, "-h", "4000"]
                : [effect],
    limits: { maxWorkSamples: 2000 }
  }))
])("enforces effect resource limits: $effects", async ({ effects, limits }) => {
  const result = await run(effects, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("limit exceeded");
});

it("runs synthesis and channel statistics through the command without stdout output", async () => {
  const result = await run(["synth", "0.01", "sine", "200:1000", "stats"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("Min level");
  expect(result.stderr).toContain("RMS Pk dB");
  expect(result.stderr).toContain("Bit-depth");
  expect(decodePcm(result.bytes).channels[0]).toHaveLength(80);
});

it.each([
  ["synth", "0.01", "sine", "100:5000"],
  ["synth", "0.01", "sine", "0/1000"],
  ["synth", "0.01", "noise", "100:1000"],
  ["synth", "0.01", "square", "1000", "101"],
  ["synth", "0.01", "sine", "1000", "0", "-1"],
  ["synth", "sine", "100:1000"],
  ["stat", "-s", "0"],
  ["stats", "-w", "0"],
  ["stats", "-b", "33"],
  ["stats", "-x", "1.5"],
  ["stats", "-s", "100"]
])("rejects invalid analysis or synthesis without replacing output: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toMatch(/^sox: /);
});

it.each([["synth", "0.1", "pinknoise"], ["stat"], ["stats"]])(
  "charges analysis and synthesis work: %j",
  async (...effects) => {
    const result = await run(effects, { maxWorkSamples: 2000 });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toHaveLength(0);
    expect(result.stderr).toContain("work limit exceeded");
  }
);

// SoX 14.4.2 src/fade.c fade_gain: gains at 0, 1/4, 1/2, 3/4 and 1.
// Logarithmic fades span -100 dB to 0 dB; the default shape is logarithmic.
it.each([
  { shape: "t", gains: [0, 0.25, 0.5, 0.75, 1] },
  { shape: "l", gains: [0.00001, 0.000177827941, 0.00316227766, 0.056234132519, 1] },
  { shape: "p", gains: [0, 0.4375, 0.75, 0.9375, 1] },
  { shape: "q", gains: [0, 0.382683432365, 0.707106781187, 0.923879532511, 1] },
  { shape: "h", gains: [0, 0.146446609407, 0.5, 0.853553390593, 1] },
  { shape: "", gains: [0.00001, 0.000177827941, 0.00316227766, 0.056234132519, 1] }
])("matches SoX fade gains for shape '$shape'", async ({ shape, gains }) => {
  const result = await run(["fade", ...(shape ? [shape] : []), "4s", "12s", "4s"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  const channel = pcm.channels[0]!;
  expect(channel).toHaveLength(12);
  for (let index = 0; index <= 4; index++)
    expect(channel[index]).toBeCloseTo(0.25 * gains[index]!, 4);
  expect(channel[7]).toBeCloseTo(0.25, 4);
  for (let index = 8; index < 12; index++)
    expect(channel[index]).toBeCloseTo(0.25 * gains[12 - index]!, 4);
});
