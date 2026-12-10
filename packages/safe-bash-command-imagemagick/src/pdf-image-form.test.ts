import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["sync", "buffered", "stored"] as const) {
    it.each(["rgb", "gray", "bilevel", "palette", "alpha", "opaque-alpha", "jpeg", "gray-jpeg", "progressive-jpeg", "edited-jpeg", "stripped-jpeg", "truncated-jpeg"])(`${mode} PDF retains %s image form`, async kind => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const data = Uint8Array.from({ length: 8 * 4 * 4 }, (_, i) => i % 4 === 3 ? 255 : i % 8 < 4 ? [240, 20, 30][i % 4]! : [10, 70, 220][i % 4]!);
        if (kind === "gray" || kind === "bilevel") for (let i = 0; i < data.length; i += 4) data.fill(kind === "bilevel" ? (i % 8 ? 255 : 0) : i * 2, i, i + 3);
        if (kind === "alpha") data[3] = 64;
        const jpeg = kind.includes("jpeg"), gray = kind === "gray" || kind === "bilevel" || kind === "gray-jpeg", passthrough = jpeg && kind !== "edited-jpeg" && kind !== "stripped-jpeg" && kind !== "truncated-jpeg";
        let input = encodeImage({ width: 8, height: 4, data, format: "png", space: gray ? "b-w" : "srgb", channels: gray ? 1 : 4, depth: "uchar", density: 72, hasAlpha: kind.includes("alpha"), ...(kind === "stripped-jpeg" ? { properties: { comment: "private source comment" } } : {}) }, { format: jpeg ? "jpeg" : "png", ...(jpeg ? { quality: 80, jpegProgressive: kind === "progressive-jpeg" } : kind === "palette" ? { palette: true } : { pngColorType: gray ? 0 : 6 }) }).data;
        if (kind === "truncated-jpeg") input = input.slice(0, -2);
        files.set("/in", input); await writeFuseFile(filesystem, "/in", input);
        const args = ["/in", ...(kind === "edited-jpeg" ? ["-negate"] : kind === "stripped-jpeg" ? ["-strip"] : []), "/out.pdf"];
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "stored" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = mode === "stored" ? await readFuseFile(filesystem, "/out.pdf") : files.get("/out.pdf")!;
        const images = extractDocumentImages(PdfDocument.load(bytes).cos);
        expect(extractDocumentImages(PdfDocument.load(bytes).cos, { separateMasks: true })).toHaveLength(kind === "alpha" ? 2 : 1);
        expect(images[0]).toMatchObject({ width: 8, height: 4, colorSpace: gray ? "gray" : kind === "palette" ? "index" : "rgb", components: gray || kind === "palette" ? 1 : 3, encoding: passthrough ? "jpeg" : "image" });
        if (passthrough) expect(images[0]!.rawJpegBytes).toEqual(input);
        if (kind === "stripped-jpeg") expect(new TextDecoder().decode(bytes)).not.toContain("private source comment");
        if (!jpeg) expect([...images[0]!.bitmap.data]).toEqual([...decodeImage(input).data]);
        if (kind === "edited-jpeg") expect(images[0]!.bitmap.data[0]).toBe(255 - decodeImage(input).data[0]!);
    });
}
