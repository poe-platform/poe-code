import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-permutation-reference.json" with { type: "json" };

const options = ["-r", "-x", "100", "-y", "65"];
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const audio = (frames: number) => ({ sampleRate: 8000, channels: [Float64Array.from({ length: frames }, (_, i) =>
  Math.trunc((0.1 + 0.6 * i / (frames - 1)) * (10000 * Math.sin(2 * Math.PI * 1000 * i / 8000) +
    3000 * Math.sin(2 * Math.PI * 1500 * i / 8000))) / 32768)] });

function decodePng(bytes: Uint8Array) {
  const png = Buffer.from(bytes), chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + size)).toBe(crc32(png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const header = chunks.get("IHDR")!, palette = chunks.get("PLTE")!;
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  const raster = inflateSync(chunks.get("IDAT")!), rgb: number[] = [];
  for (let row = 0; row < height; row++) {
    expect(raster[row * (width + 1)]).toBe(0);
    for (let column = 1; column <= width; column++) {
      const index = raster[row * (width + 1) + column]! * 3;
      rgb.push(...palette.subarray(index, index + 3));
    }
  }
  return { width, height, palette, raster, rgb: Buffer.from(rgb) };
}

it.each(reference.cases)("matches native permutation pixels and preserves PCM ($frames frames)", async (fixture) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(audio(fixture.frames), { bitsPerSample: 16 });
  expect(hash(input.subarray(44))).toBe(fixture.inputPcmSha256);
  await writeFuseFile(fs, "/in.wav", input);
  const images: Buffer[] = [];
  for (const permutation of [undefined, 1, 3]) {
    const stderr: Uint8Array[] = [];
    let live = 0;
    const result = await createSoxCommand().execute({
      args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options,
        ...(permutation === undefined ? [] : ["-p", String(permutation)]), "-o", "out.png"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } },
      memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } }
    } as unknown as CommandContext);
    expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
    expect(live).toBe(0);
    expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual(decodePcm(input));
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    const expected = fixture.outputs[permutation === 3 ? 1 : 0]!;
    expect([image.width, image.height]).toEqual([expected.width, expected.height]);
    expect(hash(image.rgb)).toBe(expected.pixelSha256);
    const colors = new Set<string>();
    for (let i = 0; i < image.rgb.length; i += 3) colors.add(image.rgb.subarray(i, i + 3).toString("hex"));
    expect(colors.size).toBe(expected.uniqueColors);
    images.push(image.rgb);
  }
  expect(images[0]).toEqual(images[1]);
  let differences = 0;
  for (let i = 0; i < images[1]!.length; i += 3)
    if (!images[1]!.subarray(i, i + 3).equals(images[2]!.subarray(i, i + 3))) differences++;
  expect(differences).toBe(fixture.differentPixels);
});

it.each([[], ["-l"], ["-h"], ["-h", "-l"]])("applies all six RGB orders with display options %j", (...display) => {
  const args = [...options, ...display];
  const render = (permutation: number) => decodePng(spectrogram(audio(128), [...args, "-p", String(permutation)],
    () => {}, () => {}, 100000).bytes);
  const base = render(1);
  // SoX order: RGB, GRB, BRG, RBG, GBR, BGR.
  const orders = [[0, 1, 2], [1, 0, 2], [2, 0, 1], [0, 2, 1], [1, 2, 0], [2, 1, 0]];
  for (let permutation = 1; permutation <= 6; permutation++) {
    const image = render(permutation), order = orders[permutation - 1]!;
    expect(image.raster).toEqual(base.raster);
    expect(image.palette.subarray(0, 12)).toEqual(base.palette.subarray(0, 12));
    for (let i = 12; i < base.palette.length; i += 3)
      expect([...image.palette.subarray(i, i + 3)]).toEqual(order.map(channel => base.palette[i + channel]));
  }
});

it.each([[], ["0"], ["7"], ["-1"], ["1.5"], ["NaN"], ["Infinity"], ["bad"]])(
  "rejects invalid permutation before allocating: %j", (...value) => {
    const memory = new AudioMemory(), allocate = vi.spyOn(memory, "allocate");
    expect(() => spectrogram(audio(128), [...options, "-p", ...value], () => {}, () => {}, 100000,
      undefined, memory)).toThrow("spectrogram -p");
    expect(allocate).not.toHaveBeenCalled();
  }
);

it.each(["success", "output", "memory", "work", "cancel"])("preserves resource accounting on %s", (mode) => {
  let live = 0, peak = 0, work = 0;
  const releases: ReturnType<typeof vi.fn>[] = [], controller = new AbortController();
  const reason = new Error("stop spectrogram");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    peak = Math.max(peak, live);
    const release = vi.fn(() => { live -= bytes; });
    releases.push(release);
    return release;
  } });
  const run = () => spectrogram(audio(128), [...options, "-p", "3"], () => {}, amount => {
    work += amount;
    if (work > 100000) {
      if (mode === "work") throw reason;
      if (mode === "cancel") controller.abort(reason);
    }
  }, mode === "output" ? 100 : 100000, controller.signal, memory);
  if (mode === "success") {
    const output = run();
    expect(live).toBe(output.bytes.byteLength);
    expect(peak).toBeGreaterThan(live);
    memory.free([output.bytes]);
  } else expect(run).toThrow(mode === "output" ? "Output byte limit exceeded" : reason);
  expect(live).toBe(0);
  for (const release of releases) expect(release).toHaveBeenCalledTimes(1);
});
