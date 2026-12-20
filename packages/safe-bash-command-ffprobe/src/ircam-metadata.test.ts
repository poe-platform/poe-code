import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

async function run({ littleEndian = true, explicit = true, samples = 4096, sampleRate = 8000, encoding = 2, seekable = true, entries = "stream=sample_rate,channels", maxInputBytes, limits = {}, abort = false, extra = [] }: {
  littleEndian?: boolean; explicit?: boolean; samples?: number; sampleRate?: number; encoding?: number; seekable?: boolean; entries?: string;
  limits?: NonNullable<Parameters<typeof createFfprobeCommand>[0]>["limits"];
  maxInputBytes?: number; abort?: boolean; extra?: string[];
} = {}) {
  const bytes = new Uint8Array(1024 + samples * (encoding === 4 ? 4 : encoding === 2 ? 2 : 1)), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x0001a364, littleEndian);
  view.setFloat32(4, sampleRate, littleEndian);
  view.setUint32(8, 1, littleEndian);
  view.setUint32(12, encoding, littleEndian);
  for (let i = 1024; i < bytes.length; i++) bytes[i] = i % 256;
  const base = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(base, "/in.ircam", bytes);
  const reads: { offset: number; length: number }[] = [];
  let output = "", diagnostic = "", closes = 0;
  const fs = new Proxy(base, { get(target, key) {
    if (key === "fileInfo" && !seekable) return async () => ({ seekable: false });
    if (key === "read") return async (...args: Parameters<typeof base.read>) => {
      const chunk = await target.read(...args);
      reads.push({ offset: Number(args[2]), length: chunk.length });
      if (abort) controller.abort(new Error("cancelled IRCAM read"));
      return chunk;
    };
    if (key === "release") return async (...args: Parameters<typeof base.release>) => { closes++; await target.release(...args); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = ["-v", "error", ...(explicit ? ["-f", "ircam"] : []), "-show_entries", entries, "-of", "json", ...extra, "/in.ircam"];
  let error: unknown;
  const result = await Promise.resolve(createFfprobeCommand({ limits: { ...limits, maxInputBytes } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  })).catch(reason => { error = reason; });
  return { result, error, output, diagnostic, reads, closes, expected: evalSyncFfprobe(undefined, args, () => bytes) };
}

for (const littleEndian of [true, false]) for (const explicit of [true, false]) {
  it(`rounds fractional IRCAM rates using only the header: littleEndian=${littleEndian}, explicit=${explicit}`, async () => {
    for (const [sampleRate, expected] of [[8000.25, "8000"], [8000.5, "8000"], [8000.75, "8001"], [8001.5, "8002"]] as const) {
      const result = await run({ littleEndian, explicit, sampleRate });
      expect(result.result?.exitCode, result.diagnostic).toBe(0);
      expect(JSON.parse(result.output).streams).toEqual([{ sample_rate: expected, channels: 1 }]);
      expect(result.output).toBe(result.expected);
      expect(result.reads).toEqual(explicit ? [{ offset: 0, length: 16 }] : [{ offset: 0, length: 12 }, { offset: 0, length: 16 }]);
    }
  });
  for (const samples of [4096, 8192, 16384]) for (const entries of ["stream=sample_rate,channels", "stream=codec_name,duration_ts"]) {
    it(`reads only the IRCAM header: ${littleEndian ? "LE" : "BE"}, ${explicit ? "explicit" : "detected"}, ${samples}, ${entries}`, async () => {
      const result = await run({ littleEndian, explicit, samples, entries });
      expect(result.result?.exitCode, result.diagnostic).toBe(0);
      expect(result.output).toBe(result.expected);
      expect(JSON.parse(result.output).streams).toEqual([entries.includes("sample_rate")
        ? { sample_rate: "8000", channels: 1 }
        : { codec_name: littleEndian ? "pcm_s16le" : "pcm_s16be", duration_ts: samples }]);
      expect(result.reads).toEqual(explicit ? [{ offset: 0, length: 16 }] : [{ offset: 0, length: 12 }, { offset: 0, length: 16 }]);
      expect(result.closes).toBe(1);
    });
  }
}

it("preserves IRCAM packets, frames and counts", async () => {
  const result = await run({ samples: 641, entries: "stream:format:packet:frame", extra: ["-count_packets", "-count_frames"] });
  expect(result.result?.exitCode, result.diagnostic).toBe(0);
  expect(result.output).toBe(result.expected);
  expect(result.reads.some(read => read.offset + read.length > 1024)).toBe(true);
});
it("admits the entire IRCAM input size before reading its header", async () => {
  const result = await run({ maxInputBytes: 1024 });
  expect(result.result?.exitCode).toBe(1);
  expect(result.reads).toEqual([]);
  expect(result.closes).toBe(1);
});
it("cancels after an IRCAM header read and releases the input", async () => {
  const result = await run({ abort: true });
  expect(result.error).toEqual(new Error("cancelled IRCAM read"));
  expect(result.output).toBe("");
  expect(result.closes).toBe(1);
});

for (const encoding of [4, 0x10001, 0x20001]) for (const littleEndian of [true, false]) {
  it(`preserves codec and duration for encoding ${encoding}, little endian=${littleEndian}`, async () => {
    const result = await run({ encoding, littleEndian, entries: "stream=codec_name,duration_ts" });
    expect(result.result?.exitCode, result.diagnostic).toBe(0);
    expect(result.output).toBe(result.expected);
    expect(result.reads).toEqual([{ offset: 0, length: 16 }]);
  });
}
for (const limits of [{ maxSamplesPerTrack: 1 }, { maxStreams: 0 }, { maxDurationSeconds: 0.01 }]) {
  it(`preserves IRCAM ${Object.keys(limits)[0]} admission`, async () => {
    const result = await run({ limits });
    expect(result.result?.exitCode).toBe(1);
    expect(result.diagnostic).toContain(Object.keys(limits)[0]);
    expect(result.output).toBe("");
    expect(result.closes).toBe(1);
  });
}
it("uses the existing parser for nonseekable IRCAM input", async () => {
  const result = await run({ seekable: false });
  expect(result.result?.exitCode, result.diagnostic).toBe(0);
  expect(result.output).toBe(result.expected);
  expect(result.reads.some(read => read.offset + read.length > 1024)).toBe(true);
});
it("uses the existing parser for unselected header fields", async () => {
  const result = await run({ entries: "stream=sample_rate,channels,bit_rate,duration" });
  expect(result.result?.exitCode, result.diagnostic).toBe(0);
  expect(result.output).toBe(result.expected);
  expect(result.reads.some(read => read.offset + read.length > 1024)).toBe(true);
});

it("preserves IRCAM packet data", async () => {
  const result = await run({ entries: "packet=data", extra: ["-show_data"] });
  expect(result.result?.exitCode, result.diagnostic).toBe(0);
  expect(result.output).toBe(result.expected);
  expect(JSON.parse(result.output).packets[0].data).toContain("00000000: 0001 0203 0405 0607");
  expect(result.reads.some(read => read.offset + read.length > 1024)).toBe(true);
});
