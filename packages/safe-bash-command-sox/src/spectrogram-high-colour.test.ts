import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-high-colour-reference.json" with { type: "json" };

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const options = ["-r", "-x", "100", "-y", "65", "-o", "out.png"];
const samples = (frames: number, silent = false) => Float64Array.from({ length: frames }, (_, i) =>
  silent ? 0 : Math.trunc((.1 + .6 * i / (frames - 1)) *
    (10000 * Math.sin(2 * Math.PI * 1000 * i / 8000) + 3000 * Math.sin(2 * Math.PI * 1500 * i / 8000))) / 32768);

async function run(frames: number, silent: boolean, flags: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [samples(frames, silent)] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  const stderr: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options, ...flags],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } }
  } as unknown as CommandContext);
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const audio = await readFuseFile(fs, "/out.wav");
  const png = Buffer.from(await readFuseFile(fs, "/out.png"));
  if (result.exitCode) {
    expect(audio).toEqual(previous);
    expect(png).toEqual(Buffer.from(previous));
  } else expect(decodePcm(audio)).toEqual(decodePcm(input));
  return { ...result, stderr: Buffer.concat(stderr).toString(), input, audio, png };
}

it.each(reference.cases)("matches native high-colour pixels and preserves PCM: $name", async fixture => {
  const flags = [...(fixture.high ? ["-h"] : []), ...(fixture.light ? ["-l"] : [])];
  const result = await run(fixture.frames, fixture.silent, flags);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(hash(result.input.subarray(44))).toBe(fixture.inputSha256);
  expect(result.png.readUInt32BE(16)).toBe(100);
  expect(result.png.readUInt32BE(20)).toBe(65);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < result.png.length;) {
    const size = result.png.readUInt32BE(offset);
    expect(result.png.readUInt32BE(offset + 8 + size)).toBe(crc32(result.png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(result.png.toString("ascii", offset + 4, offset + 8), result.png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const palette = chunks.get("PLTE")!;
  expect(hash(palette)).toBe(fixture.paletteSha256);
  const raster = inflateSync(chunks.get("IDAT")!);
  const colors = new Set<string>();
  const rgb = Buffer.concat(Array.from({ length: 65 }, (_, y) => {
    expect(raster[y * 101]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * 101 + 1, (y + 1) * 101), index => {
      const color = palette.subarray(index * 3, index * 3 + 3);
      colors.add(color.toString("hex"));
      return color;
    }));
  }));
  expect(hash(rgb)).toBe(fixture.rgbSha256);
  expect(colors.size).toBe(fixture.colors);
});

it.each([{ maxSamples: 801 }, { maxWorkSamples: 20000 }, { maxOutputBytes: 100 }, { maxFiles: 1 }])(
  "preserves files and releases memory when high-colour rendering exceeds limits: %j", async limits => {
    const result = await run(800, false, ["-h"], limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it("enforces the exact combined PNG and WAV byte budget with high colour", async () => {
  const successful = await run(128, false, ["-h"]);
  expect(successful.exitCode, successful.stderr).toBe(0);
  const maxOutputBytes = successful.audio.length + successful.png.length;
  const rejected = await run(128, false, ["-h"], { maxOutputBytes: maxOutputBytes - 1 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("Output byte limit");
  const exact = await run(128, false, ["-h"], { maxOutputBytes });
  expect(exact.exitCode, exact.stderr).toBe(0);
});

it.each(["success", "memory", "work", "cancel"])("releases high-colour storage after %s", mode => {
  let live = 0, work = 0;
  const controller = new AbortController();
  const reason = new Error("stop spectrogram");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram({ sampleRate: 8000, channels: [samples(800)] },
    [...options, "-h"], () => {}, amount => {
      work += amount;
      if (work > 100000) {
        if (mode === "work") throw reason;
        if (mode === "cancel") controller.abort(reason);
      }
    }, 100000, controller.signal, memory);
  try {
    if (mode === "success") {
      const output = execute();
      expect(live).toBe(output.bytes.byteLength);
      memory.free([output.bytes]);
    } else expect(execute).toThrow(reason);
    expect(live).toBe(0);
  } finally { memory.release(); }
});
