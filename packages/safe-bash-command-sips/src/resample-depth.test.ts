import { expect, it } from "vitest";
import { decodeImage, encodeImage, type RgbaImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli, runSipsCliSync } from "./index.js";

for (const format of ["png", "tiff"] as const) {
  it.each([
    { width: 8, height: 6, constant: false },
    { width: 32, height: 24, constant: false },
    { width: 16, height: 12, constant: false },
    { width: 8, height: 6, constant: true },
    { width: 32, height: 24, constant: true }
  ])(`resamples the entire ${format} ushort plane: %j`, async ({ width, height, constant }) => {
    const data16 = Uint16Array.from({ length: 16 * 12 * 4 }, (_, i) => i % 4 === 3 ? 65535 : constant ? 42123 : Math.floor(i / 4) * 337);
    const source: RgbaImage = { width: 16, height: 12, data16,
      data: Uint8Array.from(data16, value => Math.round(value / 257)),
      format, depth: "ushort", channels: 1, space: "b-w", hasAlpha: false, density: 72 };
    const input = encodeImage(source, { format }).data;
    const args = ["-z", String(height), String(width), "-s", "format", "png", "/in", "--out", "/out"];
    const files = new Map([["/in", input]]);
    expect(await runSipsCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
    const buffered = decodeImage(files.get("/out")!);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", input);
    expect(await runSipsCli(args, { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    const retained = decodeImage(await readFuseFile(fs, "/out"));
    expect(retained).toMatchObject({ width, height, depth: "ushort", channels: 1 });
    expect(retained.data16).toEqual(buffered.data16);
    expect(retained.data16).toHaveLength(width * height * 4);
    if (constant) {
      expect(Array.from(retained.data16!)).toEqual(Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 65535 : 42123));
    } else if (width === 16) {
      expect(retained.data16).toEqual(data16);
    } else {
      expect(retained.data16![(width * height - 1) * 4]).toBeGreaterThan(58000);
      expect(retained.data16![0]).toBeLessThan(4000);
      for (let y = 2; y < height; y++) expect(retained.data16![y * width * 4]).toBeGreaterThan(retained.data16![(y - 1) * width * 4]!);
    }
    const syncFiles = new Map([["/in", input]]);
    expect(runSipsCliSync(args, syncFiles)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(decodeImage(syncFiles.get("/out")!).data16).toEqual(retained.data16);
    expect(await readFuseFile(fs, "/in")).toEqual(input);
  });
}
