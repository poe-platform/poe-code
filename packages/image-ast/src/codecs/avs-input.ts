import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

function* avsEntrySteps(size: number, page = 0): Generator<{ position: number; length: number }, { metadata: ImageMetadata; position: number }, Uint8Array> {
    if (!Number.isSafeInteger(size) || size < 8) throw new Error("Truncated AVS header");
    if (!Number.isInteger(page) || page < 0) throw new Error("AVS page out of range");
    let position = 0, pages = 0, selected: { metadata: ImageMetadata; position: number } | undefined;
    while (position < size) {
        if (size - position < 8) throw new Error("Truncated AVS header");
        const bytes = yield { position, length: 8 };
        if (bytes.length !== 8) throw new Error("Truncated AVS header");
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const width = view.getUint32(0), height = view.getUint32(4), length = width * height * 4;
        if (!width || !height || !Number.isSafeInteger(length)) throw new Error("Invalid AVS dimensions");
        if (length > size - position - 8) throw new Error("Truncated AVS raster");
        if (pages === page) selected = { position: position + 8, metadata: { format: "avs", width, height, channels: 4, depth: "uchar", bitsPerSample: 8, space: "srgb", hasAlpha: true, density: 72, size } };
        pages++;
        position += 8 + length;
    }
    if (!selected) throw new Error("AVS page out of range");
    return { ...selected, metadata: { ...selected.metadata, pages } };
}

export function readAvsEntry(bytes: Uint8Array, options?: SharpInputOptions) {
    const steps = avsEntrySteps(bytes.length, options?.page);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        const { position, length } = next.value;
        next = steps.next(bytes.subarray(position, position + length));
    }
    return next.value;
}

export async function readAvsFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
    signal.throwIfAborted();
    const steps = avsEntrySteps(source.size, options?.page);
    let next = steps.next(), headers = 0;
    while (!next.done) {
        if (++headers % 128 === 0) await defaultRuntime.yieldTurn(signal);
        const { position, length } = next.value, bytes = await source.read(position, length, { signal });
        signal.throwIfAborted();
        next = steps.next(bytes);
    }
    return next.value;
}

function avsPixels(bytes: Uint8Array, output: Uint8Array) {
    for (let offset = 0; offset < bytes.length; offset += 4) {
        output[offset] = bytes[offset + 1]!;
        output[offset + 1] = bytes[offset + 2]!;
        output[offset + 2] = bytes[offset + 3]!;
        output[offset + 3] = bytes[offset]!;
    }
}

export function decodeAvsImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, position } = readAvsEntry(bytes, options);
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const data = new Uint8Array(metadata.width * metadata.height * 4);
    for (let offset = 0; offset < data.length; offset += 8192) {
        options?.signal?.throwIfAborted();
        const length = Math.min(8192, data.length - offset);
        avsPixels(bytes.subarray(position + offset, position + offset + length), data.subarray(offset, offset + length));
    }
    return { ...metadata, data };
}

export async function decodeAvsToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const entry = await readAvsFromSource(source, signal, options), { metadata } = entry;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const length = metadata.width * metadata.height * 4, position = storage.allocate(length);
    for (let offset = 0; offset < length; offset += 8192) {
        await defaultRuntime.yieldTurn(signal);
        const count = Math.min(8192, length - offset), bytes = await source.read(entry.position + offset, count, { signal });
        signal.throwIfAborted();
        if (bytes.length !== count) throw new Error("Truncated AVS raster");
        const data = new Uint8Array(count);
        avsPixels(bytes, data);
        await storage.write(position + offset, data, { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position };
}
