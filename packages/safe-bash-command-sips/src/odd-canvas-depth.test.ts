import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, encodeImage, type RgbaImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { performImage, runImageSteps } from "./image-backend.js";
import { StoredSipsImages } from "./stored-image-backend.js";
import { runSipsCli, runSipsCliSync } from "./index.js";

for (const retained of [false, true]) {
  for (const channels of [1, 2, 3, 4] as const) {
    it.each([
      ["-c", 5, 5], ["-c", 6, 5], ["-c", 5, 6],
      ["-p", 13, 13], ["-p", 10, 13], ["-p", 13, 10],
    ] as const)(`preserves PNG16 centered %s %i %i (channels=${channels}, retained=${retained})`, async (action, height, width) => {
      const hasAlpha = channels % 2 === 0;
      const data16 = Uint16Array.from({ length: 10 * 10 * 4 }, (_, index) => {
        const pixel = Math.floor(index / 4), channel = index % 4;
        if (channel === 3) return hasAlpha ? 32123 : 65535;
        return channels < 3 || channel === 0 ? 2570 * (pixel % 10) + 101
          : channel === 1 ? 2570 * Math.floor(pixel / 10) + 101 : 12951;
      });
      const source: RgbaImage = { width: 10, height: 10, format: "png", depth: "ushort", channels,
        hasAlpha, space: channels < 3 ? "grey16" : "rgb16", density: 72,
        data16, data: Uint8Array.from(data16, value => Math.round(value / 257)) };
      const input = encodeImage(source, {}).data;
      const args = [action, String(height), String(width), "/in.png", "--out", "/out.png"];
      let output: Uint8Array;
      if (retained) {
        const filesystem = createMemoryFuseFileSystem();
        await writeFuseFile(filesystem, "/in.png", input);
        expect(await runSipsCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
        output = await readFuseFile(filesystem, "/out.png");
        expect(await readFuseFile(filesystem, "/in.png")).toEqual(input);
      } else {
        const files = new Map([["/in.png", input]]);
        expect(await runSipsCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        output = files.get("/out.png")!;
      }
      expect(output[24]).toBe(16);
      const actual = decodeImage(output);
      expect(actual).toMatchObject({ width, height, depth: "ushort", channels, hasAlpha });
      // Half-pixel centers average two or four neighboring samples. Integral
      // centers use one sample; default borders are black or transparent.
      const expected = Uint16Array.from({ length: width * height * 4 }, (_, index) => {
        const pixel = Math.floor(index / 4), channel = index % 4;
        const x = pixel % width + (10 - width) / 2, y = Math.floor(pixel / width) + (10 - height) / 2;
        const xs = Number.isInteger(x) ? [x] : [Math.floor(x), Math.ceil(x)];
        const ys = Number.isInteger(y) ? [y] : [Math.floor(y), Math.ceil(y)];
        let total = 0;
        for (const sy of ys) for (const sx of xs) {
          total += sx < 0 || sx >= 10 || sy < 0 || sy >= 10
            ? channel === 3 && !hasAlpha ? 65535 : 0
            : data16[(sy * 10 + sx) * 4 + channel]!;
        }
        return Math.round(total / (xs.length * ys.length));
      });
      expect(actual.data16).toEqual(expected);
    });
  }
}

it("keeps low bits in the synchronous centered crop", () => {
  const samples = Uint16Array.from({ length: 10 * 10 * 4 }, (_, index) => {
    const pixel = Math.floor(index / 4);
    return [2570 * (pixel % 10) + 101, 2570 * Math.floor(pixel / 10) + 101, 12951, 65535][index % 4]!;
  });
  const input = encodeImage({ width: 10, height: 10, format: "png", depth: "ushort", channels: 3,
    hasAlpha: false, space: "rgb16", density: 72, data16: samples,
    data: Uint8Array.from(samples, value => Math.round(value / 257)) }, {}).data;
  const files = new Map([["/in.png", input]]);
  expect(runSipsCliSync(["-c", "5", "5", "/in.png", "--out", "/out.png"], files)).toMatchObject({ exitCode: 0 });
  expect(decodeImage(files.get("/out.png")!).data16?.slice(0, 4)).toEqual(Uint16Array.of(6526, 6526, 12951, 65535));
});


it("interpolates PNG16 across storage pages with bounded transfers", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const context = { fs, cwd: "/", env: {}, signal };
  const pixels = new PagedStorage(context, 2), payloads = new PagedStorage(context, 2);
  const images = new StoredSipsImages(pixels, payloads, signal, fs, "/");
  try {
    const data16 = new Uint16Array(1026 * 2 * 4).fill(32123);
    const bytes = encodeImage({ width: 1026, height: 2, format: "png", depth: "ushort", channels: 4,
      hasAlpha: true, space: "rgb16", density: 72, data16,
      data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
    const input = await decodeImageToStorage({ size: bytes.length,
      read: async (position, length) => bytes.slice(position, position + length) }, pixels, signal);
    const reads = vi.spyOn(pixels, "read"), writes = vi.spyOn(pixels, "write");
    const payloadReads = vi.spyOn(payloads, "read"), payloadWrites = vi.spyOn(payloads, "write");
    const output = await runImageSteps(performImage(images.backend.oddCanvas(input, 1026, 2, 1027, 3, { r: 0, g: 0, b: 0, alpha: 0 })), signal);
    expect(output).toMatchObject({ width: 1027, height: 3, depth: "ushort" });
    expect("storedData16" in output).toBe(true);
    for (const calls of [reads.mock.calls, payloadReads.mock.calls]) {
      expect(calls.length).toBeGreaterThan(0);
      expect(Math.max(...calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    }
    for (const calls of [writes.mock.calls, payloadWrites.mock.calls]) {
      expect(calls.length).toBeGreaterThan(0);
      expect(Math.max(...calls.map(([, data]) => data.length))).toBeLessThanOrEqual(4096);
    }
    if (!("storedData16" in output)) throw new Error("Expected retained samples");
    for (const x of [1, 511, 512, 1025]) {
      const sample = await pixels.read(output.storedData16!.position + (1027 + x) * 8, 8);
      expect(new Uint16Array(sample.buffer, sample.byteOffset, 4)).toEqual(new Uint16Array(4).fill(32123));
    }
  } finally {
    images.close();
    await pixels.close();
    await payloads.close();
  }
});
