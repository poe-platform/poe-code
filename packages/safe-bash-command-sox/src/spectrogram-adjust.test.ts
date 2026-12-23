import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { spectrogram } from "./spectrogram.js";

const pcm = { sampleRate: 8000, channels: [Float64Array.from({ length: 1600 }, (_, i) =>
  Math.trunc(8192 * Math.sin(2 * Math.PI * 1000 * i / 8000)) / 32768)] };
const options = ["-r", "-x", "100", "-y", "65"];

async function run(adjust: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(pcm, { bitsPerSample: 16 });
  expect(createHash("sha256").update(input.subarray(44)).digest("hex"))
    .toBe("0d5b7f439922ee17955f18274bc0b4f4df44b0e7907a92227a8f68d7dad66af3");
  await writeFuseFile(fs, "/in.wav", input);
  const errors: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", "in.wav", "-b", "16", "out.wav", "spectrogram", ...options, ...adjust, "-o", "out.png"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { errors.push(bytes); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  if (result.exitCode !== 0) {
    await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
    await expect(readFuseFile(fs, "/out.png")).rejects.toThrow();
    return { ...result, stderr: Buffer.concat(errors).toString(), png: Buffer.alloc(0) };
  }
  expect(decodePcm(await readFuseFile(fs, "/out.wav"))).toEqual(decodePcm(input));
  return { ...result, stderr: Buffer.concat(errors).toString(), png: Buffer.from(await readFuseFile(fs, "/out.png")) };
}

// Recorded Ubuntu SoX 14.4.2 RGB hashes; compression bytes are deliberately excluded.
it.each([
  { adjust: ["-w", "Kaiser"], hash: "38147f7dfbf92eba4d4d7c12f1db3d68d201af85c3deef8b329ba5fc565ff4c7" },
  { adjust: ["-w", "Kaiser", "-W", "0"], hash: "38147f7dfbf92eba4d4d7c12f1db3d68d201af85c3deef8b329ba5fc565ff4c7" },
  { adjust: ["-w", "Kaiser", "-W", "4"], hash: "723dec0e92fa1b79369763bac18483472e8d0555e3bd479d9f0d580c47c852f3" },
  { adjust: ["-W", "4", "-w", "Kaiser"], hash: "723dec0e92fa1b79369763bac18483472e8d0555e3bd479d9f0d580c47c852f3" },
  { adjust: ["-w", "Kaiser", "-W", "-10"], hash: "de5bbd52b0e0c5933e1f17305bf1f55f7b9433057dc8b4fcb1c511f852cbffe4" },
  { adjust: ["-w", "Kaiser", "-W", "10"], hash: "22b114cc5ed654cae86c6836acfc3c5cef0b0c6aae0637c6e93cacff8f6aeeb3" },
  { adjust: ["-w", "Kaiser", "-W", "0.5"], hash: "3d8c30f3971c4cf076012f38022145125533419bc2070aa1e5cd1cc50a5689ee" },
  { adjust: ["-w", "Dolph", "-W", "4"], hash: "e186a96ebfe4cea01a55280b7686a12cdfb37af787390a1a6079246bd1b25750" },
  { adjust: ["-w", "Kaiser", "-W", "4", "-X", "100"], width: 20, hash: "451e6acb1e7195a9fbaa5c4e8f475fb9383420395711b282b3bbdcc23ec1d35a" }
])("matches native adjusted window pixels and unchanged PCM: $adjust", async ({ adjust, hash, width = 100 }) => {
  const result = await run(adjust);
  expect(result.exitCode, result.stderr).toBe(0);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset < result.png.length;) {
    const size = result.png.readUInt32BE(offset);
    chunks.set(result.png.toString("ascii", offset + 4, offset + 8), result.png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const header = chunks.get("IHDR")!;
  expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([width, 65]);
  const raster = inflateSync(chunks.get("IDAT")!);
  const palette = chunks.get("PLTE")!;
  const rgb = Buffer.concat(Array.from({ length: 65 }, (_, y) => {
    expect(raster[y * (width + 1)]).toBe(0);
    return Buffer.concat(Array.from(raster.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)),
      index => palette.subarray(index * 3, index * 3 + 3)));
  }));
  expect(createHash("sha256").update(rgb).digest("hex")).toBe(hash);
});

it.each(["", "-10.1", "10.1", "NaN", "Infinity", "invalid"])(
  "rejects invalid window adjustment %j without publishing output", async value => {
    const result = await run(["-w", "Kaiser", "-W", value]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("spectrogram -W");
  }
);

it("rejects a missing adjustment before allocating image storage", () => {
  expect(() => spectrogram(pcm, [...options, "-W"], () => {}, () => {}, 100000))
    .toThrow("spectrogram -W");
});

it.each([{ maxSamples: 1599 }, { maxWorkSamples: 3201 }, { maxOutputBytes: 100 }, { maxFiles: 1 }])(
  "preserves command limits with adjusted Kaiser: %j", async limits => {
    const result = await run(["-w", "Kaiser", "-W", "4"], limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
  }
);

it.each(["success", "memory", "work", "cancel"])("releases adjusted window storage after %s", mode => {
  let live = 0, work = 0;
  const controller = new AbortController();
  const reason = new Error("stop adjusted window");
  const memory = new AudioMemory({ reserve(bytes) {
    if (mode === "memory" && live + bytes > 10000) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  const execute = () => spectrogram(pcm, [...options, "-w", "Kaiser", "-W", "4"], () => {}, amount => {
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
