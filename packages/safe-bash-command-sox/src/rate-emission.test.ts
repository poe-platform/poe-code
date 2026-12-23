import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSoxCommand, type SoxLimits } from "./index.js";

const chorus = ["chorus", ".7", ".8", "25", ".3", ".8", "2", "-s"];
const raw = ["-t", "raw", "-e", "signed-integer", "-b", "32", "-L"];

async function run(input: Uint8Array, effects: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.raw", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args: ["-D", "/in.wav", ...raw, "/out.raw", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  });
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const bytes = Buffer.from(await readFuseFile(fs, "/out.raw"));
  if (result.exitCode) expect(bytes).toEqual(Buffer.from(previous));
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

function tone(channels: number) {
  return encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, (_, channel) =>
    Float64Array.from({ length: 513 }, (_, frame) =>
      Math.round((.12 * Math.sin(2 * Math.PI * (440 + channel * 110) * frame / 8000)
        + (frame === 10 ? .1 : 0)) * 2 ** 31) / 2 ** 31))
  }, { bitsPerSample: 32 });
}

async function split(input: Uint8Array, rate: string[], effects: string[], channels: number, sampleRate: number) {
  const intermediate = await run(input, ["rate", ...rate]);
  expect(intermediate.exitCode, intermediate.stderr).toBe(0);
  const wav = encodeWav({ sampleRate, channels: Array.from({ length: channels }, (_, channel) =>
    Float64Array.from({ length: intermediate.bytes.length / (4 * channels) }, (_, frame) =>
      intermediate.bytes.readInt32LE((frame * channels + channel) * 4) / 2 ** 31))
  }, { bitsPerSample: 32 });
  const result = await run(wav, effects);
  expect(result.exitCode, result.stderr).toBe(0);
  return result.bytes;
}

// SoX 14.4.2 recordings: authored 513-frame PCM32 tones with a frame-10 impulse.
it.each([1, 2])("emits PCM32 before chorus for %i channels", async channels => {
  const input = tone(channels);
  const result = await run(input, ["rate", "4000", ...chorus]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.bytes).toEqual(await split(input, ["4000"], chorus, channels, 4000));
  expect(result.bytes).toHaveLength(365 * channels * 4);
  // Native sample 193 isolates this boundary; standalone resampler coefficients
  // can still differ by a few PCM32 units, so compare full chains to our own split.
  if (channels === 2) expect(result.bytes.readInt32LE(193 * 4)).toBe(87212032);
});

it.each([
  ["-q", "11025"], ["-l", "4000"], ["-m", "4000"], ["-h", "4000"], ["-v", "4000"],
  ["-M", "4000"], ["-I", "11025"]
])("rounds only the final rate emission before gain (%j)", async (...rate) => {
  const input = tone(2);
  const effects = ["gain", "6"];
  const result = await run(input, ["rate", ...rate, ...effects]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes).toEqual(await split(input, rate, effects, 2, Number(rate.at(-1))));
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("preserves the destination on $error", async ({ limits, error }) => {
  const result = await run(tone(2), ["rate", "4000", ...chorus], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it.each([["gain", "6"], ["remix", "1v2", "2v2"]])(
  "preserves quiet PCM32 samples before %j", async (...effects) => {
    const samples = [1, -1, 3, -3, 7, -7, 19, -19];
    const input = encodeWav({ sampleRate: 8000, channels: [0, 1].map(channel =>
      Float64Array.from({ length: 65 }, (_, frame) => samples[(frame + channel * 3) % 8]! / 2 ** 31))
    }, { bitsPerSample: 32 });
    const result = await run(input, ["rate", "4000", ...effects]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.bytes).toEqual(await split(input, ["4000"], effects, 2, 4000));
    // Recorded native gain/remix output; both amplify these small integers by two.
    expect(createHash("sha256").update(result.bytes).digest("hex")).toBe(
      "4d360735b4fda6f5c008d14dde3d715251645020481fe0b90af73bb215cfaac1");
  }
);
