import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodeImage } from "./portable.js";
import { encodePdfFromStorage } from "./codecs/pdf-storage.js";
import type { ImageByteStorage, StoredRgbaImage } from "./codecs/png-storage.js";

it("streams PDF pages and cross-references through borrowed caller storage", async () => {
    const backing = new Uint8Array(4096), loan = new Uint8Array(4096);
    const pages: StoredRgbaImage[] = [];
    let end = 0;
    for (const [index, color] of [[255, 0, 0], [127, 127, 127], [0, 0, 255]].entries()) {
        const width = index + 1, height = 2, position = end;
        for (let pixel = 0; pixel < width * height; pixel++) backing.set([...color, 255], position + pixel * 4);
        end += width * height * 4;
        pages.push({ width, height, position, format: "png", space: index === 1 ? "b-w" : "srgb", channels: index === 1 ? 1 : 3, depth: "uchar", density: 72, hasAlpha: false });
    }
    const storage: ImageByteStorage = {
        allocate(length) { const position = end; end += length; return position; },
        async write(position, bytes) { backing.set(bytes, position); },
        async read(position, length) {
            expect(length).toBeLessThanOrEqual(4096);
            loan.fill(0);
            loan.set(backing.subarray(position, position + length));
            return loan.subarray(0, length);
        }
    };
    const requested: number[] = [], chunks: Uint8Array[] = [];
    for await (const bytes of encodePdfFromStorage({ ...pages[0]!, storedPdfPages: {
        length: pages.length, async at(index) { requested.push(index); return pages[index]!; }
    } }, storage, new AbortController().signal)) {
        expect(bytes.length).toBeLessThanOrEqual(4096);
        chunks.push(bytes.slice());
    }
    expect(requested).toEqual([0, 1, 2]);
    const bytes = Buffer.concat(chunks), text = bytes.toString("latin1");
    expect(PdfDocument.load(bytes).pageCount).toBe(3);
    const xrefOffset = Number(text.split("startxref\n")[1]!.split("\n")[0]);
    expect(text.slice(xrefOffset, xrefOffset + 4)).toBe("xref");
    const entries = text.slice(xrefOffset).split("\n").slice(3, 26);
    expect(entries).toHaveLength(23);
    for (const [index, entry] of entries.entries()) expect(text.slice(Number(entry.slice(0, 10))).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    for (const [index, color] of [[255, 0, 0], [127, 127, 127], [0, 0, 255]].entries()) {
        const image = decodeImage(bytes, { page: index });
        expect([image.width, image.height]).toEqual([index + 1, 2]);
        expect([...image.data.slice(0, 4)]).toEqual([...color, 255]);
    }
});
