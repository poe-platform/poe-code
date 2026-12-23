import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";
import reference from "./spectrogram-alternative-reference.json" with { type: "json" };

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const samples = (frames: number, silent: boolean) => Float64Array.from({ length: frames }, (_, i) =>
  silent ? 0 : Math.trunc((.1 + .6 * i / (frames - 1)) *
    (10000 * Math.sin(2 * Math.PI * 1000 * i / 8000) + 3000 * Math.sin(2 * Math.PI * 1500 * i / 8000))) / 32768);

async function run(frames = 128, silent = false, flags = ["-r", "-A"], limits: Partial<SoxLimits> = {},
  memoryLimit = Infinity, deny = -1) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [samples(frames, silent)] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/out.png", previous);
  const stderr: Uint8Array[] = [], releases: number[] = [];
  let live = 0, peak = 0, requests = 0;
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", "-x", "100", "-y", "65", ...flags, "-o", "out.png"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes: number) {
      if (requests++ === deny || live + bytes > memoryLimit) throw new Error("memory limit exceeded");
      const index = releases.push(0) - 1;
      live += bytes;
      peak = Math.max(peak, live);
      return () => { releases[index]!++; live -= bytes; };
    } }
  } as unknown as CommandContext);
  expect(live).toBe(0);
  expect(releases.every(count => count === 1)).toBe(true);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const audio = await readFuseFile(fs, "/out.wav"), png = Buffer.from(await readFuseFile(fs, "/out.png"));
  if (result.exitCode) {
    expect(audio).toEqual(previous);
    expect(png).toEqual(Buffer.from(previous));
  } else expect(decodePcm(audio)).toEqual(decodePcm(input));
  return { ...result, stderr: Buffer.concat(stderr).toString(), input, audio, png, peak, requests };
}

it.each(reference.cases)("matches every recorded native RGB pixel and preserves PCM: $name", async fixture => {
  const result = await run(fixture.frames, fixture.silent, fixture.flags);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(hash(result.input.subarray(44))).toBe(fixture.inputSha256);
  expect(result.png.readUInt32BE(16)).toBe(fixture.width);
  expect(result.png.readUInt32BE(20)).toBe(fixture.height);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < result.png.length;) {
    const size = result.png.readUInt32BE(offset);
    expect(result.png.readUInt32BE(offset + 8 + size)).toBe(crc32(result.png.subarray(offset + 4, offset + 8 + size)));
    chunks.set(result.png.toString("ascii", offset + 4, offset + 8), result.png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const palette = chunks.get("PLTE")!;
  expect(hash(palette)).toBe(fixture.paletteSha256);
  const raster = inflateSync(chunks.get("IDAT")!);
  const colors = new Set<string>();
  const rgb = Buffer.concat(Array.from({ length: fixture.height }, (_, y) => {
    expect(raster[y * (fixture.width + 1)]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * (fixture.width + 1) + 1, (y + 1) * (fixture.width + 1)), index => {
      const color = palette.subarray(index * 3, index * 3 + 3);
      colors.add(color.toString("hex"));
      return color;
    }));
  }));
  expect(hash(rgb)).toBe(fixture.rgbSha256);
  expect(colors.size).toBe(fixture.colors);
});

it.each([{ maxSamples: 129 }, { maxWorkSamples: 20000 }, { maxOutputBytes: 100 }, { maxFiles: 1 }])(
  "preserves existing outputs on resource exhaustion: %j", async limits => {
    const result = await run(128, false, ["-r", "-A"], limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it("admits exact byte and shared-memory budgets and rejects insufficient budgets without writing", async () => {
  const successful = await run();
  expect(successful.exitCode, successful.stderr).toBe(0);
  const maxOutputBytes = successful.audio.length + successful.png.length;
  expect((await run(128, false, ["-r", "-A"], { maxOutputBytes }, successful.peak)).exitCode).toBe(0);
  for (const result of [await run(128, false, ["-r", "-A"], { maxOutputBytes: maxOutputBytes - 1 }),
    await run(128, false, ["-r", "-A"], {}, successful.peak - 1)]) {
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
  for (let deny = 0; deny < successful.requests; deny++) {
    const rejected = await run(128, false, ["-r", "-A"], {}, Infinity, deny);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain("memory limit exceeded");
  }
});

it.each(["before", "during"])("honors cancellation %s rendering and releases reservations", when => {
  const controller = new AbortController(), reason = new Error("stop spectrogram");
  let live = 0, work = 0;
  const memory = new AudioMemory({ reserve(bytes) {
    live += bytes;
    return () => { live -= bytes; };
  } });
  if (when === "before") controller.abort(reason);
  try {
    expect(() => spectrogram({ sampleRate: 8000, channels: [samples(800, false)] },
      ["-r", "-A", "-x", "100", "-y", "65"], () => {}, amount => {
        work += amount;
        if (work > 100000) controller.abort(reason);
      }, 100000, controller.signal, memory)).toThrow(reason);
    expect(live).toBe(0);
  } finally { memory.release(); }
});
