import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { decodeNetpbmImage, encodePgm, encodePpm } from "./netpbm.js";
import { decodeNetpbmToStorage, encodeNetpbmFromStorage } from "./netpbm-storage.js";
import fixtures from "./pgm-luma.json";

// P2 depth 9–15 samples recorded with ImageMagick 7.1.2-35 Q16-HDRI.
// P3 and depth 8/16 are controls for the existing integer output behavior.
for (const fixture of fixtures) for (const output of fixture.outputs) {
  it.each(["buffered", "retained"])(`${fixture.name} depth ${output.depth}: preserves plain PGM luma through %s encoding`, async mode => {
    const channels = fixture.name === "rgb" ? 3 : 4;
    const maximum = 2 ** output.depth - 1;
    // Repeat the six source pixels across bounded storage transfers.
    const repeats = 86, height = repeats * 2;
    const raster = Buffer.alloc(fixture.samples.length * repeats * (output.depth > 8 ? 2 : 1));
    for (let i = 0; i < fixture.samples.length * repeats; i++) {
      const sample = Math.round(fixture.samples[i % fixture.samples.length]! * maximum / 65535);
      if (output.depth > 8) raster.writeUInt16BE(sample, i * 2);
      else raster[i] = sample;
    }
    // Decode the depth-reduced samples with their fractional Q16 values intact.
    const input = Buffer.concat([Buffer.from(`P7\nWIDTH 3\nHEIGHT ${height}\nDEPTH ${channels}\nMAXVAL ${maximum}\nTUPLTYPE ${channels === 3 ? "RGB" : "RGB_ALPHA"}\nENDHDR\n`), raster]);
    const image = decodeNetpbmImage(input);
    const fs = createMemoryFuseFileSystem();
    const signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    try {
      const stored = mode === "retained" ? await decodeNetpbmToStorage({ size: input.length, async read(position, length) { return input.subarray(position, position + length); } }, storage, signal) : undefined;
      const read = vi.spyOn(storage, "read");
      for (const format of ["pgm", "ppm"] as const) {
        const samples = output[format], row = format === "pgm" ? 3 : 9;
        const expected = `${format === "pgm" ? "P2" : "P3"}\n3 ${height}\n${output.depth <= 8 ? 255 : 65535}\n`
          + (samples.slice(0, row).join(" ") + "\n" + samples.slice(row).join(" ") + "\n").repeat(repeats);
        const chunks: Uint8Array[] = [];
        if (stored) {
          for await (const chunk of encodeNetpbmFromStorage(stored, storage, signal, format, output.depth, true)) chunks.push(chunk);
        } else chunks.push(format === "pgm" ? encodePgm(image, output.depth, true) : encodePpm(image, output.depth, true));
        expect(Buffer.concat(chunks).toString()).toBe(expected);
      }
      if (stored) expect(read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
    } finally { await storage.close(); await fs.destroy(); }
  });
}

it("checks fractional backing ranges, short reads and cancellation before consuming samples", async () => {
  const image = { width: 1, height: 1, position: 0, storedEvaluateSamples: 0, format: "pam" as const,
    depth: "ushort" as const, space: "srgb" as const, channels: 3 as const, density: 72, hasAlpha: false };
  const storage = { read: vi.fn(async () => new Uint8Array(31)), write: vi.fn(async () => {}), allocate: vi.fn(() => 0) };
  const controller = new AbortController();
  const chunks = encodeNetpbmFromStorage(image, storage, controller.signal, "pgm", 12, true);
  expect((await chunks.next()).done).toBe(false);
  await expect(chunks.next()).rejects.toThrow("Truncated Netpbm sample storage");
  expect(storage.read).toHaveBeenCalledWith(0, 32, { signal: controller.signal });
  await expect(encodeNetpbmFromStorage({ ...image, storedEvaluateSamples: -1 }, storage, controller.signal, "pgm", 12, true).next())
    .rejects.toThrow("Invalid Netpbm sample backing");
  controller.abort(new Error("cancelled"));
  await expect(encodeNetpbmFromStorage(image, storage, controller.signal, "pgm", 12, true).next()).rejects.toThrow("cancelled");
  expect(storage.read).toHaveBeenCalledTimes(1);
});
