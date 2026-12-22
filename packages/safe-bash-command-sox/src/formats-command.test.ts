import { expect, it, onTestFinished } from "vitest";
import { encodeWav, decodePcm, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], input: Uint8Array, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/output", previous);
  const stderr: Uint8Array[] = [],
    stdout: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      yield input;
    })(),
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
  expect([...(await readFuseFile(fs, "/input"))]).toEqual([...input]);
  const output = await readFuseFile(fs, "/output");
  if (result.exitCode) expect(output).toEqual(previous);
  return {
    ...result,
    output,
    stdout: Buffer.concat(stdout),
    stderr: Buffer.concat(stderr).toString()
  };
}
const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array([0, 0.25, -0.5])] });
// SoX 14.4.2 src/sox.c long_options: these are every unique format-option prefix.
// --b collides with buffer, --c with combine/comment/compression/clobber,
// --e/--en with effects-file/endian, --r with replay-gain/reverse-*, --t with temp.
it.each([
  { names: ["ra", "rat", "rate"], value: "8000" },
  { names: ["ch", "cha", "chan", "chann", "channe", "channel", "channels"], value: "1" },
  { names: ["bi", "bit", "bits"], value: "16" },
  { names: ["enc", "enco", "encod", "encodi", "encodin", "encoding"], value: "signed" },
  { names: ["ty", "typ", "type"], value: "wav" }
].flatMap(({ names, value }) => names.flatMap(name =>
  [[`--${name}`, value], [`--${name}=${value}`]].flatMap(format => [
    { args: ["-D", "-t", "wav", ...format, "input", "-t", "wav", "output"] },
    { args: ["-D", "-t", "wav", "input", "-t", "wav", ...format, "output"] }
  ])
)))("accepts unambiguous format option prefixes: $args", async ({ args }) => {
  const result = await run(args, wav);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toHaveLength(0);
  expect(parseAudio(result.output).streams[0]).toMatchObject({ sampleRate: 8000, channels: 1, bitsPerSample: 16, codec: "pcm" });
  expect([...decodePcm(result.output).channels[0]!]).toEqual([0, 0.25, -0.5]);
});
it("keeps abbreviated input options separate from authored output options", async () => {
  const result = await run([
    "-D", "--ty", "raw", "--ra=8000", "--ch", "1", "--bi=16", "--enc", "signed", "-L", "input",
    "--typ=wav", "--chan=2", "--bit", "32", "--enco=float", "output"
  ], new Uint8Array([0, 0, 0, 32, 0, 192]));
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toHaveLength(0);
  expect(parseAudio(result.output).streams[0]).toMatchObject({ sampleRate: 8000, channels: 2, bitsPerSample: 32, codec: "pcm_float" });
  expect(decodePcm(result.output).channels.map(channel => [...channel])).toEqual([[0, 0.25, -0.5], [0, 0.25, -0.5]]);
});
it.each(["--r", "--b", "--c", "--e", "--en", "--t", "--RAT", "--rates", "--channelss", "--bitsx", "--encodingx", "--typex", "--unknown"].flatMap(option =>
  [[option, "1"], [`${option}=1`]]
))("rejects ambiguous and unknown option names: %j", async (...format) => {
  const result = await run(["input", "-t", "wav", ...format, "output"], wav);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain(`Unknown option ${format[0]}`);
});
it.each(["--ra", "--ch", "--bi", "--enc", "--ty"])("requires a value for %s", async option => {
  const result = await run(["input", "-t", "wav", "output", option], wav);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`Missing ${option}`);
});
it.each(["--ra=", "--ch=", "--bi=", "--ty=", "--rat=8000=16000", "--enc=unknown"])("rejects invalid abbreviated option values: %s", async option => {
  const result = await run(["input", "-t", "wav", option, "output"], wav);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).not.toContain("Unknown option");
});
// SoX 14.4.2 preserves these PCM16 samples for each spelling and option form.
it.each(["wav", "WAV", "WaV"].flatMap(type =>
  [["-t", type], ["--type", type], [`--type=${type}`]].flatMap(format => [
    { args: ["-D", ...format, "input", "-t", "wav", "output"] },
    { args: ["-D", "input", ...format, "output"] }
  ])
))("accepts case-insensitive input and output types: $args", async ({ args }) => {
  const result = await run(args, wav);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toHaveLength(0);
  expect(parseAudio(result.output).streams[0]).toMatchObject({ sampleRate: 8000, channels: 1, bitsPerSample: 16, codec: "pcm" });
  expect([...decodePcm(result.output).channels[0]!]).toEqual([0, 0.25, -0.5]);
});
it("keeps mixed-case types and authored settings scoped to each file", async () => {
  const result = await run([
    "-D", "-t", "RaW", "-r", "8000", "-c", "1", "-b", "16", "-e", "signed", "-L", "input",
    "--type=WaV", "--channels=2", "--bits=32", "--encoding=float", "output"
  ], new Uint8Array([0, 0, 0, 32, 0, 192]));
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toHaveLength(0);
  expect(parseAudio(result.output).streams[0]).toMatchObject({ sampleRate: 8000, channels: 2, bitsPerSample: 32, codec: "pcm_float" });
  expect(decodePcm(result.output).channels.map(channel => [...channel])).toEqual([[0, 0.25, -0.5], [0, 0.25, -0.5]]);
});
it.each(["unknown", "UNKNOWN", "UnKnOwN"].flatMap(type => [
  { args: ["-t", type, "input", "-t", "wav", "output"] },
  { args: ["input", `--type=${type}`, "output"] }
]))("rejects unsupported types regardless of case: $args", async ({ args }) => {
  const result = await run(args, wav);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("Unsupported audio format");
});
// SoX 14.4.2 format options accept long names, = values, and encoding aliases.
it.each([
  ["-t", "raw", "-r", "8000", "-c", "1", "-b", "16", "-e", "signed"],
  ["--type", "raw", "--rate", "8000", "--channels", "1", "--bits", "16", "--encoding", "signed"],
  ["--type=raw", "--rate=8000", "--channels=1", "--bits=16", "--encoding=signed"]
])("accepts raw input format options: %j", async (...format) => {
  const result = await run([...format, "-L", "input", "-t", "wav", "output"], new Uint8Array([0, 0, 0, 32, 0, 192]));
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toHaveLength(0);
  const pcm = decodePcm(result.output);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(1);
  expect([...pcm.channels[0]!]).toEqual([0, 0.25, -0.5]);
});
it.each([
  { encoding: "signed", bits: 16, codec: "pcm" },
  { encoding: "unsigned", bits: 8, codec: "pcm" },
  { encoding: "float", bits: 32, codec: "pcm_float" }
])("applies long output options with $encoding encoding", async ({ encoding, bits, codec }) => {
  const result = await run(["input", "--type=wav", "--rate", "8000", "--channels=2", "--bits", String(bits), "--encoding", encoding, "output"], wav);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toHaveLength(0);
  expect(parseAudio(result.output).streams[0]).toMatchObject({ sampleRate: 8000, channels: 2, bitsPerSample: bits, codec });
  expect(decodePcm(result.output).channels.map(channel => [...channel])).toEqual([[0, 0.25, -0.5], [0, 0.25, -0.5]]);
});
it.each([
  ["--rate"], ["--rate="], ["--channels=65"], ["--bits=0"],
  ["--encoding=unknown"], ["--type=unknown"], ["--rate=8000=16000"]
])("rejects invalid format aliases without replacing output: %j", async (...format) => {
  const result = await run(["input", "-t", "wav", ...format, "output"], wav);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("sox:");
});
it("preserves the sample budget with long output options", async () => {
  const result = await run(["input", "--type=wav", "--channels=2", "output"], wav, { maxSamples: 5 });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("limit");
});
it("converts WAV to raw stdout and raw stdin to WAV", async () => {
  const raw = await run(["input", "-t", "raw", "-B", "-"], wav);
  expect(raw.exitCode).toBe(0);
  expect(raw.stderr).toBe("");
  expect([...raw.stdout]).toEqual([0, 0, 32, 0, 192, 0]);
  const converted = await run(
    ["-t", "raw", "-r", "8000", "-b", "16", "-B", "-", "-t", "wav", "output"],
    raw.stdout
  );
  expect(converted.exitCode).toBe(0);
  expect(converted.stdout).toHaveLength(0);
  expect(converted.stderr).toBe("");
  expect([...decodePcm(converted.output).channels[0]!]).toEqual([0, 0.25, -0.5]);
});
it.each([
  { args: ["input", "-t", "flac", "output"], limits: { maxOutputBytes: 4 } },
  { args: ["input", "-t", "aiff", "output"], limits: { maxSamples: 2 } },
  { args: ["-t", "raw", "input", "-t", "wav", "output"], limits: {} },
  { args: ["input", "-t", "invalid", "output"], limits: {} }
])("preserves output when conversion fails: $args", async ({ args, limits }) => {
  const result = await run(args, wav, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("sox:");
});
