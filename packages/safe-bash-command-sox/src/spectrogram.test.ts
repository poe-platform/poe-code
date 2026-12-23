import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import annotated from "./spectrogram-annotated-reference.json" with { type: "json" };

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); });
const effect = ["spectrogram", "-x", "100", "-y", "64", "-r", "-o", "spectrum.png"];
const previous = Uint8Array.of(1, 2, 3);

async function run(args = ["trim", "0", "8000s", ...effect], limits: Partial<SoxLimits> = {},
  channels = [new Float64Array(8000)], sampleRate = 8000) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate, channels }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/spectrum.png", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } }
  } as unknown as CommandContext);
  const audio = await readFuseFile(fs, "/out.wav");
  const png = await readFuseFile(fs, "/spectrum.png");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode) {
    expect(audio).toEqual(previous);
    expect(png).toEqual(previous);
  }
  return { ...result, audio, png, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 spectrogram.c: raw mode has only data pixels; zero power
// maps every bin to black, or white with -l. Palette hashes were recorded from
// Ubuntu SoX 14.4.2+git20190427-4build4; compression bytes need not match.
it.each([
  { trim: true, frames: 8000, height: 64, light: false, size: ["-y", "64"] },
  { trim: false, frames: 8000, height: 64, light: false, size: ["-y", "64"] },
  { trim: false, frames: 800, height: 65, light: false, size: ["-y", "65"] },
  { trim: false, frames: 800, height: 65, light: true, size: ["-y", "65"] },
  // Recorded SoX 14.4.2 total-height controls: all pixels are black.
  { trim: false, frames: 800, height: 129, light: false, size: ["-Y", "130"] },
  { trim: false, frames: 800, height: 129, light: false, size: ["-Y", "256"] },
  { trim: false, frames: 800, height: 513, light: false, size: ["-Y", "550"] },
  { trim: false, frames: 800, height: 129, light: false, size: ["-y", "129"] },
  { trim: false, frames: 800, height: 513, light: false, size: [] }
])("preserves silent PCM and emits native colors: %j", async ({ trim, frames, height, light, size }) => {
  const channels = [new Float64Array(frames)];
  const args = ["spectrogram", "-r", "-x", "100", ...size, "-o", "spectrum.png", ...(light ? ["-l"] : [])];
  const result = await run(trim ? ["trim", "0", `${frames}s`, ...args] : args, {}, channels);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.audio)).toEqual({ sampleRate: 8000, channels });
  const png = Buffer.from(result.png);
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    expect(png.readUInt32BE(offset + 8 + length)).toBe(crc32(png.subarray(offset + 4, offset + 8 + length)));
    chunks.set(type, png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  expect([...chunks.keys()]).toEqual(["IHDR", "PLTE", "IDAT", "IEND"]);
  const header = chunks.get("IHDR")!;
  const width = header.readUInt32BE(0);
  expect(width).toBe(100);
  expect(header.readUInt32BE(4)).toBe(height);
  expect([...header.subarray(8)]).toEqual([8, 3, 0, 0, 0]);
  const palette = chunks.get("PLTE")!;
  expect(createHash("sha256").update(palette).digest("hex")).toBe(light
    ? "5908c9dfe034c0b16b18975f1ed8658d655ef570bff0b1beca7f80b9ed73107d"
    : "2cbc459f6779cdd54565b8884aa427f17afac29f5728b775e25353280026164e");
  const pixels = inflateSync(chunks.get("IDAT")!);
  expect(pixels.length).toBe((width + 1) * height);
  for (let row = 0; row < height; row++) {
    expect(pixels[row * (width + 1)]).toBe(0);
    const rgb = Buffer.concat(Array.from(pixels.subarray(row * (width + 1) + 1, (row + 1) * (width + 1)),
      index => palette.subarray(index * 3, index * 3 + 3)));
    expect(rgb).toEqual(Buffer.alloc(width * 3, light ? 255 : 0));
  }
});

it.each([
  ...annotated.cases.map(fixture => ({ ...fixture, suppressAxes: false, title: undefined as string | undefined })),
  ...[
    ["Audit A", "19b6b47c740a488ffe3c1bfce2d725bfe51b569d8659bfbeca33b09cfe9f903d"],
    ["Audit B", "1b73889dea40bbf052b2746619f56f21b6cdb21765be28739c6427b175bc3a88"]
  ].map(([title, rgbSha256]) => ({ ...annotated.cases[0]!, name: title!, title,
    suppressAxes: false, imageHeight: 163, rgbSha256: rgbSha256! })),
  { ...annotated.cases[0]!, name: "suppressed axes", suppressAxes: true,
    title: undefined, rgbSha256: "e5d1808e9b89d08f5274d2b915d2a5f2c1d6d5d056454efb646249829ffa5559" }
])("renders native annotations and preserves silent PCM: $name", async (fixture) => {
  const channels = [new Float64Array(fixture.frames)];
  const result = await run(["spectrogram", "-x", String(fixture.width), "-y", String(fixture.height),
    "-o", "spectrum.png", ...(fixture.light ? ["-l"] : []), ...(fixture.suppressAxes ? ["-a"] : []),
    ...(fixture.title === undefined ? [] : ["-t", fixture.title])],
  {}, channels, fixture.rate);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.audio)).toEqual({ sampleRate: fixture.rate, channels });
  const png = Buffer.from(result.png);
  expect(png.readUInt32BE(16)).toBe(fixture.imageWidth);
  expect(png.readUInt32BE(20)).toBe(fixture.imageHeight);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + length)).toBe(crc32(png.subarray(offset + 4, offset + 8 + length)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const palette = chunks.get("PLTE")!;
  const raster = inflateSync(chunks.get("IDAT")!);
  const stride = fixture.imageWidth + 1;
  const rgb = Buffer.concat(Array.from({ length: fixture.imageHeight }, (_, y) => {
    expect(raster[y * stride]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * stride + 1, (y + 1) * stride),
      index => palette.subarray(index * 3, index * 3 + 3)));
  }));
  // Recorded Ubuntu SoX 14.4.2+git20190427-4build4; includes every
  // axis, tick, label, color-scale and "Created by SoX" footer pixel.
  expect(createHash("sha256").update(rgb).digest("hex")).toBe(fixture.rgbSha256);
});

it.each([["-a"], ["-t", "Audit A"]])("accepts annotation options in raw mode without changing pixels or audio: %j", async (...options) => {
  const channels = [new Float64Array(800)];
  const args = ["spectrogram", "-r", "-x", "100", "-y", "65", "-o", "spectrum.png"];
  const baseline = await run(args, {}, channels);
  const suppressed = await run([...args, ...options], {}, channels);
  expect(baseline.exitCode, baseline.stderr).toBe(0);
  expect(suppressed.exitCode, suppressed.stderr).toBe(0);
  expect(suppressed.png).toEqual(baseline.png);
  expect(suppressed.audio).toEqual(baseline.audio);
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "8000s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.audio)).toEqual({ sampleRate: 8000, channels: [new Float64Array(8000)] });
  expect(result.png).toEqual(previous);
});

it.each([
  { maxSamples: 7999 }, { maxSamples: 8001 }, { maxWorkSamples: 16001 },
  { maxOutputBytes: 100 }, { maxFiles: 1 }
])("rejects resource limits before output encoding or file changes: %j", async (limits) => {
  const result = await run([...effect, "-l"], limits, [Float64Array.from({ length: 8000 }, (_, i) => .25 * Math.sin(i))]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { raw: true, title: undefined }, { raw: false, title: undefined }, { raw: false, title: "Audit A" }
])("enforces the combined PNG and WAV byte budget: %j", async ({ raw, title }) => {
  const args = [...(raw ? effect : effect.filter(arg => arg !== "-r")), ...(title === undefined ? [] : ["-t", title])];
  const successful = await run(args);
  expect(successful.exitCode, successful.stderr).toBe(0);
  const total = successful.audio.length + successful.png.length;
  const rejected = await run(args, { maxOutputBytes: total - 1 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("Output byte limit");
  const exact = await run(args, { maxOutputBytes: total });
  expect(exact.exitCode, exact.stderr).toBe(0);
});

it.each(["", "A".repeat(41)])("reserves the title area without drawing empty or oversized titles: %j", async (title) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.from({ length: 800 }, (_, i) => .25 * Math.sin(i))] };
  const args = ["-x", "100", "-y", "65"];
  const baseline = Buffer.from(spectrogram(pcm, args, () => {}, () => {}, 100000).bytes);
  const titled = Buffer.from(spectrogram(pcm, [...args, "-t", title], () => {}, () => {}, 100000).bytes);
  expect(titled.readUInt32BE(20)).toBe(baseline.readUInt32BE(20) + 20);
  const raster = (png: Buffer) => {
    for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
      if (png.toString("ascii", at + 4, at + 8) === "IDAT")
        return inflateSync(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    throw new Error("Missing PNG data");
  };
  const pixels = raster(titled);
  expect(pixels.subarray(0, 20 * 245)).toEqual(Buffer.alloc(20 * 245));
  expect(pixels.subarray(20 * 245)).toEqual(raster(baseline));
});

it.each([
  ["spectrogram", "-r", "-x", "99"], ["spectrogram", "-r", "-y", "63"],
  ["spectrogram", "-r", "-y", "64.5"], ["spectrogram", "-r", "-z", "60"],
  ["spectrogram", "-r", "-o"], ["spectrogram", "-t"],
  ["spectrogram", "-r", "-Y"], ["spectrogram", "-r", "-Y", "129"],
  ["spectrogram", "-r", "-Y", "1201"], ["spectrogram", "-r", "-Y", "NaN"],
  ["spectrogram", "-r", "-Y", "550", "-y", "129"],
  ["spectrogram", "-r", "-y", "129", "-Y", "550"]
])("rejects unsupported options without mutation: %j", async (...args) => {
  expect((await run(args)).exitCode).toBe(1);
});

it.each([[Float64Array.of(0), Float64Array.of(0)]])(
  "rejects unsupported multichannel audio", async (...channels) => {
    const result = await run(effect, {}, channels);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("spectrogram supports only mono audio");
  }
);

it.each([
  ["samples", true, "-y"], ["work", true, "-y"], ["bytes", true, "-y"],
  ["samples", false, "-y"], ["work", false, "-y"], ["bytes", false, "-y"],
  ["samples", true, "-Y"], ["work", true, "-Y"], ["bytes", true, "-Y"],
  ["samples", false, "-Y"], ["work", false, "-Y"], ["bytes", false, "-Y"]
] as const)("admits image setup before allocation with one input frame: %s raw=%s %s", async (limit, raw, option) => {
  const { spectrogram } = await import("./spectrogram.js");
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(0)] };
  const { AudioMemory } = await import("./memory.js");
  const allocate = vi.spyOn(AudioMemory.prototype, "allocate");
  const failure = () => { throw new Error("injected limit"); };
  expect(() => spectrogram(pcm, [...(raw ? ["-r"] : []), option, "1200"],
    limit === "samples" ? failure : () => {},
    limit === "work" ? failure : () => {}, limit === "bytes" ? 1 : 100000)).toThrow(/limit/);
  expect(allocate).not.toHaveBeenCalled();
});

it.each([2, 12])("checks cancellation during rendering (check %i)", async (abortAt) => {
  const { spectrogram } = await import("./spectrogram.js");
  const controller = new AbortController();
  const reason = new Error("cancel spectrogram");
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === abortAt) controller.abort(reason);
    check();
  });
  expect(() => spectrogram({ sampleRate: 8000, channels: [new Float64Array(8000)] },
    effect.slice(1), () => {}, () => {}, 100000, controller.signal)).toThrow(reason);
  expect(checks).toBe(abortAt);
});

it("emits valid stored DEFLATE across multiple blocks", async () => {
  const { spectrogram } = await import("./spectrogram.js");
  const { bytes } = spectrogram({ sampleRate: 8000, channels: [new Float64Array(8000)] },
    ["-r", "-x", "1100", "-y", "64"], () => {}, () => {}, 100000);
  const png = Buffer.from(bytes);
  const idat = 8 + 25 + 12 + 255 * 3;
  const length = png.readUInt32BE(idat);
  const expected = Buffer.alloc(1101 * 64, 4);
  for (let row = 0; row < 64; row++) expected[row * 1101] = 0;
  expect(inflateSync(png.subarray(idat + 8, idat + 8 + length))).toEqual(expected);
});

it.each([0, 1, 2, 3].flatMap(deny => [undefined, "Audit A"].map(title => ({ deny, title }))))(
  "accounts for the full annotated raster and releases failed allocations: %j", ({ deny, title }) => {
  let live = 0, allocation = 0;
  const sizes: number[] = [];
  const memory = new AudioMemory({ reserve(bytes) {
    sizes.push(bytes);
    if (++allocation === deny) throw new Error("memory limit");
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram({ sampleRate: 8000, channels: [new Float64Array(800)] },
    ["-x", "100", "-y", "65", ...(title === undefined ? [] : ["-t", title])],
    () => {}, () => {}, 100000, undefined, memory);
  try {
    if (deny) expect(execute).toThrow("memory limit");
    else {
      const output = execute();
      expect(sizes).toEqual([(128 * 3 + 65) * 8, 245 * (title === undefined ? 143 : 163), output.bytes.length]);
      expect(live).toBe(output.bytes.length);
      memory.free([output.bytes]);
    }
    expect(live).toBe(0);
  } finally { memory.release(); }
});
