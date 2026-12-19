import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

const signature = new TextEncoder().encode("MATLAB 5.0 MAT-file");
export function isMatBytes(bytes: Uint8Array): boolean {
    return bytes.length >= signature.length && signature.every((byte, i) => bytes[i] === byte);
}

type Read = { position: number; length: number };
function* matEntrySteps(size: number, page = 0): Generator<Read, { metadata: ImageMetadata; position: number }, Uint8Array> {
    if (!Number.isSafeInteger(size) || size < 128) throw new Error("Truncated MAT header");
    if (page !== 0) throw new Error("MAT page out of range");
    const header = yield { position: 0, length: 128 };
    const little = header[126] === 73 && header[127] === 77;
    if (!isMatBytes(header) || (!little && !(header[126] === 77 && header[127] === 73)) || new DataView(header.buffer, header.byteOffset, header.byteLength).getUint16(124, little) !== 0x100) throw new Error("Invalid MATLAB 5.0 header");
    let cursor = 128, end = size;
    function* tag(): Generator<Read, { type: number; length: number; position: number }, Uint8Array> {
        if (end - cursor < 8) throw new Error("Truncated MAT element");
        const bytes = yield { position: cursor, length: 8 }, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const word = view.getUint32(0, little), small = word > 0xffff ? view.getUint16(2, little) : 0, type = small ? view.getUint16(0, little) : word;
        const length = small || view.getUint32(4, little), position = cursor + (small ? 4 : 8);
        if (small > 4 || length > end - position) throw new Error("Truncated MAT element");
        cursor += small ? 8 : 8 + Math.ceil(length / 8) * 8;
        if (cursor > end) throw new Error("Truncated MAT padding");
        return { type, length, position };
    }
    const matrix = yield* tag();
    if (matrix.type !== 14) throw new Error("Unsupported MAT array: expected uncompressed miMATRIX");
    cursor = matrix.position; end = cursor + matrix.length;
    const flags = yield* tag();
    if (flags.type !== 6 || flags.length !== 8) throw new Error("Invalid MAT array flags");
    const flagBytes = yield { position: flags.position, length: 8 };
    const flag = new DataView(flagBytes.buffer, flagBytes.byteOffset, 8).getUint32(0, little);
    if ((flag & 0x800) || ![6, 9].includes(flag & 255)) throw new Error("Unsupported MAT array class");
    const dims = yield* tag();
    if (dims.type !== 5 || (dims.length !== 8 && dims.length !== 12)) throw new Error("Unsupported MAT dimensions");
    const dimBytes = yield { position: dims.position, length: dims.length }, view = new DataView(dimBytes.buffer, dimBytes.byteOffset, dimBytes.byteLength);
    const height = view.getInt32(0, little), width = view.getInt32(4, little), channels = dims.length === 12 ? view.getInt32(8, little) : 1;
    if (width < 1 || height < 1 || (channels !== 1 && channels !== 3) || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid MAT dimensions");
    const name = yield* tag();
    if (name.type !== 1) throw new Error("Invalid MAT array name");
    const pixels = yield* tag();
    if (pixels.type !== 2) throw new Error("Unsupported MAT sample type: expected uint8");
    if (pixels.length !== width * height * channels) throw new Error("Invalid MAT raster size");
    return { position: pixels.position, metadata: { format: "mat", width, height, channels, depth: "uchar", bitsPerSample: 8, space: channels === 1 ? "b-w" : "srgb", hasAlpha: false, density: 72, pages: 1, size } };
}

export function readMatEntry(bytes: Uint8Array, options?: SharpInputOptions) {
    const steps = matEntrySteps(bytes.length, options?.page);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        const { position, length } = next.value;
        next = steps.next(bytes.subarray(position, position + length));
    }
    return next.value;
}

export async function readMatFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
    signal.throwIfAborted();
    const steps = matEntrySteps(source.size, options?.page);
    let next = steps.next();
    while (!next.done) {
        const { position, length } = next.value, bytes = await source.read(position, length, { signal });
        signal.throwIfAborted();
        if (bytes.length !== length) throw new Error("Truncated MAT header");
        next = steps.next(bytes);
    }
    return next.value;
}

// Transpose bounded tiles from planar column order to interleaved RGBA rows.
function* matPixels(metadata: ImageMetadata): Generator<Read | { position: number; data: Uint8Array }, void, Uint8Array> {
    const { width, height, channels } = metadata, plane = width * height;
    const tile = new Uint8Array(64 * 64 * 4);
    for (let y = 0; y < height; y += 64) for (let x = 0; x < width; x += 64) {
        const rows = Math.min(64, height - y), cols = Math.min(64, width - x);
        tile.fill(255);
        for (let channel = 0; channel < channels; channel++) for (let col = 0; col < cols; col++) {
            const bytes = yield { position: channel * plane + (x + col) * height + y, length: rows };
            for (let row = 0; row < rows; row++) {
                const offset = (row * cols + col) * 4;
                tile[offset + channel] = bytes[row]!;
                if (channels === 1) tile[offset + 1] = tile[offset + 2] = bytes[row]!;
            }
        }
        for (let row = 0; row < rows; row++) yield { position: ((y + row) * width + x) * 4, data: tile.subarray(row * cols * 4, (row + 1) * cols * 4) };
    }
}

export function decodeMatImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, position } = readMatEntry(bytes, options);
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const data = new Uint8Array(metadata.width * metadata.height * 4), steps = matPixels(metadata);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        if ("data" in next.value) { data.set(next.value.data, next.value.position); next = steps.next(); }
        else { const read = next.value; next = steps.next(bytes.subarray(position + read.position, position + read.position + read.length)); }
    }
    return { ...metadata, data };
}

export async function decodeMatToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const entry = await readMatFromSource(source, signal, options), { metadata } = entry;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const position = storage.allocate(metadata.width * metadata.height * 4), steps = matPixels(metadata);
    let next = steps.next();
    while (!next.done) {
        await defaultRuntime.yieldTurn(signal);
        if ("data" in next.value) {
            await storage.write(position + next.value.position, next.value.data, { signal });
            signal.throwIfAborted(); next = steps.next();
        } else {
            const read = next.value, bytes = await source.read(entry.position + read.position, read.length, { signal });
            signal.throwIfAborted();
            if (bytes.length !== read.length) throw new Error("Truncated MAT raster");
            next = steps.next(bytes);
        }
    }
    return { ...metadata, position };
}
