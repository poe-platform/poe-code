import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

type Read = { position: number; length: number };
type Layout = { metadata: ImageMetadata; tiles: number; count: number };

export function isXcfBytes(bytes: Uint8Array): boolean {
    return bytes.length >= 9 && new TextDecoder().decode(bytes.subarray(0, 9)) === "gimp xcf ";
}

function* read(position: number, length: number, size: number): Generator<Read, Uint8Array, Uint8Array> {
    if (position < 0 || position + length > size) throw new Error("Truncated XCF record");
    const bytes = yield { position, length };
    if (bytes.length !== length) throw new Error("Truncated XCF record");
    return bytes;
}
function word(bytes: Uint8Array, offset = 0): number {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);
}

// Only the ordinary v0, full-canvas, visible RGB(A) layer is admitted. Unknown
// metadata properties are skipped by their declared size, without allocation.
function* xcfHeader(size: number, options?: SharpInputOptions): Generator<Read, Layout, Uint8Array> {
    const header = yield* read(0, 26, size);
    if (new TextDecoder().decode(header.subarray(0, 14)) !== "gimp xcf file\0") throw new Error("Unsupported XCF version");
    const width = word(header, 14), height = word(header, 18);
    if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid XCF dimensions");
    if (word(header, 22) !== 0) throw new Error("Unsupported XCF base type");
    if (options?.page !== undefined && options.page !== 0) throw new Error("XCF page out of range");
    checkLimitInputPixels(width, height, options);
    let cursor = 26, compression = 0;
    function* properties(layer: boolean): Generator<Read, void, Uint8Array> {
        for (;;) {
            const property = yield* read(cursor, 8, size), type = word(property), length = word(property, 4);
            cursor += 8;
            if (length > size - cursor) throw new Error("Truncated XCF property");
            if (type === 0) {
                if (length !== 0) throw new Error("Invalid XCF property end");
                return;
            }
            if (!layer && type === 17) {
                if (length !== 1 || (yield* read(cursor, 1, size))[0] !== 1) throw new Error("Unsupported XCF compression");
                compression = 1;
            } else if (layer && [6, 7, 8, 15].includes(type)) {
                if (length !== (type === 15 ? 8 : 4)) throw new Error("Invalid XCF layer property");
                const value = yield* read(cursor, length, size);
                if (word(value) !== (type === 6 ? 255 : type === 8 ? 1 : 0) || type === 15 && word(value, 4) !== 0) throw new Error("Unsupported XCF layer property");
            } else if (type === 5) throw new Error("Unsupported XCF floating selection");
            cursor += length;
        }
    }
    yield* properties(false);
    if (compression !== 1) throw new Error("Unsupported XCF compression");
    const layers = yield* read(cursor, 12, size), layer = word(layers);
    if (layer < cursor + 12 || word(layers, 4) !== 0 || word(layers, 8) !== 0) throw new Error("Unsupported XCF layer/channel list");
    const layerHeader = yield* read(layer, 16, size), type = word(layerHeader, 8), nameLength = word(layerHeader, 12);
    if (word(layerHeader) !== width || word(layerHeader, 4) !== height || type > 1) throw new Error("Unsupported XCF layer geometry/type");
    cursor = layer + 16 + nameLength;
    if (!nameLength || cursor > size || (yield* read(cursor - 1, 1, size))[0] !== 0) throw new Error("Invalid XCF layer name");
    yield* properties(true);
    const pointers = yield* read(cursor, 8, size), hierarchy = word(pointers);
    if (hierarchy < cursor + 8 || word(pointers, 4) !== 0) throw new Error("Unsupported XCF layer mask/hierarchy");
    const channels = type === 1 ? 4 : 3, hierarchyHeader = yield* read(hierarchy, 16, size), level = word(hierarchyHeader, 12);
    if (word(hierarchyHeader) !== width || word(hierarchyHeader, 4) !== height || word(hierarchyHeader, 8) !== channels || level < hierarchy + 20) throw new Error("Invalid XCF hierarchy");
    // Lower-resolution level pointers may follow; decoding uses only the first.
    cursor = hierarchy + 16;
    while (word(yield* read(cursor, 4, size)) !== 0) {
        cursor += 4;
        if (cursor >= level) throw new Error("Invalid XCF level list");
    }
    const dimensions = yield* read(level, 8, size);
    if (word(dimensions) !== width || word(dimensions, 4) !== height) throw new Error("Invalid XCF level dimensions");
    const tiles = level + 8, count = Math.ceil(width / 64) * Math.ceil(height / 64);
    if (tiles + (count + 1) * 4 > size || word(yield* read(tiles + count * 4, 4, size)) !== 0) throw new Error("Invalid XCF tile list");
    return { metadata: { format: "xcf", width, height, channels, hasAlpha: type === 1, depth: "uchar", bitsPerSample: 8, space: "srgb", density: 72, size }, tiles, count };
}

function* xcfPixels({ metadata, tiles, count }: Layout): Generator<Read | { position: number; data: Uint8Array }, void, Uint8Array> {
    const { width, height, channels } = metadata, size = metadata.size!, columns = Math.ceil(width / 64);
    const tile = new Uint8Array(Math.min(width, 64) * Math.min(height, 64) * 4);
    let previousEnd = tiles + (count + 1) * 4;
    for (let index = 0; index < count; index++) {
        const offsets = yield* read(tiles + index * 4, 8, size);
        let cursor = word(offsets);
        const end = index + 1 === count ? size : word(offsets, 4);
        if (cursor < previousEnd || end <= cursor || end > size) throw new Error("Invalid XCF tile offset");
        const x = index % columns * 64, y = Math.floor(index / columns) * 64;
        const tileWidth = Math.min(64, width - x), tileHeight = Math.min(64, height - y), pixels = tileWidth * tileHeight;
        tile.fill(255);
        for (let channel = 0; channel < channels; channel++) {
            let pixel = 0;
            while (pixel < pixels) {
                const code = (yield* read(cursor++, 1, end))[0]!;
                const literal = code >= 128;
                let length = literal ? 256 - code : code + 1;
                if (code === 127 || code === 128) {
                    const extended = yield* read(cursor, 2, end); cursor += 2;
                    length = extended[0]! * 256 + extended[1]!;
                }
                if (!length || length > pixels - pixel) throw new Error("Invalid XCF RLE run");
                const samples = yield* read(cursor, literal ? length : 1, end); cursor += samples.length;
                for (let i = 0; i < length; i++) tile[(pixel + i) * 4 + channel] = samples[literal ? i : 0]!;
                pixel += length;
            }
        }
        previousEnd = cursor;
        for (let row = 0; row < tileHeight; row++) yield { position: ((y + row) * width + x) * 4, data: tile.subarray(row * tileWidth * 4, (row + 1) * tileWidth * 4) };
    }
}

export function readXcfHeader(bytes: Uint8Array, options?: SharpInputOptions): Layout {
    const steps = xcfHeader(bytes.length, options);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
    }
    return next.value;
}
export async function readXcfFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions): Promise<Layout> {
    signal.throwIfAborted();
    const reader = new SourceBytes(source, signal, "XCF"), steps = xcfHeader(source.size, options);
    let next = steps.next();
    while (!next.done) next = steps.next(await reader.read(next.value.position, next.value.length));
    signal.throwIfAborted();
    return next.value;
}
export function decodeXcfImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const layout = readXcfHeader(bytes, options), { metadata } = layout;
    const data = new Uint8Array(metadata.width * metadata.height * 4), steps = xcfPixels(layout);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        if ("data" in next.value) {
            data.set(next.value.data, next.value.position);
            next = steps.next(new Uint8Array());
        } else next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
    }
    return { ...metadata, data };
}
export async function decodeXcfToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const layout = await readXcfFromSource(source, signal, options), { metadata } = layout;
    const position = storage.allocate(metadata.width * metadata.height * 4), reader = new SourceBytes(source, signal, "XCF"), steps = xcfPixels(layout);
    let next = steps.next();
    while (!next.done) {
        signal.throwIfAborted();
        if ("data" in next.value) {
            await storage.write(position + next.value.position, next.value.data, { signal });
            await defaultRuntime.yieldTurn(signal);
            signal.throwIfAborted();
            next = steps.next(new Uint8Array());
        } else next = steps.next(await reader.read(next.value.position, next.value.length));
    }
    return { ...metadata, position };
}
