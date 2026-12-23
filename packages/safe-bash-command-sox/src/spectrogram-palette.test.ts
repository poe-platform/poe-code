import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-palette-reference.json" with { type: "json" };

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const options = ["-r", "-x", "100", "-y", "65"];
const pcm = decodePcm(Buffer.from(reference.cases[1]!.inputHex, "hex"));

it.each(reference.cases)("matches every recorded RGB pixel and preserves PCM: $name", async (fixture) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, "/in.wav", input);
  const errors: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand().execute({
    args: fixture.args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { errors.push(bytes); } },
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } }
  } as unknown as CommandContext);
  expect(result.exitCode, Buffer.concat(errors).toString()).toBe(0);
  expect(live).toBe(0);
  expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual(decodePcm(input));
  expect(Buffer.from(await readFuseFile(fs, "/in.wav"))).toEqual(input);
  const png = Buffer.from(await readFuseFile(fs, "/out.png")), chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + size)).toBe(crc32(png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const header = chunks.get("IHDR")!;
  expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([fixture.width, fixture.height]);
  expect([...header.subarray(8)]).toEqual([8, 3, 0, 0, 0]);
  const palette = chunks.get("PLTE")!, raster = inflateSync(chunks.get("IDAT")!);
  expect(hash(palette)).toBe(fixture.paletteSha256);
  const rgb: number[] = [];
  for (let y = 0; y < fixture.height; y++) {
    expect(raster[y * (fixture.width + 1)]).toBe(0);
    for (let x = 0; x < fixture.width; x++) {
      const index = raster[y * (fixture.width + 1) + x + 1]! * 3;
      rgb.push(...palette.subarray(index, index + 3));
    }
  }
  expect(hash(Uint8Array.from(rgb))).toBe(fixture.pixelSha256);
});

it.each([[], [""], ["-1"], ["250"], ["1.5"], ["NaN"], ["Infinity"], ["invalid"]])(
  "rejects invalid palette counts before allocating: %j", (...values) => {
    const memory = new AudioMemory(), allocate = vi.spyOn(memory, "allocate");
    expect(() => spectrogram(pcm, [...options, "-q", ...values], () => {}, () => {}, 100000, undefined, memory))
      .toThrow("spectrogram -q");
    expect(allocate).not.toHaveBeenCalled();
  }
);

it("keeps the default palette and supports both palette endpoints with light backgrounds", () => {
  const render = (args: string[]) => spectrogram(pcm, [...options, ...args], () => {}, () => {}, 100000).bytes;
  expect(render(["-q", "249"])).toEqual(render([]));
  for (const q of [0, 1, 8, 249]) {
    const dark = render(["-q", String(q)]), light = render(["-q", String(q), "-l"]);
    const paletteBytes = (q + 6) * 3;
    expect(new DataView(dark.buffer).getUint32(33)).toBe(paletteBytes);
    for (let i = 0; i < q + 2; i++)
      expect(light.subarray(53 + 3 * i, 56 + 3 * i)).toEqual(dark.subarray(53 + 3 * (q + 1 - i), 56 + 3 * (q + 1 - i)));
    const length = dark.byteLength;
    expect(spectrogram(pcm, [...options, "-q", String(q)], () => {}, () => {}, length).bytes).toEqual(dark);
    expect(() => spectrogram(pcm, [...options, "-q", String(q)], () => {}, () => {}, length - 1)).toThrow("Output byte limit");
  }
});

it.each([{ maxSamples: 128 }, { maxWorkSamples: 10000 }, { maxOutputBytes: 100 }])(
  "leaves outputs untouched when palette rendering exceeds %j", async (limits: Partial<SoxLimits>) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/in.wav", Buffer.from(reference.cases[1]!.inputHex, "hex"));
    await writeFuseFile(fs, "/out.wav", previous);
    await writeFuseFile(fs, "/out.png", previous);
    const result = await createSoxCommand({ limits }).execute({
      args: reference.cases[1]!.args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { write: async () => {} }, stderr: { write: async () => {} }
    } as unknown as CommandContext);
    expect(result.exitCode).toBe(1);
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    expect(await readFuseFile(fs, "/out.png")).toEqual(previous);
  }
);

it.each(["success", "below-peak", "deny-1", "deny-2", "deny-3", "work", "abort"])(
  "releases palette reservations exactly once after %s", (mode) => {
    let live = 0, peak = 0, reservations = 0, work = 0;
    const controller = new AbortController(), reason = new Error("stop palette");
    // The successful render establishes the exact reservation bound for this input.
    const measure = new AudioMemory({ reserve(bytes) {
      live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; };
    } });
    const measured = spectrogram(pcm, [...options, "-q", "8"], () => {}, () => {}, 100000, undefined, measure);
    measure.free([measured.bytes]);
    expect(live).toBe(0);
    const releases: number[] = [];
    const memory = new AudioMemory({ reserve(bytes) {
      const index = ++reservations;
      if (mode === `deny-${index}` || live + bytes > peak - (mode === "below-peak" ? 1 : 0)) throw reason;
      live += bytes; releases.push(0);
      return () => { live -= bytes; releases[index - 1]!++; };
    } });
    const execute = () => spectrogram(pcm, [...options, "-q", "8"], () => {}, amount => {
      work += amount;
      if (work > 100000) {
        if (mode === "work") throw reason;
        if (mode === "abort") controller.abort(reason);
      }
    }, 100000, controller.signal, memory);
    if (mode === "success") {
      const output = execute();
      expect(live).toBe(output.bytes.byteLength);
      memory.free([output.bytes]);
    } else expect(execute).toThrow(reason);
    expect(live).toBe(0);
    expect(releases.every(count => count === 1)).toBe(true);
    memory.release();
    expect(releases.every(count => count === 1)).toBe(true);
  }
);

it.each([0, 8, 249])("uses the selected palette for the annotated color scale: %i", (q) => {
  const { bytes } = spectrogram(pcm, ["-x", "100", "-y", "65", "-q", String(q)], () => {}, () => {}, 100000);
  const png = Buffer.from(bytes), paletteBytes = png.readUInt32BE(33), offset = 45 + paletteBytes;
  expect(png.readUInt32BE(16)).toBe(244);
  expect(png.readUInt32BE(20)).toBe(143);
  const raster = inflateSync(png.subarray(offset + 8, offset + 8 + png.readUInt32BE(offset)));
  expect(raster.every(index => index < paletteBytes / 3)).toBe(true);
  expect(new Set(Array.from({ length: 65 }, (_, y) => raster[(94 - y) * 245 + 196])).size).toBe(q === 0 ? 1 : q === 8 ? 9 : 65);
});
