import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function readCutHeader(bytes: Uint8Array, size: number, options?: SharpInputOptions): ImageMetadata {
    options?.signal?.throwIfAborted();
    if (!Number.isSafeInteger(size) || size < 6 || bytes.length < 6) throw new Error("Truncated CUT header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(0, true), height = view.getUint16(2, true);
    if (!width || !height || view.getUint16(4, true) !== 0) throw new Error("Invalid CUT header");
    if (options?.page !== undefined && options.page !== 0) throw new Error("CUT page out of range");
    checkLimitInputPixels(width, height, options);
    // Every row needs two bytes per packet of at most 127 pixels, plus length and terminator.
    if (size < 6 + height * (2 * Math.ceil(width / 127) + 3)) throw new Error("Truncated CUT raster");
    return { format: "cut", width, height, channels: 1, depth: "uchar", bitsPerSample: 8,
        space: "b-w", hasAlpha: false, density: 72, size };
}

// CUT has no signature or embedded palette. Each row owns its length and zero terminator.
function* cutRows(metadata: ImageMetadata): Generator<{ position: number; length: number } | Uint8Array, void, Uint8Array> {
    let position = 6;
    const row = new Uint8Array(metadata.width * 4);
    for (let y = 0; y < metadata.height; y++) {
        if (position + 2 > metadata.size!) throw new Error("Truncated CUT row length");
        const header = yield { position, length: 2 };
        if (header.length !== 2) throw new Error("Truncated CUT row length");
        const length = header[0]! | (header[1]! << 8);
        position += 2;
        if (!length || length > metadata.size! - position) throw new Error("Invalid CUT row length");
        const bytes = yield { position, length };
        if (bytes.length !== length) throw new Error("Truncated CUT row");
        let offset = 0, x = 0, terminated = false;
        while (offset < length) {
            const packet = bytes[offset++]!;
            if (packet === 0) { terminated = true; break; }
            const count = packet & 127, repeat = (packet & 128) !== 0;
            if (!count || x + count > metadata.width || offset + (repeat ? 1 : count) > length) throw new Error("Invalid CUT packet");
            for (let i = 0; i < count; i++, x++) {
                const gray = bytes[offset + (repeat ? 0 : i)]!;
                row[x * 4] = gray; row[x * 4 + 1] = gray; row[x * 4 + 2] = gray; row[x * 4 + 3] = 255;
            }
            offset += repeat ? 1 : count;
        }
        if (!terminated || x !== metadata.width || offset !== length) throw new Error("Invalid CUT row boundary");
        yield row;
        position += length;
    }
}

export function decodeCutImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = readCutHeader(bytes, bytes.length, options), data = new Uint8Array(metadata.width * metadata.height * 4);
    const steps = cutRows(metadata);
    let next = steps.next(), offset = 0;
    while (!next.done) {
        options?.signal?.throwIfAborted();
        if (next.value instanceof Uint8Array) {
            data.set(next.value, offset); offset += next.value.length;
            next = steps.next(new Uint8Array());
        } else {
            const { position, length } = next.value;
            next = steps.next(bytes.subarray(position, position + length));
        }
    }
    return { ...metadata, data };
}

export async function decodeCutToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(6, source.size), { signal });
    signal.throwIfAborted();
    const metadata = readCutHeader(header, source.size, options), position = storage.allocate(metadata.width * metadata.height * 4);
    const steps = cutRows(metadata);
    let next = steps.next(), offset = 0;
    while (!next.done) {
        if (next.value instanceof Uint8Array) {
            await storage.write(position + offset, next.value, { signal });
            offset += next.value.length;
            await defaultRuntime.yieldTurn(signal);
            signal.throwIfAborted();
            next = steps.next(new Uint8Array());
        } else {
            const bytes = await source.read(next.value.position, next.value.length, { signal });
            signal.throwIfAborted();
            next = steps.next(bytes);
        }
    }
    return { ...metadata, position };
}
