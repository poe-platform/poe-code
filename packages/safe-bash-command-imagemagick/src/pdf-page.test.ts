import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["sync", "map", "retained"] as const) {
  it(`${mode} preserves each image's PDF page geometry`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFileSystem();
    const args = ["-size", "3x2", "(", "-page", "A4", "xc:red", ")", "(", "-page", "Letter", "xc:blue", ")", "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "map" ? files : { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const bytes = mode === "retained" ? await filesystem.readFile("/out.pdf") : files.get("/out.pdf")!;
    const doc = PdfDocument.load(bytes);
    expect(doc.pageCount).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 595, height: 842 });
    expect(doc.getPage(1).getSize()).toEqual({ width: 612, height: 792 });
  });
  it.each([
    ["A4", 595, 842, 0, 0],
    ["Letter", 612, 792, 0, 0],
    ["400x400+50+20", 400, 400, 50, 20],
    [undefined, 30, 15, 0, 0],
  ] as const)(`${mode} writes PDF page %s`, async (geometry, width, height, x, y) => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFileSystem();
    const args = ["-size", "30x15", "xc:red", ...(geometry ? ["-page", geometry] : []), "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "map" ? files : { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const bytes = mode === "retained" ? await filesystem.readFile("/out.pdf") : files.get("/out.pdf")!;
    const page = PdfDocument.load(bytes).getPage(0);
    expect([page.width, page.height]).toEqual([width, height]);
    const rendered = decodeImage(bytes);
    const pixel = (px: number, py: number) => Array.from(rendered.data.subarray((py * width + px) * 4, (py * width + px) * 4 + 3));
    expect(pixel(x + 5, height - y - 5)).toEqual([255, 0, 0]);
    if (geometry) expect(pixel(width - 1, 0)).toEqual([255, 255, 255]);
  });
  it(`${mode} keeps paper dimensions and offsets in points at higher density`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFileSystem();
    const args = ["-size", "30x15", "xc:red", "-density", "144", "-page", "40x40+5+2", "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "map" ? files : { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const bytes = mode === "retained" ? await filesystem.readFile("/out.pdf") : files.get("/out.pdf")!;
    const rendered = decodeImage(bytes);
    expect([rendered.width, rendered.height]).toEqual([40, 40]);
    const pixel = (x: number, y: number) => Array.from(rendered.data.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 3));
    expect(pixel(6, 35)).toEqual([255, 0, 0]);
    expect(pixel(22, 35)).toEqual([255, 255, 255]);
    expect(pixel(6, 25)).toEqual([255, 255, 255]);
  });
}
