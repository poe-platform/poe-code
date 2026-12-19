import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

function* mtvEntrySteps(size: number, page = 0): Generator<number, { metadata: ImageMetadata; position: number }, number> {
    if (!Number.isSafeInteger(size) || size < 4) throw new Error("Truncated MTV header");
    if (!Number.isInteger(page) || page < 0) throw new Error("MTV page out of range");
    let position = 0, pages = 0, selected: { metadata: ImageMetadata; position: number } | undefined;
    while (position < size) {
        const dimensions: number[] = [];
        let value = 0, digits = 0, headerLength = 0;
        for (;;) {
            if (position >= size) throw new Error("Truncated MTV header");
            if (++headerLength > 64) throw new Error("Invalid MTV header");
            const byte = yield position++;
            if (byte >= 48 && byte <= 57) {
                value = value * 10 + byte - 48;
                if (!Number.isSafeInteger(value)) throw new Error("Invalid MTV dimensions");
                digits++;
            } else {
                if (byte !== 32 && byte !== 9 && byte !== 13 && byte !== 10) throw new Error("Invalid MTV header");
                if (digits) { dimensions.push(value); value = 0; digits = 0; }
                if (dimensions.length > 2) throw new Error("Invalid MTV dimensions");
                if (byte === 10) break;
            }
        }
        const [width, height] = dimensions;
        if (dimensions.length !== 2 || !width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid MTV dimensions");
        const length = width * height * 3;
        if (length > size - position) throw new Error("Truncated MTV raster");
        if (pages === page) selected = { position, metadata: { format: "mtv", width, height, channels: 3, depth: "uchar", bitsPerSample: 8, space: "srgb", hasAlpha: false, density: 72, size } };
        pages++;
        position += length;
    }
    if (!selected) throw new Error("MTV page out of range");
    return { ...selected, metadata: { ...selected.metadata, pages } };
}

export function readMtvEntry(bytes: Uint8Array, options?: SharpInputOptions) {
    const steps = mtvEntrySteps(bytes.length, options?.page);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        next = steps.next(bytes[next.value]!);
    }
    return next.value;
}

export async function readMtvFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
    signal.throwIfAborted();
    const steps = mtvEntrySteps(source.size, options?.page);
    let next = steps.next(), work = 0;
    while (!next.done) {
        if (++work % 128 === 0) await defaultRuntime.yieldTurn(signal);
        const bytes = await source.read(next.value, 1, { signal });
        signal.throwIfAborted();
        if (bytes.length !== 1) throw new Error("Truncated MTV header");
        next = steps.next(bytes[0]!);
    }
    return next.value;
}

function mtvPixels(bytes: Uint8Array, output: Uint8Array) {
    for (let source = 0, target = 0; source < bytes.length; source += 3, target += 4) {
        output[target] = bytes[source]!;
        output[target + 1] = bytes[source + 1]!;
        output[target + 2] = bytes[source + 2]!;
        output[target + 3] = 255;
    }
}

export function decodeMtvImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, position } = readMtvEntry(bytes, options);
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const pixels = metadata.width * metadata.height, data = new Uint8Array(pixels * 4);
    for (let offset = 0; offset < pixels; offset += 2048) {
        options?.signal?.throwIfAborted();
        const count = Math.min(2048, pixels - offset);
        mtvPixels(bytes.subarray(position + offset * 3, position + (offset + count) * 3), data.subarray(offset * 4, (offset + count) * 4));
    }
    return { ...metadata, data };
}

export async function decodeMtvToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const entry = await readMtvFromSource(source, signal, options), { metadata } = entry;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    signal.throwIfAborted();
    const pixels = metadata.width * metadata.height, position = storage.allocate(pixels * 4);
    for (let offset = 0; offset < pixels; offset += 2048) {
        await defaultRuntime.yieldTurn(signal);
        const count = Math.min(2048, pixels - offset), bytes = await source.read(entry.position + offset * 3, count * 3, { signal });
        signal.throwIfAborted();
        if (bytes.length !== count * 3) throw new Error("Truncated MTV raster");
        const data = new Uint8Array(count * 4);
        mtvPixels(bytes, data);
        await storage.write(position + offset * 4, data, { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position };
}
