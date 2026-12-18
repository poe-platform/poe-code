import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(channels: number[][], args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(
    fs,
    "/in.wav",
    encodeWav(
      {
        sampleRate: 8,
        channels: channels.map((channel) => Float64Array.from(channel))
      },
      { bitsPerSample: 16 }
    )
  );
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", ...args],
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
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

for (const mode of ["effect", "output"] as const) {
  const args = (count: number) =>
    mode === "effect" ? ["out.wav", "channels", String(count)] : ["-c", String(count), "out.wav"];
  // SoX 14.4.2 remix.c channels_start: interleaved averages or cyclic copies.
  it.each([
    { name: "4 to 2", input: [[0.125], [0.25], [0.375], [0.5]], expected: [[0.25], [0.375]] },
    {
      name: "2 to 4",
      input: [
        [0.25, 0.5],
        [-0.5, -0.25]
      ],
      expected: [
        [0.25, 0.5],
        [-0.5, -0.25],
        [0.25, 0.5],
        [-0.5, -0.25]
      ]
    },
    { name: "3 to 2", input: [[0.125], [0.25], [0.375]], expected: [[0.25], [0.25]] },
    { name: "mono to stereo", input: [[0.25]], expected: [[0.25], [0.25]] },
    { name: "stereo to mono", input: [[0.25], [0.5]], expected: [[0.375]] },
    { name: "equal counts", input: [[0.25], [-0.5]], expected: [[0.25], [-0.5]] }
  ])(`${mode}: $name`, async ({ input, expected }) => {
    const result = await run(input, args(expected.length));
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const pcm = decodePcm(result.bytes);
    expect(pcm.channels).toHaveLength(expected.length);
    pcm.channels.forEach((channel, index) => {
      expect(channel).toHaveLength(expected[index]!.length);
      channel.forEach((sample, frame) => {
        expect(Math.abs(sample - expected[index]![frame]!)).toBeLessThanOrEqual(1 / 32768);
      });
    });
  });

  it.each([
    { count: 4, limits: { maxSamples: 3 }, error: "sample limit" },
    { count: 65, limits: {}, error: "limit" },
    // Input decode, combine, clipping and chain admission fit; 2*64 multiplies do not.
    { count: 64, limits: { maxWorkSamples: 150 }, error: "work limit" }
  ])(`${mode}: rejects $error before replacing output`, async ({ count, limits, error }) => {
    const result = await run([[0.25], [0.5]], args(count), limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error);
  });
}

it("retains explicit remix coefficients", async () => {
  const result = await run([[0.25], [0.5]], ["out.wav", "remix", "1v0.5,2v0.25", "2"]);
  expect(result.exitCode).toBe(0);
  expect(decodePcm(result.bytes).channels.map((channel) => Array.from(channel))).toEqual([
    [0.25],
    [0.5]
  ]);
});
