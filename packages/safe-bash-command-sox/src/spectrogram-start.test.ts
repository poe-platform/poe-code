import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

const tone = [0, 5792, 8192, 5792, 0, -5792, -8192, -5792];
const previous = Uint8Array.of(1, 2, 3);

async function run(start: readonly string[], audible = false, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from({ length: 1600 },
    (_, i) => audible ? tone[i % tone.length]! / 32768 : 0)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  const stderr: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", "-r", "-x", "100", "-y", "65", ...start, "-o", "out.png"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } },
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } }
  } as unknown as CommandContext);
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const audio = await readFuseFile(fs, "/out.wav");
  const png = Buffer.from(await readFuseFile(fs, "/out.png"));
  expect(audio).toEqual(result.exitCode ? previous : input);
  if (result.exitCode) expect(png).toEqual(Buffer.from(previous));
  return { ...result, png, audio, stderr: Buffer.concat(stderr).toString() };
}

// Decoded RGB hashes recorded with Ubuntu SoX 14.4.2. The tone repeats the
// eight PCM16 samples above; PNG compression is deliberately not compared.
it.each([
  { start: [], audible: false, width: 100, hash: "a044c9b18fc0196e85cfb2cd58d9956586a4ec81c32a04928c6e76ea3b57a83b" },
  { start: ["-S", "1584s"], audible: false, width: 17, hash: "2ada8501d3713011e11f25b984f16b01b2e64c0b904c610d4e89cc316dec7e7a" },
  { start: [], audible: true, width: 100, hash: "559059e444cd19cf068d01d29a33d7a82204486c5358b1ac244a83373b404d82" },
  { start: ["-S", "0.1"], audible: true, width: 100, hash: "ab450b52da5517292ca211bc24e4a72e440744b4304771724d19c56a97780c1d" },
  { start: ["-S", "00:00.1"], audible: true, width: 100, hash: "ab450b52da5517292ca211bc24e4a72e440744b4304771724d19c56a97780c1d" },
  { start: ["-S", "0"], audible: true, width: 100, hash: "559059e444cd19cf068d01d29a33d7a82204486c5358b1ac244a83373b404d82" }
])("starts only image analysis and preserves all PCM: %j", async ({ start, audible, width, hash }) => {
  const result = await run(start, audible);
  expect(result.exitCode, result.stderr).toBe(0);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < result.png.length;) {
    const size = result.png.readUInt32BE(offset);
    chunks.set(result.png.toString("ascii", offset + 4, offset + 8), result.png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  expect(chunks.get("IHDR")!.readUInt32BE(0)).toBe(width);
  expect(chunks.get("IHDR")!.readUInt32BE(4)).toBe(65);
  const raster = inflateSync(chunks.get("IDAT")!);
  const palette = chunks.get("PLTE")!;
  const rgb = Buffer.concat(Array.from({ length: 65 }, (_, y) => {
    expect(raster[y * (width + 1)]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)),
      index => palette.subarray(index * 3, index * 3 + 3)));
  }));
  expect(createHash("sha256").update(rgb).digest("hex")).toBe(hash);
});

it.each(["", "-1", "-1s", "NaN", "Infinity", "1e300", "garbage"])("rejects invalid start %s without output changes", async (start) => {
  const result = await run(["-S", start]);
  expect(result.exitCode).toBe(1);
});

it.each([{ maxSamples: 1599 }, { maxSamples: 4000 }, { maxWorkSamples: 3201 }, { maxOutputBytes: 100 }, { maxFiles: 1 }])(
  "retains limits for shifted analysis and full audio: %j", async (limits) => {
    const result = await run(["-S", "1584s"], false, limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it("counts the complete WAV with the shortened PNG in the output budget", async () => {
  const result = await run(["-S", "1584s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const total = result.audio.length + result.png.length;
  expect((await run(["-S", "1584s"], false, { maxOutputBytes: total - 1 })).exitCode).toBe(1);
  expect((await run(["-S", "1584s"], false, { maxOutputBytes: total })).exitCode).toBe(0);
});
