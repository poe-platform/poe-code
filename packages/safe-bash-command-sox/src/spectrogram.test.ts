import { crc32, inflateSync } from "node:zlib";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); });
const effect = ["spectrogram", "-x", "100", "-y", "64", "-r", "-o", "spectrum.png"];
const previous = Uint8Array.of(1, 2, 3);

async function run(args = ["trim", "0", "8000s", ...effect], limits: Partial<SoxLimits> = {},
  channels = [new Float64Array(8000)]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/spectrum.png", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs,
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
// maps every bin to the same palette entry. Column rounding is not asserted.
it.each([true, false])("preserves silent PCM and emits a valid raw indexed PNG (trim=%s)", async (trim) => {
  const result = await run(trim ? undefined : effect);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.audio)).toEqual({ sampleRate: 8000, channels: [new Float64Array(8000)] });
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
  expect(width).toBeGreaterThan(0);
  expect(width).toBeLessThanOrEqual(100);
  expect(header.readUInt32BE(4)).toBe(64);
  expect([...header.subarray(8)]).toEqual([8, 3, 0, 0, 0]);
  const pixels = inflateSync(chunks.get("IDAT")!);
  expect(pixels.length).toBe((width + 1) * 64);
  const index = pixels[1]!;
  expect(index * 3 + 2).toBeLessThan(chunks.get("PLTE")!.length);
  for (let row = 0; row < 64; row++) {
    expect(pixels[row * (width + 1)]).toBe(0);
    expect(pixels.subarray(row * (width + 1) + 1, (row + 1) * (width + 1))).toEqual(Buffer.alloc(width, index));
  }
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
  const result = await run(undefined, limits, [Float64Array.from({ length: 8000 }, (_, i) => .25 * Math.sin(i))]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("enforces the combined PNG and WAV byte budget", async () => {
  const successful = await run();
  expect(successful.exitCode, successful.stderr).toBe(0);
  const total = successful.audio.length + successful.png.length;
  const rejected = await run(undefined, { maxOutputBytes: total - 1 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("Output byte limit");
  const exact = await run(undefined, { maxOutputBytes: total });
  expect(exact.exitCode, exact.stderr).toBe(0);
});

it.each([
  ["spectrogram", "-r", "-x", "99"], ["spectrogram", "-r", "-y", "63"],
  ["spectrogram", "-r", "-y", "64.5"], ["spectrogram", "-r", "-z", "60"],
  ["spectrogram", "-x", "100", "-y", "64"], ["spectrogram", "-r", "-o"]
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

it.each(["samples", "work", "bytes"])("admits image setup before allocation with one input frame: %s", async (limit) => {
  const { spectrogram } = await import("./spectrogram.js");
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(0)] };
  const { AudioMemory } = await import("./memory.js");
  const allocate = vi.spyOn(AudioMemory.prototype, "allocate");
  const failure = () => { throw new Error("injected limit"); };
  expect(() => spectrogram(pcm, ["-r", "-y", "1200"],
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
