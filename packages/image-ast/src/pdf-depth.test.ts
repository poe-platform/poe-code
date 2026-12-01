import { expect, it } from "vitest";
import { PdfDocument, dictGet, type PdfCosStream } from "@poe-code/pdf-ast";
import { encodeImage } from "./portable.js";
import { encodePdfFromStorage } from "./codecs/pdf-storage.js";
import type { RgbaImage } from "./ast.js";

for (const mode of ["buffered", "stored"] as const) {
    it.each([false, true])(`${mode}: rounds 16-bit PDF colors and opacity before selecting the image representation (gray=%s)`, async gray => {
        const values = gray ? [129, 129, 129, 65535] : [41733, 13810, 128, 65406];
        const data16 = Uint16Array.from({ length: 1033 * 4 }, (_, i) => values[i % 4]!);
        const data = Uint8Array.from(data16, value => value >> 8), preview = data.slice();
        const page: RgbaImage = { width: 1033, height: 1, channels: gray ? 1 : 4, hasAlpha: !gray, space: gray ? "grey16" : "srgb", depth: "ushort", format: "png", data, data16 };
        let output: Uint8Array;
        if (mode === "buffered") output = encodeImage(page, { format: "pdf" }).data;
        else {
            const backing = new Uint8Array(data.length + data16.byteLength);
            backing.set(data); backing.set(new Uint8Array(data16.buffer), data.length);
            const chunks = [], loan = new Uint8Array(4097);
            for await (const chunk of encodePdfFromStorage({ ...page, position: 0, storedData16: { position: data.length, length: data16.length } }, {
                allocate() { throw new Error("Unexpected allocation"); },
                async write() { throw new Error("Unexpected write"); },
                async read(position, length) {
                    expect(length).toBeLessThanOrEqual(4096);
                    loan.fill(0); loan.set(backing.subarray(position, position + length), 1);
                    return loan.subarray(1, length + 1);
                }
            }, new AbortController().signal)) chunks.push(chunk.slice());
            output = Buffer.concat(chunks);
        }
        const document = PdfDocument.load(output);
        const objects = document.cos.resolveDict(dictGet(document.getPage(0).getResourcesDict(), "XObject"))!;
        const image = document.cos.resolve(objects.entries[0]!.value) as PdfCosStream;
        expect(dictGet(image.dict, "BitsPerComponent")).toMatchObject({ value: 8 });
        const colors = gray ? [1] : [162, 54, 0];
        expect(document.cos.decodeStream(image)).toEqual(Uint8Array.from({ length: page.width * colors.length }, (_, i) => colors[i % colors.length]!));
        if (!gray) {
            const mask = document.cos.resolve(dictGet(image.dict, "SMask")) as PdfCosStream;
            expect(document.cos.decodeStream(mask)).toEqual(new Uint8Array(page.width).fill(254));
        }
        expect(data).toEqual(preview);
    });
}
