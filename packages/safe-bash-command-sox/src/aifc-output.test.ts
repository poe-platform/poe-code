import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { aiffAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { writeFormat } from "./formats.js";

// Recorded SoX 14.4.2: explicit AIFC keeps NONE for signed PCM and fl32/fl64
// for floats, on files and stdout. All three read back to these exact samples.
const samples = [4660, -9029, 1110, -1896, 13398, -17767, 1656, -2202];
const pcm = { sampleRate: 8000, channels: [Float64Array.from(samples, n => n / 32768)] };
const input = encodeWav(pcm, { bitsPerSample: 16 });

async function run(path: string, type = "aifc", bits = 16, encoding = "signed-integer",
  limits: Partial<SoxLimits> = {}, maxMemory = 1024 * 1024) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input", input);
  const previous = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/output.wav", previous);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand({ limits: { maxSamples: 8, maxWorkSamples: 4096, ...limits } }).execute({
    args: ["-D", "-t", "wav", "input", "-t", type, "-e", encoding, "-b", String(bits), path],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes: number) {
      if (live + bytes > maxMemory) throw new Error("Shared memory limit exceeded");
      live += bytes;
      let released = false;
      return () => { expect(released).toBe(false); released = true; live -= bytes; };
    } }
  } as unknown as CommandContext);
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/input")).toEqual(input);
  const output = await readFuseFile(fs, "/output.wav");
  if (result.exitCode) {
    expect(stdout).toHaveLength(0);
    expect(output).toEqual(previous);
  }
  return { ...result, stderr: Buffer.concat(stderr).toString(), output: path === "-" ? Buffer.concat(stdout) : Buffer.from(output) };
}

it.each([
  { type: "aifc", bits: 16, encoding: "signed-integer", compression: "NONE" },
  { type: "aifc", bits: 32, encoding: "floating-point", compression: "fl32" },
  { type: "aifc", bits: 64, encoding: "floating-point", compression: "fl64" },
  { type: "aiff", bits: 16, encoding: "signed-integer", compression: undefined }
].flatMap(config => ["output.wav", "-"].map(path => ({ ...config, path }))))
("writes $type $bits-bit $encoding to $path", async ({ type, bits, encoding, compression, path }) => {
  const result = await run(path, type, bits, encoding);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const bytes = result.output;
  expect(bytes.toString("ascii", 8, 12)).toBe(compression ? "AIFC" : "AIFF");
  expect(bytes.readUInt32BE(4)).toBe(bytes.length - 8);
  const chunks = new Map<string, Buffer>();
  for (let offset = 12; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset + 4);
    chunks.set(bytes.toString("ascii", offset, offset + 4), bytes.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size + size % 2;
  }
  const comm = chunks.get("COMM")!, sound = chunks.get("SSND")!;
  expect(comm.readUInt16BE(0)).toBe(1);
  expect(comm.readUInt32BE(2)).toBe(8);
  expect(comm.readUInt16BE(6)).toBe(bits);
  expect(sound).toHaveLength(8 + 8 * bits / 8);
  if (compression) {
    expect(chunks.get("FVER")!.readUInt32BE(0)).toBe(0xa2805140);
    expect(comm.toString("ascii", 18, 22)).toBe(compression);
  } else {
    expect(chunks.has("FVER")).toBe(false);
    expect(comm).toHaveLength(18);
  }
  if (bits === 16) expect(sound.subarray(8).toString("hex")).toBe("1234dcbb0456f8983456ba990678f766");
  const audio = aiffAst().parse(bytes).tracks[0]!.decodedAudio!;
  expect(audio.sampleRate).toBe(8000);
  expect(audio.channelData.map(channel => Array.from(channel, n => n * 32768))).toEqual([samples]);
});

it.each([
  { limits: { maxInputBytes: input.length - 1 } },
  { limits: { maxOutputBytes: 87 } },
  { limits: { maxSamples: 7 } },
  { limits: { maxWorkSamples: 1 } },
  { limits: {}, maxMemory: 4096 }
].flatMap(config => ["output.wav", "-"].map(path => ({ ...config, path }))))
("rejects small budgets and releases reservations: %j", async ({ path, limits, maxMemory }) => {
  const result = await run(path, "aifc", 16, "signed-integer", limits, maxMemory);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(limits.maxInputBytes ? "file too large" : "limit exceeded");
});

it.each([8, 16, 24, 32])("admits AIFC PCM%d headers and padding before encoding", bits => {
  let reservations = 0;
  const memory = new AudioMemory({ reserve() { reservations++; return () => {}; } });
  const size = 72 + bits / 8 + (bits / 8) % 2;
  expect(() => writeFormat({ sampleRate: 8000, channels: [Float64Array.of(.5)] },
    { type: "aifc" }, {}, bits, false, memory, size - 1, () => {})).toThrow("Output byte limit exceeded");
  expect(reservations).toBe(0);
  const bytes = writeFormat({ sampleRate: 8000, channels: [Float64Array.of(.5)] },
    { type: "aifc" }, {}, bits, false, memory, size, () => {});
  expect(bytes).toHaveLength(size);
  expect(aiffAst().parse(bytes).tracks[0]!.decodedAudio!.channelData[0]).toHaveLength(1);
  memory.release();
});
