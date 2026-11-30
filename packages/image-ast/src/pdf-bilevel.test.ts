import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { PdfDocument, dictGet, type PdfCosStream } from "@poe-code/pdf-ast";
import { decodeImage, encodeImage } from "./portable.js";
import { encodePdfFromStorage } from "./codecs/pdf-storage.js";
import type { RgbaImage } from "./ast.js";

const fixture = readFileSync(new URL("./fixtures/tiff/multi-page-1.tiff", import.meta.url));

for (const mode of ["buffered", "stored"] as const) {
    async function encode(pages: RgbaImage[]): Promise<Uint8Array> {
        if (mode === "buffered") return encodeImage({ ...pages[0]!, pdfPages: pages }, { format: "pdf" }).data;
        const backing = new Uint8Array(pages.reduce((n, page) => n + page.data.length, 0) + pages.length * 56);
        let end = 0;
        const stored = pages.map(page => { const position = end; backing.set(page.data, end); end += page.data.length; return { ...page, position }; });
        const loan = new Uint8Array(4096), chunks = [];
        for await (const chunk of encodePdfFromStorage({ ...stored[0]!, storedPdfPages: { length: stored.length, async at(index) { return stored[index]!; } } }, {
            allocate(length) { const position = end; end += length; return position; },
            async write(position, bytes) { backing.set(bytes, position); },
            async read(position, length) { expect(length).toBeLessThanOrEqual(4096); loan.fill(0); loan.set(backing.subarray(position, position + length)); return loan.subarray(0, length); }
        }, new AbortController().signal)) chunks.push(chunk.slice());
        return Buffer.concat(chunks);
    }

    it(`${mode} PDF packs real multipage fax scans with exact pixels and page geometry`, async () => {
        expect(createHash("sha256").update(fixture).digest("hex")).toBe("accedd709045dff663cff112edb19548e992d8fb1195ca7852b8a4192a5fe2a3");
        const pages = [0, 1].map(page => decodeImage(fixture, { page }));
        expect(pages.map(page => [page.width, page.height])).toEqual([[1728, 2339], [1728, 1300]]);
        const output = await encode(pages), document = PdfDocument.load(output);
        expect(document.pageCount).toBe(2);
        for (const [index, page] of pages.entries()) {
            const pdfPage = document.getPage(index);
            expect(pdfPage.getSize().width).toBeCloseTo(page.width * 72 / 204, 3);
            expect(pdfPage.getSize().height).toBeCloseTo(page.height * 72 / 196, 3);
            const objects = document.cos.resolveDict(dictGet(pdfPage.getResourcesDict(), "XObject"))!;
            const image = document.cos.resolve(objects.entries[0]!.value) as PdfCosStream;
            expect(dictGet(image.dict, "BitsPerComponent")).toMatchObject({ value: 1 });
            expect(dictGet(image.dict, "ColorSpace")).toMatchObject({ decoded: "DeviceGray" });
            expect(dictGet(image.dict, "Filter")).toMatchObject({ decoded: "FlateDecode" });
            const packed = document.cos.decodeStream(image);
            expect(packed.length).toBe(Math.ceil(page.width / 8) * page.height);
            expect(image.rawBytes.length).toBeLessThan(index === 0 ? 4227 : 2481);
            for (let pixel = 0; pixel < page.width * page.height; pixel++) {
                if (((packed[pixel >> 3]! >> (7 - pixel % 8)) & 1) * 255 !== page.data[pixel * 4]) throw new Error(`Pixel mismatch on page ${index} at ${pixel}`);
            }
        }
    });

    it(`${mode} PDF pads odd rows and retains intermediate shades, transparency and palettes`, async () => {
        const base: RgbaImage = { width: 1033, height: 3, format: "png", space: "b-w", channels: 1, depth: "uchar", hasAlpha: false, data: new Uint8Array(1033 * 3 * 4) };
        for (let i = 0; i < base.width * base.height; i++) base.data.set([i % 2 * 255, i % 2 * 255, i % 2 * 255, 255], i * 4);
        const gray = { ...base, data: base.data.slice() }; gray.data.set([127, 127, 127, 255], 1024 * 4);
        const alpha = { ...base, channels: 2 as const, hasAlpha: true, data: base.data.slice() }; alpha.data[3] = 64;
        const palette = { ...base, space: "srgb" as const, channels: 3 as const, isPalette: true };
        const pages = [base, gray, alpha, palette], output = await encode(pages), document = PdfDocument.load(output);
        for (const [index, page] of pages.entries()) {
            const objects = document.cos.resolveDict(dictGet(document.getPage(index).getResourcesDict(), "XObject"))!;
            const image = document.cos.resolve(objects.entries[0]!.value) as PdfCosStream;
            expect(dictGet(image.dict, "BitsPerComponent")).toMatchObject({ value: index === 0 ? 1 : 8 });
            const decoded = decodeImage(output, { page: index });
            const expected = page.data.slice();
            if (index === 2) {
                expected.set([191, 191, 191, 255]); // PDF rendering composites the soft mask on white.
                const mask = document.cos.resolve(dictGet(image.dict, "SMask")) as PdfCosStream;
                expect(dictGet(mask.dict, "BitsPerComponent")).toMatchObject({ value: 8 });
                expect(document.cos.decodeStream(mask)[0]).toBe(64);
            }
            expect(Buffer.from(decoded.data)).toEqual(Buffer.from(expected));
            if (index === 0) {
                const packed = document.cos.decodeStream(image);
                expect(packed.length).toBe(130 * 3);
                expect([packed[129], packed[259], packed[389]]).toEqual([0, 128, 0]);
            }
        }
    });
}
