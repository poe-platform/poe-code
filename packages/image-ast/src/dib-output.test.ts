import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { encodeBmpFromStorage } from "./codecs/bmp-storage.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

// ImageMagick 7.1.2-35 Q16-HDRI: input.pam [-depth 8] dib:out.raw.
// Six RGBA pixels with alpha 0, 1, 127, 128, 254, 255; bottom-up BGRA output.
const pixels = Buffer.from("12408100ff00000100ff007f0000ff80124081feffffffff", "hex");
const input = Buffer.concat([
    Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels
]);
const expected = Buffer.from("28000000030000000200000001002000000000001800000000000000000000000000000000000000ff000080814012feffffffff814012000000ff0100ff007f", "hex");

it.each(["buffered", "streamed"])("preserves source alpha in standalone DIB (%s)", async mode => {
    const image = decodeImage(input);
    const options = { format: "bmp", bmpFormat: "dib" } as const;
    let bytes: Uint8Array;
    if (mode === "buffered") {
        const encoded = encodeImage(image, options);
        expect(encoded.channels).toBe(4);
        bytes = encoded.data;
    } else {
        const storage: ImageByteStorage = {
            allocate() { throw new Error("Encoding must not allocate storage"); },
            async read(position, length) { return image.data.slice(position, position + length); },
            async write() { throw new Error("Encoding must not mutate source pixels"); }
        };
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeBmpFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
        bytes = Buffer.concat(chunks);
    }
    expect(Buffer.from(bytes)).toEqual(expected);
    expect(Buffer.from(decodeImage(bytes).data)).toEqual(pixels);
});

it.each([
    { bmpFormat: "bmp2", header: 12, bits: 24 },
    { bmpFormat: "bmp3", header: 40, bits: 24 },
    { bmpFormat: "bmp3", bmp3Alpha: true, header: 40, bits: 32 },
    { bmpFormat: "bmp4", header: 124, bits: 32 }
] as const)("keeps $bmpFormat alpha selection ($bits bits)", ({ header, bits, ...options }) => {
    const bytes = encodeImage(decodeImage(input), { format: "bmp", ...options }).data;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(14, true)).toBe(header);
    expect(view.getUint16(header === 12 ? 24 : 28, true)).toBe(bits);
    expect(Buffer.from(decodeImage(bytes).data)).toEqual(bits === 32 ? pixels : pixels.map((value, i) => i % 4 === 3 ? 255 : value));
});
