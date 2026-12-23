import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";

// SoX 14.4.2: 800 silent PCM16 samples at 8000 Hz, raw PNG, 65 rows.
// The 819/820-frame pair straddles its half-window drain rounding boundary.
it.each([
  { frames: 800, options: ["-x", "100", "-X", "100"], width: 10 },
  { frames: 800, options: ["-x", "100", "-X", "200"], width: 20 },
  { frames: 800, options: ["-x", "100"], width: 100 },
  { frames: 819, options: ["-x", "100", "-X", "100"], width: 10 },
  { frames: 820, options: ["-x", "100", "-X", "100"], width: 11 },
  { frames: 8000, options: ["-x", "100", "-X", "200"], width: 100 },
  { frames: 800, options: ["-X", "100.5"], width: 10 },
  { frames: 800, options: ["-X", "1"], width: 1 },
  { frames: 800, options: ["-X", "5000"], width: 500 },
  { frames: 800, options: ["-X", "200", "-x", "100"], width: 20 }
])("renders native density dimensions: $frames frames, $options → $width columns", async ({ frames, options, width }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const pcm = { sampleRate: 8000, channels: [new Float64Array(frames)] };
  const input = encodeWav(pcm, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const errors: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", "-r", "-y", "65", ...options, "-o", "out.png"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { errors.push(bytes); } }
  } as unknown as CommandContext);
  expect(result.exitCode, Buffer.concat(errors).toString()).toBe(0);
  expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual(pcm);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const png = Buffer.from(await readFuseFile(fs, "/out.png"));
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + size)).toBe(crc32(png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const header = chunks.get("IHDR")!;
  expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([width, 65]);
  expect([...header.subarray(8)]).toEqual([8, 3, 0, 0, 0]);
  const pixels = inflateSync(chunks.get("IDAT")!);
  expect(pixels.length).toBe((width + 1) * 65);
  const palette = chunks.get("PLTE")!;
  const rgb = new Uint8Array(width * 65 * 3);
  let offset = 0;
  for (let row = 0; row < 65; row++) {
    expect(pixels[row * (width + 1)]).toBe(0);
    for (const index of pixels.subarray(row * (width + 1) + 1, (row + 1) * (width + 1))) {
      rgb.set(palette.subarray(index * 3, index * 3 + 3), offset);
      offset += 3;
    }
  }
  expect(rgb).toEqual(new Uint8Array(rgb.length));
});

it.each([undefined, "", "0", "-1", "0.5", "5000.1", "NaN", "Infinity", "invalid"])(
  "rejects invalid density %s before allocating an image", (density) => {
    const memory = new AudioMemory();
    const allocate = vi.spyOn(memory, "allocate");
    expect(() => spectrogram({ sampleRate: 8000, channels: [new Float64Array(800)] },
      ["-r", "-X", ...(density === undefined ? [] : [density])], () => {}, () => {}, 100000, undefined, memory))
      .toThrow(/spectrogram -X/);
    expect(allocate).not.toHaveBeenCalled();
  }
);

it.each(["samples", "work", "output", "memory"])("enforces %s limits with explicit density", (limit) => {
  const memory = new AudioMemory({ reserve: () => { throw new Error("memory limit exceeded"); } } as CommandContext["memoryBudget"]);
  const reject = () => { throw new Error("limit exceeded"); };
  expect(() => spectrogram({ sampleRate: 8000, channels: [new Float64Array(800)] },
    ["-r", "-x", "100", "-y", "65", "-X", "200"],
    limit === "samples" ? reject : () => {}, limit === "work" ? reject : () => {},
    limit === "output" ? 1 : 100000, undefined, limit === "memory" ? memory : undefined)).toThrow(/limit exceeded/);
});
