import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";

const options = ["-r", "-x", "100", "-y", "65"];
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const samples = (frames: number) => Float64Array.from({ length: frames }, (_, i) =>
  Math.trunc((.1 + .6 * i / (frames - 1)) * (10000 * Math.sin(2 * Math.PI * 1000 * i / 8000) +
    3000 * Math.sin(2 * Math.PI * 1500 * i / 8000))) / 32768);

async function run(level: string[], frames = 800, limits: Partial<SoxLimits> = {}, raw = true) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [samples(frames)] }, { bitsPerSample: 16 });
  expect(hash(input.subarray(44))).toBe(frames === 128
    ? "0a5ecd0a0f95f7d83e23e5566ed1c3034e319508a32d10a9187a3bd1f3c2648b"
    : "4ea12cced3bf29371c28ec2adab95faded60ba2ec603ef7a81f2c0da9a3f8d1e");
  await writeFuseFile(fs, "/in.wav", input);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  const errors: Uint8Array[] = [];
  let live = 0;
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options.filter(option => raw || option !== "-r"), "-o", "out.png", ...level],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { errors.push(bytes); } },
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
  return { ...result, stderr: Buffer.concat(errors).toString(), png, audio };
}

function readPixels(png: Buffer): Buffer {
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    expect(png.readUInt32BE(offset + 8 + size)).toBe(crc32(png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const palette = chunks.get("PLTE")!;
  const raster = inflateSync(chunks.get("IDAT")!);
  const pixels = Buffer.concat(Array.from({ length: height }, (_, y) => {
    expect(raster[y * (width + 1)]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)),
      index => palette.subarray(index * 3, index * 3 + 3)));
  }));
  return pixels;
}

// Recorded Ubuntu SoX 14.4.2 RGB hashes for the mixed-tone rising envelope.
// Compare all decoded pixels, independent of PNG compression.
it.each([
  { frames: 128, level: "0", rgb: "0c47140fd9d8d7c08d3a4cf935cfe278f4c298d1effefc9514eea3e620eee262" },
  { frames: 128, level: "-30", rgb: "2e32bc065b4700c40a4b09a877f79517a85a8c70986478db65573c42a233bd68" },
  { frames: 800, level: "0", rgb: "0563caef3c81ff1ab6a1d7c83de2d7d5a9f6376a5b9087d201edfe286e0c0914" },
  { frames: 800, level: "-30", rgb: "d586bb5696bd84d3fdde01de0a80da0cc800fd7259b268a55bb665ee3b1acbf8" }
])("matches native maximum display level: $frames frames, -Z $level", async ({ frames, level, rgb }) => {
  const result = await run(["-Z", level], frames);
  expect(result.exitCode, result.stderr).toBe(0);
  expect([result.png.readUInt32BE(16), result.png.readUInt32BE(20)]).toEqual([100, 65]);
  expect(hash(readPixels(result.png))).toBe(rgb);
});

it.each([
  { args: ["-Z", "-30"], raw: false, rgb: "581c69058ea2adaa1308212c511af6b1122ea902c83855f133e5dc352fec3721" },
  { args: ["-Z", "10"], raw: false, rgb: "14e9914dd175444bc6eba9faea6c64215e850f3f5f48e4c456a75a53d7d3209d" },
  { args: ["-w", "Kaiser", "-Z", "-30"], raw: true, rgb: "d81aa896793d54660d818e9207d59c88e993cf686b0c3a0daad163899b81a76a" },
  { args: ["-w", "Dolph", "-Z", "-30"], raw: true, rgb: "ce5182cae56a9ba56eff3759e1e826b515410b4652ebfd8b0cf336218554da34" }
])("matches native scale labels and level-dependent windows: $args raw=$raw", async ({ args, raw, rgb }) => {
  const result = await run(args, 800, undefined, raw);
  expect(result.exitCode, result.stderr).toBe(0);
  expect([result.png.readUInt32BE(16), result.png.readUInt32BE(20)]).toEqual(raw ? [100, 65] : [244, 143]);
  expect(hash(readPixels(result.png))).toBe(rgb);
});

it.each([[], [""], ["-100.1"], ["100.1"], ["NaN"], ["Infinity"], ["invalid"]])(
  "rejects invalid maximum display level %j without changing outputs", async (...value) => {
    const result = await run(["-Z", ...value]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("spectrogram -Z");
  }
);

it.each(["-100", "100"])("accepts maximum display level boundary %s", async level => {
  const result = await run(["-Z", level]);
  expect(result.exitCode, result.stderr).toBe(0);
});

it("keeps silence black with a lowered maximum and the default 120 dB range", () => {
  const result = spectrogram({ sampleRate: 8000, channels: [new Float64Array(800)] },
    [...options, "-Z", "-30"], () => {}, () => {}, 100000);
  const png = Buffer.from(result.bytes);
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([100, 65]);
  expect(readPixels(png)).toEqual(Buffer.alloc(100 * 65 * 3));
});

it.each([[[], ["-Z", "0"]], [["-Z", "-30"], ["-Z", "-30.9"]]])(
  "preserves native default and integer level conversion: %j", async (left, right) => {
    const expected = await run(left), actual = await run(right);
    expect(expected.exitCode, expected.stderr).toBe(0);
    expect(actual.exitCode, actual.stderr).toBe(0);
    expect(actual.png).toEqual(expected.png);
  }
);

it.each([{ maxSamples: 799 }, { maxWorkSamples: 1601 }, { maxOutputBytes: 100 }, { maxFiles: 1 }])(
  "preserves limits with a shifted display level: %j", async limits => {
    const result = await run(["-Z", "-30"], 800, limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it("enforces the exact combined PNG and WAV byte budget", async () => {
  const result = await run(["-Z", "-30"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const total = result.audio.length + result.png.length;
  expect((await run(["-Z", "-30"], 800, { maxOutputBytes: total })).exitCode).toBe(0);
  const denied = await run(["-Z", "-30"], 800, { maxOutputBytes: total - 1 });
  expect(denied.exitCode).toBe(1);
  expect(denied.stderr).toContain("Output byte limit");
});

it.each(["success", "memory", "work", "cancel"])("releases shifted-level storage after %s", mode => {
  let live = 0, work = 0;
  const controller = new AbortController();
  const reason = new Error("stop spectrogram");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram({ sampleRate: 8000, channels: [samples(800)] },
    [...options, "-Z", "-30"], () => {}, amount => {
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
