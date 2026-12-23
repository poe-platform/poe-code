import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import { decodeJpegImage, readJpegMetadata } from "./jpeg.js";
import { decodeJpegToStorage, readJpegMetadataFromSource } from "./jpeg-input-storage.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

type Read = { position: number; length: number };
type Layout = { width: number; height: number; density: number; position: number; length: number; size: number };

export function isDjvuBytes(bytes: Uint8Array): boolean {
    return bytes.length >= 8 && new TextDecoder().decode(bytes.subarray(0, 8)) === "AT&TFORM";
}

// Inspect only fixed-size headers; skip annotation/text payloads without copying.
// Other image layers and document references must not silently lose content.
function* djvuLayout(size: number, options?: SharpInputOptions): Generator<Read, Layout, Uint8Array> {
    function* read(position: number, length: number, end = size): Generator<Read, Uint8Array, Uint8Array> {
        if (position + length > end) throw new Error("Truncated DJVU chunk");
        const bytes = yield { position, length };
        if (bytes.length !== length) throw new Error("Truncated DJVU chunk");
        return bytes;
    }
    const header = yield* read(0, 16);
    const text = new TextDecoder();
    if (!isDjvuBytes(header) || text.decode(header.subarray(12)) !== "DJVU") throw new Error("Unsupported DJVU form");
    const end = 12 + new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(8);
    if (end < 16 || end > size) throw new Error("Truncated DJVU form");
    if (options?.page !== undefined && options.page !== 0) throw new Error("DJVU page out of range");
    let cursor = 16, width = 0, height = 0, density = 300, position = 0, length = 0;
    while (cursor < end) {
        const chunk = yield* read(cursor, 8, end), id = text.decode(chunk.subarray(0, 4));
        const count = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(4);
        cursor += 8;
        if (count > end - cursor) throw new Error("Truncated DJVU chunk");
        if (!width && id !== "INFO") throw new Error("Missing DJVU INFO chunk");
        if (id === "INFO") {
            if (width || count !== 10) throw new Error("Invalid DJVU INFO chunk");
            const info = yield* read(cursor, 10, end), view = new DataView(info.buffer, info.byteOffset, info.byteLength);
            width = view.getUint16(0); height = view.getUint16(2); density = view.getUint16(6, true);
            if (!width || !height) throw new Error("Invalid DJVU dimensions");
            if (info[4]! > 26 || info[5] !== 0 || info[9] !== 1) throw new Error("Unsupported DJVU version or orientation");
            if (density < 25 || density > 6000) density = 300;
            checkLimitInputPixels(width, height, options);
        } else if (id === "BGjp") {
            if (position || !count) throw new Error("Invalid DJVU JPEG background");
            position = cursor; length = count;
        } else if (!["ANTa", "ANTz", "TXTa", "TXTz"].includes(id)) throw new Error(`Unsupported DJVU chunk '${id}'`);
        cursor += count;
        if (cursor < end && count % 2) cursor++;
    }
    if (!position) throw new Error("Missing DJVU JPEG background");
    return { width, height, density, position, length, size };
}

function djvuMetadata(jpeg: ImageMetadata, layout: Layout): ImageMetadata {
    if (jpeg.width !== layout.width || jpeg.height !== layout.height) throw new Error("Unsupported DJVU background dimensions");
    return { ...jpeg, format: "djvu", density: layout.density, size: layout.size };
}

export function readDjvuHeader(bytes: Uint8Array, options?: SharpInputOptions): { metadata: ImageMetadata; jpeg: Uint8Array } {
    const steps = djvuLayout(bytes.length, options);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
    }
    const layout = next.value, jpeg = bytes.subarray(layout.position, layout.position + layout.length);
    return { metadata: djvuMetadata(readJpegMetadata(jpeg), layout), jpeg };
}

export async function readDjvuFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions): Promise<{ metadata: ImageMetadata; jpeg: ImageByteSource }> {
    const reader = new SourceBytes(source, signal, "DJVU"), steps = djvuLayout(source.size, options);
    let next = steps.next();
    while (!next.done) next = steps.next(await reader.read(next.value.position, next.value.length));
    const layout = next.value;
    const jpeg: ImageByteSource = {
        size: layout.length,
        read(position, length, readOptions) {
            signal.throwIfAborted();
            if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(length) || length < 0 || position + length > layout.length) throw new Error("Truncated DJVU JPEG background");
            return source.read(layout.position + position, length, readOptions);
        }
    };
    return { metadata: djvuMetadata(await readJpegMetadataFromSource(jpeg, signal), layout), jpeg };
}

export function decodeDjvuImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, jpeg } = readDjvuHeader(bytes, options);
    const image = decodeJpegImage(jpeg, options);
    return { ...image, format: "djvu", density: metadata.density };
}

export async function decodeDjvuToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const { metadata, jpeg } = await readDjvuFromSource(source, signal, options);
    const image = await decodeJpegToStorage(jpeg, storage, signal, options);
    signal.throwIfAborted();
    return { ...image, format: "djvu", density: metadata.density };
}
