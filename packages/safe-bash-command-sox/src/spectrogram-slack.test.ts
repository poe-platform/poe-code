import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const options = ["-r", "-x", "100", "-y", "65", "-o", "out.png"];
const samples = (frames: number) => Float64Array.from({ length: frames }, (_, i) =>
  frames === 8100 ? 0 : Math.trunc(8192 * Math.sin(2 * Math.PI * 1000 * i / 8000)) / 32768);

async function run(frames: number, slack: boolean, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [samples(frames)] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  const stderr: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options, ...(slack ? ["-s"] : [])],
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

// Recorded Ubuntu SoX 14.4.2 PNGs, decoded to RGB independently of compression.
it.each([
  { frames: 8100, slack: false, width: 99, rgb: "ae656eed9a9c8278687613891e9f7738ff66ba6a3b52a9201ae85f3276e95478" },
  { frames: 8100, slack: true, width: 100, rgb: "a044c9b18fc0196e85cfb2cd58d9956586a4ec81c32a04928c6e76ea3b57a83b" },
  { frames: 7400, slack: false, width: 100, rgb: "fb62eea8d0de42939b4225ba7cad6531b72c3c1b2a0bd24443a8d5f4e53e1161" },
  { frames: 7400, slack: true, width: 100, rgb: "9a015b2a8d96da04424f99536e18e1dfeb5e9b76fc2cac0fd8453aeea529033e" }
])("matches native overlap geometry and pixels: $frames frames, slack=$slack", async (fixture) => {
  const result = await run(fixture.frames, fixture.slack);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(hash(result.input.subarray(44))).toBe(fixture.frames === 8100
    ? "9dd76d9311e87123c936ab0d956e9ead34dae3fb68beb075b6ee6fee9b08d9e0"
    : "30dabed36073ccedfea4678876a3408e25d9dc2dc7ba03d2b1f2d044b1cce66d");
  expect(result.png.readUInt32BE(16)).toBe(fixture.width);
  expect(result.png.readUInt32BE(20)).toBe(65);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < result.png.length;) {
    const size = result.png.readUInt32BE(offset);
    chunks.set(result.png.toString("ascii", offset + 4, offset + 8), result.png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const palette = chunks.get("PLTE")!;
  const raster = inflateSync(chunks.get("IDAT")!);
  const rgb = Buffer.concat(Array.from({ length: 65 }, (_, y) => {
    expect(raster[y * (fixture.width + 1)]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * (fixture.width + 1) + 1, (y + 1) * (fixture.width + 1)),
      index => palette.subarray(index * 3, index * 3 + 3)));
  }));
  expect(hash(rgb)).toBe(fixture.rgb);
  const repeated = await run(fixture.frames, fixture.slack);
  expect(repeated.exitCode, repeated.stderr).toBe(0);
  expect(repeated.png).toEqual(result.png);
  expect(repeated.audio).toEqual(result.audio);
});

it.each([{ maxSamples: 8101 }, { maxWorkSamples: 200000 }, { maxOutputBytes: 100 }, { maxFiles: 1 }])(
  "preserves files and releases memory when slack rendering exceeds limits: %j", async limits => {
    const result = await run(8100, true, limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it.each(["success", "memory", "work", "cancel"])("releases slack transform storage after %s", mode => {
  let live = 0, work = 0;
  const controller = new AbortController();
  const reason = new Error("stop spectrogram");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram({ sampleRate: 8000, channels: [samples(7400)] },
    [...options, "-s"], () => {}, amount => {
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
