import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

export function isDcmBytes(bytes: Uint8Array): boolean {
    return bytes[128] === 68 && bytes[129] === 73 && bytes[130] === 67 && bytes[131] === 77;
}

type Read = { position: number; length: number };
function* dcmHeader(size: number, options?: SharpInputOptions): Generator<Read, { metadata: ImageMetadata; position: number }, Uint8Array> {
    if (size < 132 || !Number.isSafeInteger(size)) throw new Error("Truncated DCM header");
    if (options?.page) throw new Error("Unsupported DCM frame");
    if (!isDcmBytes(yield { position: 0, length: 132 })) throw new Error("Invalid DCM signature");
    let cursor = 132, syntax = "", width = 0, height = 0, channels = 0, bits = 0, stored = 0, high = -1, signed = -1, planar = 0, photo = "";
    while (cursor < size) {
        if (size - cursor < 8) throw new Error("Truncated DCM element");
        const header = yield { position: cursor, length: 8 }, view = new DataView(header.buffer, header.byteOffset, header.byteLength);
        const group = view.getUint16(0, true), tag = group * 65536 + view.getUint16(2, true);
        if (group !== 2 && syntax !== "1.2.840.10008.1.2.1") throw new Error("Unsupported DCM transfer syntax");
        const vr = String.fromCharCode(header[4]!, header[5]!);
        let length = view.getUint16(6, true);
        cursor += 8;
        if (["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "UC", "UN", "UR", "UT", "SV", "UV"].includes(vr)) {
            if (size - cursor < 4) throw new Error("Truncated DCM element");
            const bytes = yield { position: cursor, length: 4 };
            length = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true); cursor += 4;
        }
        if (length === 0xffffffff) throw new Error("Unsupported DCM undefined-length element");
        if (length > size - cursor) throw new Error("Truncated DCM element");
        if (tag === 0x7fe00010) {
            if (!width || !height || !Number.isSafeInteger(width * height * 12)) throw new Error("Invalid DCM dimensions");
            if (signed !== 0 || (bits !== 8 && bits !== 16) || stored !== bits || high !== bits - 1) throw new Error("Unsupported DCM sample layout");
            if (!((channels === 1 && photo === "MONOCHROME2") || (channels === 3 && photo === "RGB" && bits === 8 && planar === 0))) throw new Error("Unsupported DCM color layout");
            if (vr !== "OB" && vr !== "OW") throw new Error("Unsupported DCM pixel data");
            const rasterSize = width * height * channels * (bits / 8);
            if (length !== rasterSize + rasterSize % 2) throw new Error("Invalid DCM raster size");
            checkLimitInputPixels(width, height, options);
            const metadata: ImageMetadata = { format: "dcm", width, height, channels, depth: bits === 16 ? "ushort" : "uchar",
                bitsPerSample: bits, space: channels === 1 ? (bits === 16 ? "grey16" : "b-w") : "srgb", endian: "lsb", hasAlpha: false, density: 72, size };
            return { metadata, position: cursor };
        }
        if (tag === 0x00020010 || tag === 0x00280004 || tag === 0x00280008) {
            if (length > 64) throw new Error("Invalid DCM text value");
            const bytes = yield { position: cursor, length };
            const value = new TextDecoder().decode(bytes.subarray(0, bytes[length - 1] === 0 ? length - 1 : length)).trim();
            if (tag === 0x00020010) syntax = value;
            else if (tag === 0x00280004) photo = value;
            else if (value !== "1") throw new Error("Unsupported DCM multi-frame data");
        } else if ([0x00280002, 0x00280006, 0x00280010, 0x00280011, 0x00280100, 0x00280101, 0x00280102, 0x00280103].includes(tag)) {
            if (vr !== "US" || length !== 2) throw new Error("Invalid DCM image attribute");
            const bytes = yield { position: cursor, length: 2 }, value = bytes[0]! + bytes[1]! * 256;
            switch (tag) {
                case 0x00280002: channels = value; break;
                case 0x00280006: planar = value; break;
                case 0x00280010: height = value; break;
                case 0x00280011: width = value; break;
                case 0x00280100: bits = value; break;
                case 0x00280101: stored = value; break;
                case 0x00280102: high = value; break;
                case 0x00280103: signed = value; break;
            }
        } else if (tag === 0x00281052 || tag === 0x00281053) throw new Error("Unsupported DCM rescale transform");
        cursor += length;
    }
    throw new Error("Missing DCM pixel data");
}

export function readDcmHeader(bytes: Uint8Array, options?: SharpInputOptions) {
    const steps = dcmHeader(bytes.length, options);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        const { position, length } = next.value;
        next = steps.next(bytes.subarray(position, position + length));
    }
    return next.value;
}

export async function readDcmFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
    signal.throwIfAborted();
    const reader = new SourceBytes(source, signal, "DCM"), steps = dcmHeader(source.size, options);
    let next = steps.next();
    while (!next.done) {
        const { position, length } = next.value;
        next = steps.next(await reader.read(position, length));
    }
    return next.value;
}

function dcmPixels(bytes: Uint8Array, channels: number, sampleBytes: number) {
    const count = bytes.length / (channels * sampleBytes), data = new Uint8Array(count * 4);
    const data16 = sampleBytes === 2 ? new Uint16Array(count * 4) : undefined;
    for (let pixel = 0; pixel < count; pixel++) {
        for (let channel = 0; channel < 3; channel++) {
            const offset = (pixel * channels + (channels === 1 ? 0 : channel)) * sampleBytes;
            const value = bytes[offset]! + (sampleBytes === 2 ? bytes[offset + 1]! * 256 : 0), target = pixel * 4 + channel;
            data[target] = sampleBytes === 2 ? Math.round(value / 257) : value;
            if (data16) data16[target] = value;
        }
        data[pixel * 4 + 3] = 255;
        if (data16) data16[pixel * 4 + 3] = 65535;
    }
    return { data, data16 };
}

export function decodeDcmImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, position } = readDcmHeader(bytes, options), { width, height, channels } = metadata;
    const sampleBytes = metadata.depth === "ushort" ? 2 : 1;
    const data = new Uint8Array(width * height * 4), data16 = sampleBytes === 2 ? new Uint16Array(data.length) : undefined;
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        options?.signal?.throwIfAborted();
        const count = Math.min(1024, width * height - pixel), offset = position + pixel * channels * sampleBytes;
        const chunk = dcmPixels(bytes.subarray(offset, offset + count * channels * sampleBytes), channels, sampleBytes);
        data.set(chunk.data, pixel * 4);
        if (data16) data16.set(chunk.data16!, pixel * 4);
    }
    return { ...metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function decodeDcmToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const entry = await readDcmFromSource(source, signal, options), { metadata } = entry, { width, height, channels } = metadata;
    const sampleBytes = metadata.depth === "ushort" ? 2 : 1, length = width * height * 4;
    const position = storage.allocate(length * (sampleBytes === 2 ? 3 : 1));
    const storedData16 = sampleBytes === 2 ? { position: position + length, length } : undefined;
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        await defaultRuntime.yieldTurn(signal); signal.throwIfAborted();
        const count = Math.min(1024, width * height - pixel), inputLength = count * channels * sampleBytes;
        const bytes = await source.read(entry.position + pixel * channels * sampleBytes, inputLength, { signal });
        signal.throwIfAborted();
        if (bytes.length !== inputLength) throw new Error("Truncated DCM raster");
        const chunk = dcmPixels(bytes, channels, sampleBytes);
        await storage.write(position + pixel * 4, chunk.data, { signal }); signal.throwIfAborted();
        if (storedData16) {
            await storage.write(storedData16.position + pixel * 8, new Uint8Array(chunk.data16!.buffer), { signal }); signal.throwIfAborted();
        }
    }
    return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
