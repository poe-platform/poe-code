import {RustByteDecoder, CodecFormat, CodecStatus} from "safe-bash-byte-codec-engine";
import { createByteCodec, defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

type Read = { offset: number; length: number };
type Channel = { id: number; offset: number; length: number };
type Mask = { width: number; height: number; x: number; y: number; background: number; flags: number };
type Frame = { width: number; height: number; x: number; y: number; channels: Channel[]; mask?: Mask };
type PsdIndex = { frame: Frame; depth: number; baseChannels: number; large: boolean; count: number; layerData: number; resolution: ImageMetadata["resolution"]; size: number };

export function isPsdBytes(bytes: Uint8Array): boolean {
    return bytes[0] === 56 && bytes[1] === 66 && bytes[2] === 80 && bytes[3] === 83;
}

function* read(offset: number, length: number, end: number): Generator<Read, Uint8Array, Uint8Array> {
    if (offset < 0 || length < 0 || offset + length > end) throw new Error("Truncated PSD input");
    const bytes = yield { offset, length };
    if (bytes.length !== length) throw new Error("Truncated PSD input");
    return bytes;
}
function view(bytes: Uint8Array): DataView { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }

function psdLength(value: DataView, offset: number, large: boolean): number {
    const length = large ? Number(value.getBigUint64(offset)) : value.getUint32(offset);
    if (!Number.isSafeInteger(length)) throw new Error("Invalid PSD section length");
    return length;
}

// Channel offsets are relative until the complete layer record table is admitted.
function* psdIndex(size: number): Generator<Read | { frame: Frame; page: number; count: number }, PsdIndex, Uint8Array> {
    const header = yield* read(0, 26, size), h = view(header);
    const version = h.getUint16(4), large = version === 2, lengthBytes = large ? 8 : 4, dimensionLimit = large ? 300000 : 30000;
    if (!isPsdBytes(header) || (version !== 1 && version !== 2)) throw new Error("Unsupported PSD version");
    const channels = h.getUint16(12), height = h.getUint32(14), width = h.getUint32(18), depth = h.getUint16(22), mode = h.getUint16(24);
    const baseChannels = mode === 1 ? 1 : 3;
    if (![1, 3].includes(mode) || ![8, 16].includes(depth) || channels < baseChannels || channels > 56) throw new Error("Unsupported PSD encoding");
    if (!width || !height || width > dimensionLimit || height > dimensionLimit) throw new Error("Invalid PSD dimensions");
    let offset = 26;
    const colorLength = view(yield* read(offset, 4, size)).getUint32(0);
    offset += 4 + colorLength;
    const resourceLength = view(yield* read(offset, 4, size)).getUint32(0), resourceEnd = offset + 4 + resourceLength;
    offset += 4;
    let resolution: ImageMetadata["resolution"];
    while (offset < resourceEnd) {
        const resource = view(yield* read(offset, 7, resourceEnd)), id = resource.getUint16(4), nameLength = resource.getUint8(6);
        offset += 6 + Math.ceil((nameLength + 1) / 2) * 2;
        const length = view(yield* read(offset, 4, resourceEnd)).getUint32(0);
        offset += 4;
        if (id === 1005 && length === 16) {
            const value = view(yield* read(offset, 16, resourceEnd));
            resolution = { x: value.getUint32(0) / 65536, y: value.getUint32(8) / 65536, unit: "inch" };
        }
        offset += length + length % 2;
        if (offset > resourceEnd) throw new Error("Truncated PSD resources");
    }
    const layerLength = psdLength(view(yield* read(offset, lengthBytes, size)), 0, large), layerEnd = offset + lengthBytes + layerLength;
    if (layerEnd > size) throw new Error("Truncated PSD layers");
    offset += lengthBytes;
    let count = 0, channelBytes = 0, layerData = 0, mergedAlpha = channels > baseChannels;
    if (layerLength) {
        const infoLength = psdLength(view(yield* read(offset, lengthBytes, layerEnd)), 0, large), infoEnd = offset + lengthBytes + infoLength;
        if (infoEnd > layerEnd) throw new Error("Truncated PSD layers");
        offset += lengthBytes;
        if (infoLength) {
            const signedCount = view(yield* read(offset, 2, infoEnd)).getInt16(0), recordCount = Math.abs(signedCount); offset += 2;
            mergedAlpha = signedCount < 0;
            for (let i = 0; i < recordCount; i++) {
                const record = view(yield* read(offset, 18, infoEnd)); offset += 18;
                const y = record.getInt32(0), x = record.getInt32(4), layerHeight = record.getInt32(8) - y, layerWidth = record.getInt32(12) - x, channelCount = record.getUint16(16);
                if (layerWidth < 0 || layerHeight < 0 || layerWidth > dimensionLimit || layerHeight > dimensionLimit || channelCount > 56) throw new Error("Unsupported PSD layer dimensions or channels");
                const layerChannels: Channel[] = [];
                for (let channel = 0; channel < channelCount; channel++) {
                    const value = view(yield* read(offset, 2 + lengthBytes, infoEnd)); offset += 2 + lengthBytes;
                    const length = psdLength(value, 2, large);
                    if (length < 2) throw new Error("Truncated PSD layer channel");
                    layerChannels.push({ id: value.getInt16(0), length, offset: channelBytes });
                    channelBytes += length;
                    if (!Number.isSafeInteger(channelBytes) || channelBytes > infoEnd) throw new Error("Truncated PSD layer channel");
                }
                const blend = view(yield* read(offset, 16, infoEnd)), extraEnd = offset + 16 + blend.getUint32(12); offset += 16;
                if (extraEnd > infoEnd) throw new Error("Truncated PSD layer record");
                // Mask data, blending ranges and the padded Pascal name precede tagged data.
                const maskLength = view(yield* read(offset, 4, extraEnd)).getUint32(0); offset += 4;
                const maskEnd = offset + maskLength;
                if (maskEnd > extraEnd) throw new Error("Truncated PSD layer mask");
                let mask: Mask | undefined;
                if (maskLength) {
                    const data = view(yield* read(offset, 18, maskEnd));
                    const top = data.getInt32(0), left = data.getInt32(4), height = data.getInt32(8) - top, width = data.getInt32(12) - left;
                    const flags = data.getUint8(17);
                    if (width < 0 || height < 0 || width > dimensionLimit || height > dimensionLimit) throw new Error("Invalid PSD mask dimensions");
                    mask = { width, height, x: left + (flags & 1 ? x : 0), y: top + (flags & 1 ? y : 0), background: data.getUint8(16), flags };
                }
                offset = maskEnd;
                const rangesLength = view(yield* read(offset, 4, extraEnd)).getUint32(0); offset += 4 + rangesLength;
                const nameLength = (yield* read(offset, 1, extraEnd))[0]!;
                offset += Math.ceil((nameLength + 1) / 4) * 4;
                if (offset > extraEnd) throw new Error("Truncated PSD layer name");
                let divider = false;
                while (offset < extraEnd) {
                    const tag = yield* read(offset, 8, extraEnd), signature = view(tag).getUint32(0);
                    const key = String.fromCharCode(...tag.subarray(4)); offset += 8;
                    if (signature !== 0x3842494d && signature !== 0x38423634) throw new Error("Invalid PSD layer tag signature");
                    const wide = large && ["LMsk", "Lr16", "Lr32", "Layr", "Mt16", "Mt32", "Mtrn", "Alph", "FMsk", "lnk2", "FEid", "FXid", "PxSD"].includes(key);
                    const length = psdLength(view(yield* read(offset, wide ? 8 : 4, extraEnd)), 0, wide); offset += wide ? 8 : 4;
                    const tagEnd = offset + length;
                    if (tagEnd + length % 2 > extraEnd) throw new Error("Truncated PSD layer tag");
                    if (key === "lsct" || key === "lsdk") {
                        const type = view(yield* read(offset, 4, tagEnd)).getUint32(0);
                        if (type > 3) throw new Error("Invalid PSD section divider");
                        divider = type !== 0;
                    }
                    offset = tagEnd + length % 2;
                }
                // Structural records still own channel ranges, but never a raster page.
                if (divider) continue;
                if (!layerWidth || !layerHeight) throw new Error("Unsupported PSD layer dimensions or channels");
                yield { frame: { width: layerWidth, height: layerHeight, x, y, channels: layerChannels, ...(mask ? { mask } : {}) }, page: ++count, count: recordCount };
            }
            layerData = offset;
            if (channelBytes > infoEnd - layerData) throw new Error("Truncated PSD layer channel");
        }
    }
    const frame: Frame = { width, height, x: 0, y: 0, channels: Array.from({ length: channels }, (_, id) => ({ id: id === baseChannels && mergedAlpha ? -1 : id, offset: layerEnd, length: size - layerEnd })) };
    return { frame, depth, baseChannels, large, count, layerData, resolution, size };
}

function psdHeader(index: PsdIndex, selected: Frame | undefined, options?: SharpInputOptions) {
    const page = options?.page ?? 0;
    if (!Number.isInteger(page) || page < 0 || page > index.count) throw new Error("PSD page out of range");
    const { depth, baseChannels, large, resolution, size } = index, { width, height } = index.frame;
    const frame = selected ? { ...selected, channels: selected.channels.map(channel => ({ ...channel, offset: channel.offset + index.layerData })) } : index.frame;
    checkLimitInputPixels(frame.width, frame.height, options);
    const hasAlpha = frame.channels.some(channel => channel.id === -1) || !!(frame.mask && !(frame.mask.flags & 2) && frame.channels.some(channel => channel.id === -2));
    const metadata: ImageMetadata = { format: "psd", width: frame.width, height: frame.height, channels: baseChannels === 1 ? (hasAlpha ? 2 : 1) : (hasAlpha ? 4 : 3), space: baseChannels === 1 ? "b-w" : "srgb", depth: depth === 16 ? "ushort" : "uchar", bitsPerSample: depth, hasAlpha, pages: index.count + 1, size, density: resolution?.x ?? 72, ...(resolution ? { resolution } : {}), virtualCanvas: { width, height, x: frame.x, y: frame.y } };
    return { metadata, frame, depth, baseChannels, composite: page === 0, large };
}

function* psdZipRows(channel: Channel, bytesPerRow: number, height: number): Generator<Read | { work: true } | Uint8Array, void, Uint8Array> {
    const decoder = createByteCodec({ direction: "decode", format: "zlib", chunkSize: 4096 });
    const end = channel.offset + channel.length, samples = new Uint8Array(bytesPerRow);
    let row = 0, filled = 0;
    try {
        for (let offset = channel.offset + 2; offset < end;) {
            const length = Math.min(4096, end - offset);
            // Other planes may read the same borrowed source buffer while this one is suspended.
            const encoded = new Uint8Array(yield* read(offset, length, end));
            offset += length;
            for (const chunk of decoder.push(encoded, offset === end)) {
                yield { work: true };
                for (let start = 0; start < chunk.length;) {
                    if (row === height) throw new Error("Invalid PSD ZIP channel length");
                    const take = Math.min(bytesPerRow - filled, chunk.length - start);
                    samples.set(chunk.subarray(start, start + take), filled);
                    start += take; filled += take;
                    if (filled === bytesPerRow) {
                        row++; filled = 0;
                        // Validate the trailer and exact output length before emitting the final row.
                        if (row < height) yield samples;
                    }
                }
            }
            if (decoder.complete) {
                if (offset !== end || decoder.consumed !== encoded.length) throw new Error("Invalid PSD ZIP trailing data");
                break;
            }
        }
        if (!decoder.complete || row !== height || filled) throw new Error("Truncated PSD ZIP channel");
        yield samples;
    } finally { decoder.close(); }
}

function* psdPlaneRows(header: ReturnType<typeof readPsdHeader>): Generator<Read | { work: true } | { row: number; data: Uint8Array; data16?: Uint16Array }, void, Uint8Array> {
    const { frame, depth, baseChannels } = header, bytesPerRow = frame.width * depth / 8;
    const { composite, large } = header, rowLengthBytes = large ? 4 : 2;
    const planes: { channel: Channel; offset: number; lengths?: Uint16Array | Uint32Array; zip?: ReturnType<typeof psdZipRows> }[] = [];
    let compositeOffset = frame.channels[0]!.offset + 2;
    const compositeCompression = composite ? view(yield* read(frame.channels[0]!.offset, 2, frame.channels[0]!.offset + frame.channels[0]!.length)).getUint16(0) : 0;
    if (compositeCompression === 1) compositeOffset += frame.channels.length * frame.height * rowLengthBytes;
    try {
        for (let index = 0; index < frame.channels.length; index++) {
            const channel = frame.channels[index]!, end = channel.offset + channel.length;
            if (!composite && channel.id < -1) continue;
            const compression = composite ? compositeCompression : view(yield* read(channel.offset, 2, end)).getUint16(0);
            if (compression !== 0 && compression !== 1 && (compression !== 2 || composite)) throw new Error("Unsupported PSD compression");
            if (compression === 2) {
                planes.push({ channel, offset: channel.offset + 2, zip: psdZipRows(channel, bytesPerRow, frame.height) });
                continue;
            }
            let offset = composite ? compositeOffset : channel.offset + 2;
            let lengths: Uint16Array | Uint32Array | undefined;
            if (compression === 1) {
                const tableOffset = composite ? channel.offset + 2 + index * frame.height * rowLengthBytes : offset;
                const table = view(yield* read(tableOffset, frame.height * rowLengthBytes, end));
                lengths = large ? new Uint32Array(frame.height) : new Uint16Array(frame.height);
                for (let row = 0; row < frame.height; row++) lengths[row] = large ? table.getUint32(row * rowLengthBytes) : table.getUint16(row * rowLengthBytes);
                if (!composite) offset += frame.height * rowLengthBytes;
            }
            let length = bytesPerRow * frame.height;
            if (lengths) { length = 0; for (const rowLength of lengths) length += rowLength; }
            if (offset + length > end) throw new Error("Truncated PSD channel");
            planes.push({ channel, offset, ...(lengths ? { lengths } : {}) });
            if (composite) compositeOffset = offset + length;
        }
        for (let row = 0; row < frame.height; row++) {
            const data = new Uint8Array(frame.width * 4), data16 = depth === 16 ? new Uint16Array(frame.width * 4) : undefined;
            for (let x = 0; x < frame.width; x++) { data[x * 4 + 3] = 255; if (data16) data16[x * 4 + 3] = 65535; }
            for (const plane of planes) {
                const length = plane.lengths?.[row] ?? bytesPerRow;
                let encoded: Uint8Array;
                if (plane.zip) {
                    let next = plane.zip.next();
                    while (!next.done && !(next.value instanceof Uint8Array)) {
                        next = plane.zip.next(yield next.value);
                    }
                    if (next.done || !(next.value instanceof Uint8Array)) throw new Error("Truncated PSD ZIP channel");
                    encoded = next.value;
                } else {
                    encoded = yield* read(plane.offset, length, plane.channel.offset + plane.channel.length); plane.offset += length;
                }
                if (plane.channel.id < -1 || plane.channel.id >= baseChannels) continue;
                let samples = encoded;
                if (plane.lengths) {
                    samples = new Uint8Array(bytesPerRow);
                    const codec = new RustByteDecoder(CodecFormat.PackBits), overflow = new Uint8Array(1);
                    let source = 0, target = 0;
                    try {
                        for (;;) {
                            // Read through trailing no-op packets, rejecting even one extra pixel.
                            const step = codec.push(encoded.subarray(source), target < samples.length ? samples.subarray(target) : overflow, true);
                            source += step.read; target += step.written;
                            if (target > samples.length || step.status === CodecStatus.TruncatedLiteral || step.status === CodecStatus.TruncatedRepeat) throw new Error("Invalid PSD RLE row");
                            if (step.status === CodecStatus.End) break;
                        }
                        if (target !== samples.length) throw new Error("Truncated PSD RLE row");
                    } finally { codec.close(); }
                }
                for (let x = 0; x < frame.width; x++) {
                    const sample = depth === 16 ? samples[x * 2]! * 256 + samples[x * 2 + 1]! : samples[x]! * 257;
                    const components = plane.channel.id === -1 ? [3] : baseChannels === 1 ? [0, 1, 2] : [plane.channel.id];
                    for (const component of components) { data[x * 4 + component] = Math.round(sample / 257); if (data16) data16[x * 4 + component] = sample; }
                }
            }
            // PSD merged RGB pixels carry a white matte; layer samples are straight.
            if (composite && baseChannels === 3 && header.metadata.hasAlpha) {
                for (let x = 0; x < frame.width; x++) {
                    const alpha = data16 ? data16[x * 4 + 3]! : data[x * 4 + 3]! * 257;
                    for (let channel = 0; channel < 3; channel++) {
                        const index = x * 4 + channel, sample = data16 ? data16[index]! : data[index]! * 257;
                        const straight = alpha ? Math.max(0, Math.min(65535, (sample + alpha - 65535) * 65535 / alpha)) : 0;
                        data[index] = Math.round(straight / 257);
                        if (data16) data16[index] = Math.round(straight);
                    }
                }
            }
            yield { row, data, ...(data16 ? { data16 } : {}) };
        }
    } finally { for (const plane of planes) plane.zip?.return(); }
}

function* psdRows(header: ReturnType<typeof readPsdHeader>): ReturnType<typeof psdPlaneRows> {
    const { frame } = header, mask = frame.mask, channel = frame.channels.find(channel => channel.id === -2);
    if (!mask || mask.flags & 2 || !channel) { yield* psdPlaneRows(header); return; }
    const maskRows = psdPlaneRows({ ...header, baseChannels: 1, composite: false,
        frame: { ...mask, channels: [{ ...channel, id: 0 }] } });
    let nextMask = maskRows.next();
    try {
        const rows = psdPlaneRows(header);
        try {
            let next = rows.next();
            while (!next.done) {
                if (!("row" in next.value)) { next = rows.next(yield next.value); continue; }
                const { row, data, data16 } = next.value, maskY = frame.y + row - mask.y;
                // Skip leading mask rows using the same bounded decoder, retaining only one row.
                while (!nextMask.done && (!("row" in nextMask.value) || nextMask.value.row < maskY)) {
                    nextMask = "row" in nextMask.value ? maskRows.next() : maskRows.next(yield nextMask.value);
                }
                const maskRow = !nextMask.done && "row" in nextMask.value && nextMask.value.row === maskY ? nextMask.value : undefined;
                for (let x = 0; x < frame.width; x++) {
                    const maskX = frame.x + x - mask.x;
                    let alpha = maskRow && maskX >= 0 && maskX < mask.width
                        ? maskRow.data16 ? maskRow.data16[maskX * 4]! : maskRow.data[maskX * 4]! * 257
                        : mask.background * 257;
                    if (mask.flags & 4) alpha = 65535 - alpha;
                    const index = x * 4 + 3;
                    if (data16) { data16[index] = Math.round(data16[index]! * alpha / 65535); data[index] = Math.round(data16[index]! / 257); }
                    else data[index] = Math.round(data[index]! * alpha / 65535);
                }
                yield next.value;
                next = rows.next();
            }
        } finally { rows.return(); }
        // Validate the remainder even when the mask extends beyond the layer.
        while (!nextMask.done) nextMask = "row" in nextMask.value ? maskRows.next() : maskRows.next(yield nextMask.value);
    } finally { maskRows.return(); }
}

export function readPsdHeader(bytes: Uint8Array, options?: SharpInputOptions) {
    const steps = psdIndex(bytes.length); let next = steps.next(), selected: Frame | undefined;
    while (!next.done) {
        if ("frame" in next.value) {
            if (next.value.page === options?.page) selected = next.value.frame;
            next = steps.next();
        } else next = steps.next(bytes.subarray(next.value.offset, next.value.offset + next.value.length));
    }
    return psdHeader(next.value, selected, options);
}

export function decodePsdImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const header = readPsdHeader(bytes, options), data = new Uint8Array(header.metadata.width * header.metadata.height * 4), data16 = header.depth === 16 ? new Uint16Array(data.length) : undefined;
    const steps = psdRows(header); let next = steps.next();
    try {
        while (!next.done) {
            if ("offset" in next.value) next = steps.next(bytes.subarray(next.value.offset, next.value.offset + next.value.length));
            else if ("work" in next.value) next = steps.next();
            else { const offset = next.value.row * header.metadata.width * 4; data.set(next.value.data, offset); if (data16) data16.set(next.value.data16!, offset); next = steps.next(); }
        }
    } finally { steps.return(); }
    return { ...header.metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function readPsdFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
    const steps = psdIndex(source.size); let next = steps.next(), selected: Frame | undefined;
    while (!next.done) {
        await defaultRuntime.yieldTurn(signal);
        if ("frame" in next.value) {
            if (next.value.page === options?.page) selected = next.value.frame;
            next = steps.next();
        } else {
            const bytes = await source.read(next.value.offset, next.value.length, { signal });
            signal.throwIfAborted();
            next = steps.next(bytes);
        }
    }
    signal.throwIfAborted();
    return psdHeader(next.value, selected, options);
}

/** Retain validated layer records, never raster data. Source and storage stay caller-owned. */
export async function createPsdReader(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal) {
    signal.throwIfAborted();
    const signature = await source.read(0, Math.min(4, source.size), { signal });
    signal.throwIfAborted();
    if (signature.length !== Math.min(4, source.size)) throw new Error("Truncated PSD input");
    if (!isPsdBytes(signature)) return;
    const steps = psdIndex(source.size), io = { signal };
    let next = steps.next(), directory = 0;
    while (!next.done) {
        await defaultRuntime.yieldTurn(signal);
        if ("frame" in next.value) {
            const { frame, page, count } = next.value;
            if (page === 1) directory = storage.allocate(count * 16);
            // One bounded record (at most 56 channels) lives outside paged storage.
            const bytes = new Uint8Array(48 + frame.channels.length * 24), record = view(bytes);
            record.setUint32(0, frame.width); record.setUint32(4, frame.height);
            record.setInt32(8, frame.x); record.setInt32(12, frame.y);
            record.setUint32(16, frame.channels.length);
            if (frame.mask) {
                record.setUint32(20, 1); record.setUint32(24, frame.mask.width); record.setUint32(28, frame.mask.height);
                record.setInt32(32, frame.mask.x); record.setInt32(36, frame.mask.y);
                record.setUint32(40, frame.mask.background); record.setUint32(44, frame.mask.flags);
            }
            for (const [index, channel] of frame.channels.entries()) {
                const start = 48 + index * 24;
                record.setInt32(start, channel.id); record.setFloat64(start + 8, channel.offset); record.setFloat64(start + 16, channel.length);
            }
            const position = storage.allocate(bytes.length);
            await storage.write(position, bytes, io);
            const entry = new Uint8Array(16), pointers = view(entry);
            pointers.setFloat64(0, position); pointers.setFloat64(8, bytes.length);
            await storage.write(directory + (page - 1) * 16, entry, io);
            signal.throwIfAborted();
            next = steps.next();
        } else {
            const bytes = await source.read(next.value.offset, next.value.length, io);
            signal.throwIfAborted();
            next = steps.next(bytes);
        }
    }
    const index = next.value;
    return async (options?: SharpInputOptions) => {
        signal.throwIfAborted();
        const page = options?.page ?? 0;
        if (!Number.isInteger(page) || page < 0 || page > index.count) throw new Error("PSD page out of range");
        let frame: Frame | undefined;
        if (page) {
            const entry = await storage.read(directory + (page - 1) * 16, 16, io);
            signal.throwIfAborted();
            if (entry.length !== 16) throw new Error("Truncated PSD index storage");
            const pointers = view(entry), position = pointers.getFloat64(0), length = pointers.getFloat64(8);
            const bytes = await storage.read(position, length, io);
            signal.throwIfAborted();
            if (bytes.length !== length) throw new Error("Truncated PSD index storage");
            const record = view(bytes), channels: Channel[] = [];
            for (let i = 0; i < record.getUint32(16); i++) {
                const start = 48 + i * 24;
                channels.push({ id: record.getInt32(start), offset: record.getFloat64(start + 8), length: record.getFloat64(start + 16) });
            }
            frame = { width: record.getUint32(0), height: record.getUint32(4), x: record.getInt32(8), y: record.getInt32(12), channels,
                ...(record.getUint32(20) ? { mask: { width: record.getUint32(24), height: record.getUint32(28), x: record.getInt32(32), y: record.getInt32(36), background: record.getUint32(40), flags: record.getUint32(44) } } : {}) };
        }
        return psdHeader(index, frame, options);
    };
}

export async function decodePsdToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const header = await readPsdFromSource(source, signal, options), { metadata } = header;
    const position = storage.allocate(metadata.width * metadata.height * 4), storedData16 = header.depth === 16 ? { position: storage.allocate(metadata.width * metadata.height * 8), length: metadata.width * metadata.height * 4 } : undefined;
    const steps = psdRows(header); let next = steps.next();
    try {
        while (!next.done) {
            await defaultRuntime.yieldTurn(signal);
            if ("offset" in next.value) {
                const bytes = await source.read(next.value.offset, next.value.length, { signal });
                signal.throwIfAborted();
                next = steps.next(bytes);
            } else if ("work" in next.value) next = steps.next();
            else {
                await storage.write(position + next.value.row * metadata.width * 4, next.value.data, { signal });
                if (storedData16) await storage.write(storedData16.position + next.value.row * metadata.width * 8, new Uint8Array(next.value.data16!.buffer), { signal });
                signal.throwIfAborted();
                next = steps.next();
            }
        }
    } finally { steps.return(); }
    signal.throwIfAborted();
    return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
