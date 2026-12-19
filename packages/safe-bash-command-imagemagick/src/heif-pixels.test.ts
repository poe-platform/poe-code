import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";
import rows from "./fixtures/image-ast/heif/depth-rgb.json" with { type: "json" };

// Exact recorded ImageMagick 7.1.2-37 Q8 pixels; HEIC import matches 7.1.2-35.
for (const depth of [8, 10, 12] as const) for (const mode of ["sync", "retained"] as const) {
  it(`exports ${depth}-bit HEIC as exact 8-bit RGBA (${mode})`, async () => {
    const input = readFileSync(new URL(`./fixtures/image-ast/heif/depth${depth}.heic`, import.meta.url));
    const files = new Map<string, Uint8Array>([["/in.heic", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.heic", input);
    for (const operation of [[], ["-flip"], ["-flop"], ["-crop", "9x7+2+3", "+repage"]]) {
      const args = ["/in.heic", ...operation, "-depth", "8", "rgba:/out"];
      const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, { filesystem, cwd: "/" });
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const colors = operation.includes("-crop") ? rows[depth].slice(3, 10)
        : operation.includes("-flip") ? [...rows[depth]].reverse() : rows[depth];
      const width = operation.includes("-crop") ? 9 : 64;
      const expected = Uint8Array.from(colors.flatMap(rgb => Array.from({ length: width }, () => [...rgb, 255]).flat()));
      const output = mode === "sync" ? files.get("/out")! : await readFuseFile(filesystem, "/out");
      expect(output).toEqual(expected);
    }
  });
}

for (const mode of ["sync", "retained"] as const) {
  it(`preserves 12-bit HEIC clean-aperture colors (${mode})`, async () => {
    const input = readFileSync(new URL("./fixtures/image-ast/heif/depth12-aperture.heic", import.meta.url));
    const files = new Map<string, Uint8Array>([["/in.heic", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.heic", input);
    for (const operation of [[], ["-auto-orient"], ["-flop"]]) {
      const args = ["/in.heic", ...operation, "-crop", "9x7+2+3", "+repage", "-depth", "8", "rgba:/out"];
      const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, { filesystem, cwd: "/" });
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const output = mode === "sync" ? files.get("/out")! : await readFuseFile(filesystem, "/out");
      expect(output).toEqual(Uint8Array.from(Array.from({ length: 63 }, () => [64, 128, 192, 255]).flat()));
    }
  });
}

for (const depth of [10, 12] as const) for (const mode of ["sync", "retained"] as const) {
  it(`exports original ${depth}-bit HEIC samples at 16 bits (${mode})`, async () => {
    const input = readFileSync(new URL(`./fixtures/image-ast/heif/depth${depth}.heic`, import.meta.url));
    const files = new Map<string, Uint8Array>([["/in.heic", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.heic", input);
    const args = ["/in.heic", "-depth", "16", "-endian", "LSB", "rgba:/out"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = mode === "sync" ? files.get("/out")! : await readFuseFile(filesystem, "/out");
    const samples = new Uint16Array(new Uint8Array(output).buffer);
    expect(samples.length).toBe(64 * 64 * 4);
    // Source RGB samples are left-aligned, with opaque alpha at the full range.
    expect([...samples.slice(0, 4)]).toEqual(depth === 10
      ? [8320, 16576, 24768, 65535] : [8352, 16592, 24752, 65535]);
    const expected = Uint8Array.from(rows[depth].flatMap(rgb => Array.from({ length: 64 }, () => [...rgb, 255]).flat()));
    expect(Uint8Array.from(samples, value => Math.round(value / 257))).toEqual(expected);
    expect([...samples].every((value, index) => index % 4 === 3 ? value === 65535 : value % (2 ** (16 - depth)) === 0)).toBe(true);
  });
}
