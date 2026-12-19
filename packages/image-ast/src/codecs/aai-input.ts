import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

function* aaiEntrySteps(size: number, page = 0): Generator<{ position: number; length: number }, { metadata: ImageMetadata; position: number }, Uint8Array> {
    if (!Number.isSafeInteger(size) || size < 8) throw new Error("Truncated AAI header");
    if (!Number.isInteger(page) || page < 0) throw new Error("AAI page out of range");
    let position = 0, pages = 0, selected: { metadata: ImageMetadata; position: number } | undefined;
    while (position < size) {
        if (size - position < 8) throw new Error("Truncated AAI header");
        const bytes = yield { position, length: 8 };
        if (bytes.length !== 8) throw new Error("Truncated AAI header");
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const width = view.getUint32(0, true), height = view.getUint32(4, true), length = width * height * 4;
        if (!width || !height || !Number.isSafeInteger(length)) throw new Error("Invalid AAI dimensions");
        if (length > size - position - 8) throw new Error("Truncated AAI raster");
        if (pages === page) selected = { position: position + 8, metadata: { format: "aai", width, height, channels: 3, depth: "uchar", bitsPerSample: 8, space: "srgb", hasAlpha: false, density: 72, size } };
        pages++;
        position += 8 + length;
    }
    if (!selected) throw new Error("AAI page out of range");
    return { ...selected, metadata: { ...selected.metadata, pages } };
}

export function readAaiEntry(bytes: Uint8Array, options?: SharpInputOptions) {
    const steps = aaiEntrySteps(bytes.length, options?.page);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        const { position, length } = next.value;
        next = steps.next(bytes.subarray(position, position + length));
    }
    return next.value;
}

export async function readAaiFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
    signal.throwIfAborted();
    const steps = aaiEntrySteps(source.size, options?.page);
    let next = steps.next(), headers = 0;
    while (!next.done) {
        if (++headers % 128 === 0) await defaultRuntime.yieldTurn(signal);
        const { position, length } = next.value, bytes = await source.read(position, length, { signal });
        signal.throwIfAborted();
        next = steps.next(bytes);
    }
    return next.value;
}

function aaiPixels(bytes: Uint8Array, output: Uint8Array) {
    for (let offset = 0; offset < bytes.length; offset += 4) {
        output[offset] = bytes[offset + 2]!;
        output[offset + 1] = bytes[offset + 1]!;
        output[offset + 2] = bytes[offset]!;
        // ImageMagick's AAI reader imports RGB with no active alpha channel.
        output[offset + 3] = 255;
    }
}

export function decodeAaiImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, position } = readAaiEntry(bytes, options);
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const data = new Uint8Array(metadata.width * metadata.height * 4);
    for (let offset = 0; offset < data.length; offset += 8192) {
        options?.signal?.throwIfAborted();
        const length = Math.min(8192, data.length - offset);
        aaiPixels(bytes.subarray(position + offset, position + offset + length), data.subarray(offset, offset + length));
    }
    return { ...metadata, data };
}

export async function decodeAaiToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const entry = await readAaiFromSource(source, signal, options), { metadata } = entry;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const length = metadata.width * metadata.height * 4, position = storage.allocate(length);
    for (let offset = 0; offset < length; offset += 8192) {
        await defaultRuntime.yieldTurn(signal);
        const count = Math.min(8192, length - offset), bytes = await source.read(entry.position + offset, count, { signal });
        signal.throwIfAborted();
        if (bytes.length !== count) throw new Error("Truncated AAI raster");
        const data = new Uint8Array(count);
        aaiPixels(bytes, data);
        await storage.write(position + offset, data, { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position };
}
