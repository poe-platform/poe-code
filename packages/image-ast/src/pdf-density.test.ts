import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";

import { encodeImage, tryImageFile, type ImageMetadata } from "./index.js";

for (const retained of [false, true]) {
    for (const { resolution, density, size } of [
        { density: 144, size: [15, 7.5] },
        { resolution: { x: 144, y: 72, unit: "inch" }, density: 144, size: [15, 15] },
        { resolution: { x: 100, y: 50, unit: "cm" }, density: 254, size: [30 * 72 / 254, 15 * 72 / 127] },
        { resolution: { x: 10000, y: 5000, unit: "meter" }, density: 254, size: [30 * 72 / 254, 15 * 72 / 127] },
        { resolution: { x: 144, y: 72, unit: "unknown" }, density: 144, size: [15, 15] },
        { resolution: { x: 0, y: 144, unit: "inch" }, density: 0, size: [30, 15] },
        { resolution: { x: 144, y: 0, unit: "inch" }, density: 144, size: [30, 15] },
        { resolution: { x: 0, y: 0, unit: "inch" }, density: 0, size: [30, 15] },
    ] satisfies { resolution?: ImageMetadata["resolution"]; density: number; size: number[] }[]) {
        it(`preserves PDF physical size from stored resolution (${resolution?.unit ?? "density"}, ${density}, retained=${retained})`, async () => {
            const image = { width: 30, height: 15, format: "png" as const, space: "srgb" as const,
                channels: 3 as const, depth: "uchar" as const, hasAlpha: false, density, ...(resolution ? { resolution } : {}) };
            const data = new Uint8Array(30 * 15 * 4).fill(255);
            let bytes: Uint8Array;
            if (retained) {
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await tryImageFile({ image: { ...image, position: 0 }, storage: {
                    allocate() { throw new Error("unexpected allocation"); },
                    async write() { throw new Error("unexpected write"); },
                    async read(position, length) { return data.subarray(position, position + length); },
                }, async close() {} }, "/output.pdf", { filesystem:fs, workingDirectory: "/" }, { format: "pdf" });
                bytes = await readFuseFile(fs, "/output.pdf");
            } else bytes = encodeImage({ ...image, data }, { format: "pdf" }).data;
            const document = PdfDocument.load(bytes), page = document.getPage(0);
            expect(page.width).toBeCloseTo(size[0]!, 4);
            expect(page.height).toBeCloseTo(size[1]!, 4);
            const embedded = extractDocumentImages(document.cos).find(entry => entry.type === "image")!;
            expect(embedded.width).toBe(30);
            expect(embedded.height).toBe(15);
            expect(embedded.xPpi).toBeCloseTo(30 * 72 / size[0]!, 3);
            expect(embedded.yPpi).toBeCloseTo(15 * 72 / size[1]!, 3);
        });
    }
}
