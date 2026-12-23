import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-reference.json" with { type: "json" };

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

it.each(reference.cases)("matches independently recorded native pixels and preserves PCM: $name", async (fixture) => {
  const samples = Float64Array.from({ length: fixture.frames }, (_, i) =>
    Math.round(fixture.amplitude * Math.sin(2 * Math.PI * fixture.frequency * i / fixture.rate)) / 32768);
  const pcm = { sampleRate: fixture.rate, channels: [samples] };
  const input = encodeWav(pcm, { bitsPerSample: 16 });
  expect(hash(input.subarray(44))).toBe(fixture.inputSha256);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.wav", input);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    args: ["-D", "input.wav", "-b", "16", "output.wav", "spectrogram", "-r", "-x", "100", "-y", String(fixture.height), "-o", "spectrum.png"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(decodePcm(await readFuseFile(fs, "/output.wav"))).toEqual(decodePcm(input));
  expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
  const png = Buffer.from(await readFuseFile(fs, "/spectrum.png"));
  const chunks = new Map<string, Buffer>();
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
  expect(hash(chunks.get("PLTE")!)).toBe(reference.provenance.paletteSha256);
  const raster = inflateSync(chunks.get("IDAT")!);
  const pixels = Buffer.concat(Array.from({ length: fixture.height }, (_, y) => {
    expect(raster[y * (fixture.width + 1)]).toBe(0);
    return raster.subarray(y * (fixture.width + 1) + 1, (y + 1) * (fixture.width + 1));
  }));
  for (const [x, column] of Object.entries(fixture.columns))
    expect(Array.from({ length: fixture.height }, (_, y) => pixels[y * fixture.width + Number(x)])).toEqual(column);
  expect(hash(pixels)).toBe(fixture.pixelsSha256);
});

it.each(["success", "memory", "work", "cancel"])("releases audible transform and raster storage after %s", (mode) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.from({ length: 8000 }, (_, i) => .25 * Math.sin(i))] };
  let live = 0, work = 0;
  const controller = new AbortController();
  const reason = new Error("stop spectrogram");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram(pcm, ["-r", "-l", "-x", "100", "-y", "65", "-S", "0.1"], () => {}, amount => {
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
