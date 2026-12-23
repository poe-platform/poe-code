import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function isSf3Bytes(bytes: Uint8Array): boolean {
    return bytes.length >= 11 && [0x81, 0x53, 0x46, 0x33, 0, 0xe0, 0xd0, 13, 10, 10, 3].every((value, i) => bytes[i] === value);
}

export function readSf3Metadata(bytes: Uint8Array, size = bytes.length): ImageMetadata {
    if (!isSf3Bytes(bytes) || bytes.length < 30 || bytes[15] !== 0) throw new Error("Invalid SF3 header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, true), height = view.getUint32(20, true);
    if (!width || !height || !Number.isSafeInteger(width * height * 12)) throw new Error("Invalid SF3 dimensions");
    if (view.getUint32(24, true) !== 1) throw new Error("Unsupported SF3 layers");
    if (bytes[28] !== 3) throw new Error("Unsupported SF3 channel layout");
    if (bytes[29] !== 0x11 && bytes[29] !== 0x12) throw new Error("Unsupported SF3 sample precision");
    const sampleBytes = bytes[29]! & 15;
    if (size - 30 < width * height * 3 * sampleBytes) throw new Error("Truncated SF3 raster");
    // Like ImageMagick, accept the optional whole-file CRC without requiring it.
    return { format: "sf3", width, height, channels: 3, depth: sampleBytes === 1 ? "uchar" : "ushort",
        space: sampleBytes === 1 ? "srgb" : "rgb16", bitsPerSample: sampleBytes * 8, endian: "lsb", density: 72, hasAlpha: false, size };
}

function sf3Pixels(bytes: Uint8Array, sampleBytes: number) {
    const count = bytes.length / (3 * sampleBytes), data = new Uint8Array(count * 4);
    const data16 = sampleBytes === 2 ? new Uint16Array(count * 4) : undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let pixel = 0; pixel < count; pixel++) {
        for (let channel = 0; channel < 3; channel++) {
            const offset = (pixel * 3 + channel) * sampleBytes, target = pixel * 4 + channel;
            const value = sampleBytes === 2 ? view.getUint16(offset, true) : bytes[offset]!;
            data[target] = sampleBytes === 2 ? Math.round(value / 257) : value;
            if (data16) data16[target] = value;
        }
        data[pixel * 4 + 3] = 255;
        if (data16) data16[pixel * 4 + 3] = 65535;
    }
    return { data, data16 };
}

export function decodeSf3Image(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = readSf3Metadata(bytes), { width, height } = metadata;
    checkLimitInputPixels(width, height, options);
    const sampleBytes = metadata.depth === "ushort" ? 2 : 1;
    const data = new Uint8Array(width * height * 4), data16 = sampleBytes === 2 ? new Uint16Array(width * height * 4) : undefined;
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        const count = Math.min(1024, width * height - pixel), offset = 30 + pixel * 3 * sampleBytes;
        const chunk = sf3Pixels(bytes.subarray(offset, offset + count * 3 * sampleBytes), sampleBytes);
        data.set(chunk.data, pixel * 4);
        if (data16) data16.set(chunk.data16!, pixel * 4);
    }
    return { ...metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function decodeSf3ToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(30, source.size), { signal });
    signal.throwIfAborted();
    const metadata = readSf3Metadata(header, source.size), { width, height } = metadata;
    checkLimitInputPixels(width, height, options);
    const sampleBytes = metadata.depth === "ushort" ? 2 : 1, length = width * height * 4;
    // Reserve both the preview and full-precision plane before reading samples.
    const position = storage.allocate(length * (sampleBytes === 2 ? 3 : 1));
    const storedData16 = sampleBytes === 2 ? { position: position + length, length } : undefined;
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        await defaultRuntime.yieldTurn(signal);
        const count = Math.min(1024, width * height - pixel), inputLength = count * 3 * sampleBytes;
        const input = await source.read(30 + pixel * 3 * sampleBytes, inputLength, { signal });
        signal.throwIfAborted();
        if (input.length !== inputLength) throw new Error("Truncated SF3 raster");
        const chunk = sf3Pixels(input, sampleBytes);
        await storage.write(position + pixel * 4, chunk.data, { signal });
        signal.throwIfAborted();
        if (storedData16) {
            await storage.write(storedData16.position + pixel * 8, new Uint8Array(chunk.data16!.buffer), { signal });
            signal.throwIfAborted();
        }
    }
    return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
