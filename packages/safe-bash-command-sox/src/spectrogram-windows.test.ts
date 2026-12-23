import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-windows-reference.json" with { type: "json" };

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const tone = (frames: number) => ({ sampleRate: 8000, channels: [Float64Array.from({ length: frames },
  (_, i) => Math.trunc(8192 * Math.sin(2 * Math.PI * 1000 * i / 8000)) / 32768)] });
const options = ["-r", "-x", "100", "-y", "65"];

async function run(window: string[], frames = 1600, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(tone(frames), { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options, "-o", "out.png", ...window],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const audio = await readFuseFile(fs, "/out.wav"), png = await readFuseFile(fs, "/out.png");
  if (result.exitCode) {
    expect(audio).toEqual(previous);
    expect(png).toEqual(previous);
  } else expect(decodePcm(audio)).toEqual(decodePcm(input));
  return { ...result, png, input, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches the full native RGB raster with $name ($frames frames) and preserves PCM", async (fixture) => {
  const result = await run(fixture.name === "tone-plain" ? [] : ["-w", fixture.name], fixture.frames);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(hash(result.input.subarray(44))).toBe(fixture.inputSha256);
  const png = Buffer.from(result.png), chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + size)).toBe(crc32(png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const header = chunks.get("IHDR")!;
  expect(header.readUInt32BE(0)).toBe(fixture.width);
  expect(header.readUInt32BE(4)).toBe(fixture.height);
  expect([...header.subarray(8)]).toEqual([8, 3, 0, 0, 0]);
  const raster = inflateSync(chunks.get("IDAT")!), palette = chunks.get("PLTE")!;
  const rgb: number[] = [];
  for (let y = 0; y < fixture.height; y++) {
    expect(raster[y * (fixture.width + 1)]).toBe(0);
    for (let x = 0; x < fixture.width; x++) {
      const index = raster[y * (fixture.width + 1) + x + 1]! * 3;
      rgb.push(...palette.subarray(index, index + 3));
    }
  }
  expect(hash(Uint8Array.from(rgb))).toBe(fixture.rgbSha256);
});

it.each([[], ["unknown"], ["Ha"]])("rejects missing, unknown, or ambiguous windows: %j", async (...name) => {
  const result = await run(["-w", ...name]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("spectrogram -w");
});

it.each(["Hamming", "hamming", "HAMMING", "Ham"])("selects Hamming using %s", (name) => {
  const execute = (args: string[]) => spectrogram(tone(800), [...options, ...args], () => {}, () => {}, 100000).bytes;
  expect(execute(["-w", name])).toEqual(execute(["-w", "Hamming"]));
  expect(execute(["-w", name])).not.toEqual(execute([]));
});

it.each([{ maxSamples: 1600 }, { maxWorkSamples: 10000 }, { maxOutputBytes: 100 }])(
  "keeps output untouched when Hamming exceeds budgets: %j", async (limits) => {
    const result = await run(["-w", "Hamming"], 1600, limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it.each(["success", "memory", "work", "cancel"])("releases window storage after %s", (mode) => {
  let live = 0, work = 0;
  const controller = new AbortController(), reason = new Error("stop window");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram(tone(1600), [...options, "-w", "Hamming"], () => {}, amount => {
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
