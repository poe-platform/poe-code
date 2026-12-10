import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["sync", "map", "retained"] as const) {
  it(`${mode} preserves each image's PDF page geometry`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-size", "1000x500", "(", "-page", "A4", "xc:red", ")", "(", "-page", "Letter", "xc:blue", ")", "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.pdf") : files.get("/out.pdf")!;
    const doc = PdfDocument.load(bytes);
    expect(doc.pageCount).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 595, height: 842 });
    expect(doc.getPage(1).getSize()).toEqual({ width: 612, height: 792 });
    const images = extractDocumentImages(doc.cos).filter(image => image.type === "image");
    expect(images).toHaveLength(2);
    for (const [index, [width, height]] of [[595, 298], [612, 306]].entries()) {
      expect(images[index]!.xPpi).toBeCloseTo(1000 * 72 / width!, 4);
      expect(images[index]!.yPpi).toBeCloseTo(500 * 72 / height!, 4);
    }
  });
  it.each([
    ["A4", 595, 842, 0, 0],
    ["Letter", 612, 792, 0, 0],
    ["400x400+50+20", 400, 400, 50, 20],
    [undefined, 30, 15, 0, 0],
  ] as const)(`${mode} writes PDF page %s`, async (geometry, width, height, x, y) => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-size", "30x15", "xc:red", ...(geometry ? ["-page", geometry] : []), "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.pdf") : files.get("/out.pdf")!;
    const page = PdfDocument.load(bytes).getPage(0);
    expect([page.width, page.height]).toEqual([width, height]);
    const rendered = decodeImage(bytes);
    const pixel = (px: number, py: number) => Array.from(rendered.data.subarray((py * width + px) * 4, (py * width + px) * 4 + 3));
    expect(pixel(x + 5, height - y - 5)).toEqual([255, 0, 0]);
    if (geometry) expect(pixel(width - 1, 0)).toEqual([255, 255, 255]);
  });
  it(`${mode} scales paper dimensions with density while keeping offsets in points`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-size", "30x15", "xc:red", "-density", "144", "-page", "40x40+5+2", "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.pdf") : files.get("/out.pdf")!;
    const rendered = decodeImage(bytes);
    expect([rendered.width, rendered.height]).toEqual([20, 20]);
    const pixel = (x: number, y: number) => Array.from(rendered.data.subarray((y * 20 + x) * 4, (y * 20 + x) * 4 + 3));
    expect(pixel(6, 15)).toEqual([255, 0, 0]);
    expect(pixel(2, 15)).toEqual([255, 255, 255]);
    expect(pixel(6, 5)).toEqual([255, 255, 255]);
  });
}
