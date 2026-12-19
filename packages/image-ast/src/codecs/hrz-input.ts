import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function readHrzMetadata(size: number, options?: SharpInputOptions): ImageMetadata {
    options?.signal?.throwIfAborted();
    if (!Number.isSafeInteger(size) || size < 256 * 240 * 3) throw new Error("Truncated HRZ raster");
    if (options?.page !== undefined && options.page !== 0) throw new Error("HRZ page out of range");
    checkLimitInputPixels(256, 240, options);
    return { format: "hrz", width: 256, height: 240, channels: 3, depth: "uchar", bitsPerSample: 8,
        space: "srgb", hasAlpha: false, density: 72, size };
}

function hrzRow(bytes: Uint8Array, output: Uint8Array) {
    for (let x = 0; x < 256; x++) {
        for (let channel = 0; channel < 3; channel++) {
            // ImageMagick 7.1.2-37 expands the low six bits to the full byte range.
            const sample = bytes[x * 3 + channel]! & 63;
            output[x * 4 + channel] = (sample << 2) | (sample >> 4);
        }
        output[x * 4 + 3] = 255;
    }
}

export function decodeHrzImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = readHrzMetadata(bytes.length, options), data = new Uint8Array(256 * 240 * 4);
    for (let y = 0; y < 240; y++) {
        options?.signal?.throwIfAborted();
        hrzRow(bytes.subarray(y * 768, (y + 1) * 768), data.subarray(y * 1024, (y + 1) * 1024));
    }
    return { ...metadata, data };
}

export async function decodeHrzToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const metadata = readHrzMetadata(source.size, options), position = storage.allocate(256 * 240 * 4);
    const row = new Uint8Array(1024);
    for (let y = 0; y < 240; y++) {
        await defaultRuntime.yieldTurn(signal);
        const bytes = await source.read(y * 768, 768, { signal });
        signal.throwIfAborted();
        if (bytes.length !== 768) throw new Error("Truncated HRZ raster");
        hrzRow(bytes, row);
        await storage.write(position + y * 1024, row, { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position };
}
