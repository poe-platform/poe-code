import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";

const options = ["-r", "-x", "100", "-y", "65", "-d", "0.4"];
const pcm = { sampleRate: 8000, channels: [new Float64Array(1600)] };

// SoX 14.4.2 recordings: 1600 PCM16 frames at 8000 Hz; the tone repeats
// these eight samples. Hash decoded RGB so PNG compression may differ.
it.each([
  { samples: [0], hash: "a8d2ba41e4108c08d78019cc29a37d4f695d827c55bba20352ea4343438f1508" },
  { samples: [0, 5792, 8192, 5792, 0, -5792, -8192, -5792], hash: "f7efccdaa994ab93d6526709f4c539658d66d3ad1ff042280f73f5255c4b8276" }
])("matches native duration RGB and preserves the complete PCM ($samples)", async ({ samples, hash }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from({ length: 1600 },
    (_, i) => samples[i % samples.length]! / 32768)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  let previous: Uint8Array | undefined;
  for (let repeat = 0; repeat < 2; repeat++) {
    const errors: Uint8Array[] = [];
    let live = 0;
    const result = await createSoxCommand().execute({
      args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options, "-o", "out.png"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { errors.push(bytes); } },
      memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } }
    } as unknown as CommandContext);
    expect(result.exitCode, Buffer.concat(errors).toString()).toBe(0);
    expect(live).toBe(0);
    expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual(decodePcm(input));
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    const png = Buffer.from(await readFuseFile(fs, "/out.png"));
    if (previous) expect(png).toEqual(previous);
    previous = png;
    const chunks = new Map<string, Buffer>();
    for (let offset = 8; offset < png.length;) {
      const size = png.readUInt32BE(offset);
      chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
      offset += size + 12;
    }
    const header = chunks.get("IHDR")!;
    expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([50, 65]);
    const raster = inflateSync(chunks.get("IDAT")!), palette = chunks.get("PLTE")!;
    const rgb: number[] = [];
    for (let row = 0; row < 65; row++) {
      expect(raster[row * 51]).toBe(0);
      for (let column = 1; column <= 50; column++) {
        const index = raster[row * 51 + column]! * 3;
        rgb.push(...palette.subarray(index, index + 3));
      }
    }
    expect(createHash("sha256").update(Uint8Array.from(rgb)).digest("hex")).toBe(hash);
  }
});

it.each([
  { args: ["-x", "100", "-d", "0.4"], width: 50 },
  { args: ["-x", "100", "-d", "0.4", "-S", "0.1"], width: 25 },
  { args: ["-d", "0:00.4", "-x", "100"], width: 50 },
  { args: ["-x", "100", "-d", "3200s"], width: 50 },
  { args: ["-x", "100", "-d", "0.1"], width: 100 },
  { args: ["-x", "100", "-d", "0"], width: 100 },
  { args: ["-d", "0.4"], width: 400 },
  { args: ["-X", "250", "-d", "0.1"], width: 25 },
  { args: ["-X", "250", "-d", "0.4"], width: 50 }
])("derives horizontal scale from $args", ({ args, width }) => {
  const { bytes } = spectrogram(pcm, ["-r", "-y", "65", ...args], () => {}, () => {}, 100000);
  expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(16)).toBe(width);
});

it.each([
  ["-d"], ["-d", ""], ["-d", "-0.1"], ["-d", "NaN"], ["-d", "Infinity"],
  ["-d", "invalid"], ["-d", "0.4", "-x", "100", "-X", "250"]
])("rejects invalid duration options before allocating: %j", (...args) => {
  const memory = new AudioMemory(), allocate = vi.spyOn(memory, "allocate");
  expect(() => spectrogram(pcm, ["-r", ...args], () => {}, () => {}, 100000, undefined, memory)).toThrow();
  expect(allocate).not.toHaveBeenCalled();
});

it.each([
  { maxSamples: 1601 }, { maxWorkSamples: 3201 }, { maxOutputBytes: 100 }, { maxFiles: 1 }
])("preserves outputs and releases memory on duration limits %j", async (limits: Partial<SoxLimits>) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16 }));
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  let live = 0;
  const errors: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "out.wav", "spectrogram", ...options, "-o", "out.png"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { errors.push(bytes); } },
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(1);
  expect(Buffer.concat(errors).toString()).toContain("limit exceeded");
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
  expect(await readFuseFile(fs, "/out.png")).toEqual(previous);
});

it.each(["memory", "abort"])("releases duration rendering reservations on %s failure", (failure) => {
  let live = 0, reservations = 0;
  const controller = new AbortController();
  const memory = new AudioMemory({ reserve(bytes: number) {
    if (++reservations === 2) {
      if (failure === "memory") throw new Error("memory limit exceeded");
      controller.abort(new Error("cancel spectrogram"));
    }
    live += bytes;
    return () => { live -= bytes; };
  } } as CommandContext["memoryBudget"]);
  expect(() => spectrogram(pcm, options, () => {}, () => {}, 100000, controller.signal, memory))
    .toThrow(failure === "memory" ? "memory limit exceeded" : "cancel spectrogram");
  expect(live).toBe(0);
});
