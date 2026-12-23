import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-comment-reference.json" with { type: "json" };

it.each(reference.cases)("renders the native footer and preserves PCM: $name", async (fixture) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand().execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...fixture.args],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } },
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } }
  } as unknown as CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual(decodePcm(input));
  const png = Buffer.from(await readFuseFile(fs, "/out.png")), chunks = new Map<string, Buffer>();
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + size)).toBe(crc32(png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const header = chunks.get("IHDR")!, palette = chunks.get("PLTE")!;
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  expect([width, height]).toEqual([fixture.width, fixture.height]);
  expect([...header.subarray(8)]).toEqual([8, 3, 0, 0, 0]);
  const raster = inflateSync(chunks.get("IDAT")!), rgb: number[] = [];
  expect(raster.length).toBe((width + 1) * height);
  for (let row = 0; row < height; row++) {
    expect(raster[row * (width + 1)]).toBe(0);
    for (let column = 1; column <= width; column++) {
      const index = raster[row * (width + 1) + column]! * 3;
      rgb.push(...palette.subarray(index, index + 3));
    }
  }
  expect(createHash("sha256").update(Buffer.from(rgb)).digest("hex")).toBe(fixture.rgbSha256);
});

it.each([false, true])("rejects a missing comment before allocating (raw: %s)", (raw) => {
  const memory = new AudioMemory(), allocate = vi.spyOn(memory, "allocate");
  expect(() => spectrogram({ sampleRate: 8000, channels: [new Float64Array(800)] },
    [...(raw ? ["-r"] : []), "-c"], () => {}, () => {}, 100000, undefined, memory))
    .toThrow("Missing spectrogram comment");
  expect(allocate).not.toHaveBeenCalled();
});

it.each(["samples", "work", "output", "memory", "cancel"])("retains resource limits with custom text: %s", (mode) => {
  let live = 0;
  const controller = new AbortController(), reason = new Error("stop spectrogram");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  expect(() => spectrogram({ sampleRate: 8000, channels: [new Float64Array(800)] },
    ["-x", "100", "-y", "65", "-c", "Audit A"], () => {
      if (mode === "samples") throw reason;
    }, () => {
      if (mode === "work") throw reason;
      if (mode === "cancel" && live > 10000) controller.abort(reason);
    }, mode === "output" ? 1 : 100000, controller.signal, memory))
    .toThrow(mode === "output" ? "Output byte limit exceeded" : reason);
  expect(live).toBe(0);
});
