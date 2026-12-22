import { allMediaAsts } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./flac-precision-reference.json" with { type: "json" };

async function convert(fixture: typeof reference.cases[number], type: string, flags: string[] = [], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.hex, "hex");
  await writeFuseFile(fs, "/in.flac", input);
  await writeFuseFile(fs, `/out.${type}`, new TextEncoder().encode("sentinel"));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args: ["-D", "/in.flac", ...flags, `/out.${type}`], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(await readFuseFile(fs, "/in.flac")).toEqual(new Uint8Array(input));
  return { ...result, stderr: Buffer.concat(stderr).toString(), output: await readFuseFile(fs, `/out.${type}`) };
}

it.each(reference.cases.flatMap(fixture => ["wav", "flac"].map(type => ({ fixture, type }))))(
  "inherits $fixture.bits-bit FLAC precision in $type output and preserves every recorded sample",
  async ({ fixture, type }) => {
    const result = await convert(fixture, type);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const track = allMediaAsts().find(format => format.id === type)!.parse(result.output).tracks[0]!;
    expect(track.codecDescriptions[0]).toMatchObject({ bitsPerSample: fixture.bits, sampleRate: 8000, channels: 1 });
    const expected = Buffer.from(fixture.pcm24Hex, "hex");
    expect(Array.from(track.decodedAudio!.channelData[0]!, sample => sample * 2 ** 23))
      .toEqual(Array.from({ length: expected.length / 3 }, (_, i) => expected.readIntLE(i * 3, 3)));
  }
);

it.each(["wav", "flac"].flatMap(type => [16, 24].map(bits => ({ type, bits }))))(
  "honors an explicit $bits-bit override for $type output",
  async ({ type, bits }) => {
    const fixture = reference.cases[0]!;
    const result = await convert(fixture, type, ["-b", String(bits)]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const track = allMediaAsts().find(format => format.id === type)!.parse(result.output).tracks[0]!;
    expect(track.codecDescriptions[0]!.bitsPerSample).toBe(bits);
    if (bits === 24) {
      const expected = Buffer.from(fixture.pcm24Hex, "hex");
      expect(Array.from(track.decodedAudio!.channelData[0]!, sample => sample * 2 ** 23))
        .toEqual(Array.from({ length: expected.length / 3 }, (_, i) => expected.readIntLE(i * 3, 3)));
    }
  }
);

it.each([
  { limits: { maxInputBytes: reference.cases[0]!.hex.length / 2 - 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 3071 }, error: "Output byte limit exceeded" },
  { limits: { maxSamples: 1023 }, error: "Audio sample limit exceeded" },
  { limits: { maxWorkSamples: 1023 }, error: "Audio work limit exceeded" }
])("preserves the destination on $error", async ({ limits, error }) => {
  const result = await convert(reference.cases[0]!, "wav", [], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(new TextDecoder().decode(result.output)).toBe("sentinel");
});
