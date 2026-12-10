import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import { PdfDocument, dictGet, type PdfCosStream } from "@poe-code/pdf-ast";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage, encodeImage } from "./portable.js";
import { encodePdfFromStorage } from "./codecs/pdf-storage.js";
import type { RgbaImage } from "./ast.js";
const profiles: Record<string, string> = JSON.parse(readFileSync(new URL("../../safe-bash-command-imagemagick/src/icc-conversion-fixtures.json", import.meta.url), "utf8"));

// Apache PDFBox, Apache-2.0, commit 289a0b2c5bb15f5657ec8caa12da34532bf72cb9:
// pdfbox/src/test/resources/org/apache/pdfbox/pdmodel/graphics/image/png_rgb_romm_16bit.png
const input = readFileSync(new URL("./fixtures/png_rgb_romm_16bit.png", import.meta.url));
const original = decodeImage(input);

it("uses the reported 16-bit ROMM PNG and original ICC profile", () => {
    expect(createHash("sha256").update(input).digest("hex")).toBe("266173c040be3cc82993c0a844b397628b624b6b127b8c3897b3eeb53a78315a");
    expect(original).toMatchObject({ width: 100, height: 100, depth: "ushort" });
    expect(createHash("sha256").update(original.icc!).digest("hex")).toBe("c45658e610ccebb3245b4f21709d832ddfbe4790bf3724edb438a99c359f5830");
});

for (const mode of ["buffered", "stored"] as const) {
    it(`${mode} PDF preserves each page's ICC color space, palette base, masks and JPEG bytes`, async () => {
        const { data16: ignoredSamples, ...preview } = original;
        const rgb: RgbaImage = { ...preview, width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 128, 255, 255), depth: "uchar", density: 144, resolution: { x: 144, y: 144, unit: "inch" } };
        const gray: RgbaImage = { ...rgb, space: "b-w", channels: 1, data: Uint8Array.of(100, 100, 100, 255, 200, 200, 200, 255), icc: new Uint8Array(Buffer.from(profiles["default_gray.icc"], "base64")) };
        const jpeg = encodeImage(rgb, { format: "jpeg" }).data;
        const grayJpeg = encodeImage(gray, { format: "jpeg" }).data;
        const { icc: ignored, ...untagged } = rgb;
        const pages = [original, rgb, { ...rgb, isPalette: true }, { ...rgb, hasAlpha: true, data: Uint8Array.of(255, 0, 0, 64, 0, 128, 255, 255) }, gray, decodeImage(jpeg), decodeImage(grayJpeg), untagged];
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const signal = new AbortController().signal;
        const storage = new PagedStorage({ fs: fs, cwd: "/", env: {}, signal }, 1);
        let output: Uint8Array;
        try {
            if (mode === "buffered") output = encodeImage({ ...original, pdfPages: pages }, { format: "pdf" }).data;
            else {
                const stored = [];
                for (const page of pages) {
                    const position = storage.allocate(page.data.length);
                    await storage.write(position, page.data, { signal });
                    let storedJpegSource;
                    if (page.jpegSource) {
                        const source = page.jpegSource, position = storage.allocate(source.bytes.length);
                        await storage.write(position, source.bytes, { signal });
                        storedJpegSource = { ...source, position, length: source.bytes.length };
                    }
                    stored.push({ ...page, position, ...(storedJpegSource ? { storedJpegSource } : {}) });
                }
                const chunks = [];
                for await (const chunk of encodePdfFromStorage({ ...stored[0]!, storedPdfPages: { length: stored.length, async at(index) { return stored[index]!; } } }, storage, signal)) {
                    expect(chunk.length).toBeLessThanOrEqual(4096);
                    chunks.push(chunk.slice());
                }
                output = Buffer.concat(chunks);
            }
        } finally { await storage.close(); }
        const document = PdfDocument.load(output);
        expect(document.pageCount).toBe(pages.length);
        for (const [index, page] of pages.entries()) {
            const resources = document.getPage(index).getResourcesDict();
            const objects = document.cos.resolveDict(dictGet(resources, "XObject"))!;
            const image = document.cos.resolve(objects.entries[0]!.value) as PdfCosStream;
            let space = document.cos.resolve(dictGet(image.dict, "ColorSpace"));
            if (page.isPalette) {
                expect(space).toMatchObject({ kind: "array", items: [{ kind: "name", decoded: "Indexed" }, {}, { kind: "number", value: 1 }, {}] });
                if (space?.kind !== "array") throw new Error("Missing indexed color space");
                space = document.cos.resolve(space.items[1]);
            }
            if (!page.icc) { expect(space).toMatchObject({ kind: "name", decoded: "DeviceRGB" }); continue; }
            expect(space).toMatchObject({ kind: "array", items: [{ kind: "name", decoded: "ICCBased" }, { kind: "ref" }] });
            if (space?.kind !== "array") throw new Error("Missing ICC color space");
            const profile = document.cos.resolve(space.items[1]) as PdfCosStream;
            expect(dictGet(profile.dict, "N")).toMatchObject({ kind: "number", value: page.space === "b-w" ? 1 : 3 });
            expect(new Uint8Array(document.cos.decodeStream(profile))).toEqual(page.icc);
            if (page.hasAlpha) {
                const mask = document.cos.resolve(dictGet(image.dict, "SMask")) as PdfCosStream;
                expect(dictGet(mask.dict, "ColorSpace")).toMatchObject({ kind: "name", decoded: "DeviceGray" });
                expect([...document.cos.decodeStream(mask)]).toEqual([64, 255]);
            }
            if (page.jpegSource) {
                expect(dictGet(image.dict, "Filter")).toMatchObject({ kind: "name", decoded: "DCTDecode" });
                expect(new Uint8Array(image.rawBytes)).toEqual(page.jpegSource.bytes);
            }
            if (index === 1) expect(document.getPage(index).getSize()).toEqual({ width: 1, height: .5 });
        }
    });
}
