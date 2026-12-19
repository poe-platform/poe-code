import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function readRgfHeader(bytes: Uint8Array, size = bytes.length): ImageMetadata {
    if (bytes.length < 2) throw new Error("Truncated RGF header");
    const width = bytes[0]!, height = bytes[1]!;
    if (!width || !height) throw new Error("Invalid RGF dimensions");
    if (size < 2 + Math.ceil(width / 8) * height) throw new Error("Truncated RGF pixels");
    return { format: "rgf", width, height, channels: 1, space: "b-w", depth: "uchar", bitsPerSample: 1, hasAlpha: false, density: 72, size };
}

// RGF packs black=1, least-significant bit first, with byte-padded rows.
// Its one-byte dimensions bound each row to 32 encoded and 1020 decoded bytes.
function rgfRow(bytes: Uint8Array, rgba: Uint8Array): void {
    for (let x = 0; x < rgba.length / 4; x++) {
        const value = bytes[x >>> 3]! & (1 << (x & 7)) ? 0 : 255;
        rgba[x * 4] = value;
        rgba[x * 4 + 1] = value;
        rgba[x * 4 + 2] = value;
        rgba[x * 4 + 3] = 255;
    }
}

export function decodeRgfImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    options?.signal?.throwIfAborted();
    const metadata = readRgfHeader(bytes), { width, height } = metadata;
    checkLimitInputPixels(width, height, options);
    const stride = Math.ceil(width / 8), data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        options?.signal?.throwIfAborted();
        rgfRow(bytes.subarray(2 + y * stride, 2 + (y + 1) * stride), data.subarray(y * width * 4, (y + 1) * width * 4));
    }
    return { ...metadata, data };
}

export async function decodeRgfToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(2, source.size), { signal });
    signal.throwIfAborted();
    const metadata = readRgfHeader(header, source.size), { width, height } = metadata;
    checkLimitInputPixels(width, height, options);
    const position = storage.allocate(width * height * 4), stride = Math.ceil(width / 8);
    const row = new Uint8Array(width * 4);
    for (let y = 0; y < height; y++) {
        await defaultRuntime.yieldTurn(signal);
        signal.throwIfAborted();
        const bytes = await source.read(2 + y * stride, stride, { signal });
        signal.throwIfAborted();
        if (bytes.length !== stride) throw new Error("Truncated RGF pixels");
        rgfRow(bytes, row);
        await storage.write(position + y * row.length, row, { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position };
}
