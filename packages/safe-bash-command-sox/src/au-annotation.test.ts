import { encodeWav, decodePcm } from "@poe-code/audio-ast";
import { auAst, wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished, vi } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";

const mono = [0, 0, 8000, 0, 0, 0, 0, 0];
const stereo = [0, 0, -8000, 0, 0, 0, 0, 0];
const previous = Uint8Array.of(1, 2, 3);

async function run(input: Uint8Array, type: string, effects: string[] = [],
  limits: Partial<SoxLimits> = {}, denyBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.wav", input);
  await writeFuseFile(fs, "/output", previous);
  const releases: ReturnType<typeof vi.fn>[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args: ["-D", "-R", "input.wav", "-t", type, "output", ...effects],
    cwd: "/", env: {}, fs, stdin: (async function* () {})(),
    signal: new AbortController().signal,
    stdout: { write: async () => { throw new Error("Unexpected stdout"); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve: (bytes: number) => {
      if (bytes === denyBytes) throw new Error("shared memory exhausted");
      const release = vi.fn(); releases.push(release); return release;
    } }
  } satisfies CommandContext);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
  const output = Buffer.from(await readFuseFile(fs, "/output"));
  if (result.exitCode) expect(new Uint8Array(output)).toEqual(previous);
  return { ...result, output, stderr: Buffer.concat(stderr).toString() };
}

function wav(channels: number[][]) {
  return encodeWav({ sampleRate: 8000, channels: channels.map(channel =>
    Float64Array.from(channel, sample => sample / 32768)) }, { bitsPerSample: 16 });
}

// SoX 14.4.2 -D -R: mono/stereo copy, trim and gain all add this annotation.
// Native gain -6 maps +8000/-8000 to +4009/-4009 in PCM16.
it.each([1, 2].flatMap(channels => [
  { channels, effects: [], expected: [mono, stereo].slice(0, channels) },
  { channels, effects: ["trim", "1s", "4s"], expected: [mono, stereo].slice(0, channels).map(c => c.slice(1, 5)) },
  { channels, effects: ["gain", "-6"], expected: [mono, stereo].slice(0, channels).map(c => c.map(s => Math.sign(s) * 4009)) }
]).flatMap(fixture => ["au", "snd", "wav"].map(type => ({ ...fixture, type }))))(
  "preserves native $channels-channel $type output for $effects", async ({ channels, effects, expected, type }) => {
    const result = await run(wav([mono, stereo].slice(0, channels)), type, effects);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    if (type === "wav") {
      expect(decodePcm(result.output).channels.map(c => Array.from(c, sample => sample * 32768))).toEqual(expected);
      expect(result.output.includes(Buffer.from("Processed by SoX"))).toBe(false);
    } else {
      const offset = result.output.readUInt32BE(4);
      expect(result.output.toString("ascii", 0, 4)).toBe(".snd");
      expect(result.output.subarray(24, offset).toString().replace(/\0+$/, "")).toBe("Processed by SoX");
      expect(result.output.readUInt32BE(8)).toBe(expected[0]!.length * channels * 2);
      expect(result.output.length).toBe(offset + result.output.readUInt32BE(8));
      expect(result.output.readUInt32BE(12)).toBe(3);
      expect(result.output.readUInt32BE(16)).toBe(8000);
      expect(result.output.readUInt32BE(20)).toBe(channels);
      const payload = result.output.subarray(offset);
      expect(Array.from({ length: payload.length / 2 }, (_, i) => payload.readInt16BE(i * 2)))
        .toEqual(expected[0]!.flatMap((_, frame) => expected.map(channel => channel[frame])));
    }
  }
);

it("includes the annotation in output admission and shared memory accounting", async () => {
  const input = wav([mono]);
  const effects = ["trim", "1s", "4s"];
  const accepted = await run(input, "au", effects);
  expect(accepted.exitCode).toBe(0);
  const size = accepted.output.length;
  expect(await run(input, "au", effects, { maxOutputBytes: size })).toMatchObject({ exitCode: 0, output: accepted.output });
  expect(await run(input, "au", effects, { maxOutputBytes: size - 1 }))
    .toMatchObject({ exitCode: 1, stderr: "sox: Output byte limit exceeded\n" });
  expect(await run(input, "au", effects, {}, size))
    .toMatchObject({ exitCode: 1, stderr: "sox: shared memory exhausted\n" });
});

it("preserves existing annotations and leaves generic AU serialization unchanged", async () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { tags: { title: "Recording" } });
  const tagged = await run(input, "au");
  expect(tagged.exitCode).toBe(0);
  expect(tagged.output.subarray(24, tagged.output.readUInt32BE(4)).toString().replace(/\0+$/, ""))
    .toBe("Title=Recording");
  const generic = Buffer.from(auAst().serialize(wavAst().parse(wav([mono]))));
  expect(generic.subarray(24, generic.readUInt32BE(4)).every(byte => byte === 0)).toBe(true);
});
