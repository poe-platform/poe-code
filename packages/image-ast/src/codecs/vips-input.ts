import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function isVipsBytes(bytes: Uint8Array): boolean {
    return bytes.length >= 4 && (bytes[0] === 8 && bytes[1] === 242 && bytes[2] === 166 && bytes[3] === 182
        || bytes[0] === 182 && bytes[1] === 166 && bytes[2] === 242 && bytes[3] === 8);
}

export function readVipsHeader(bytes: Uint8Array, size = bytes.length) {
    if (!isVipsBytes(bytes) || bytes.length < 64) throw new Error("Invalid VIPS header");
    const littleEndian = bytes[0] === 182, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(4, littleEndian), height = view.getUint32(8, littleEndian), channels = view.getUint32(12, littleEndian);
    const bandFormat = view.getUint32(20, littleEndian), coding = view.getUint32(24, littleEndian), interpretation = view.getUint32(28, littleEndian);
    if (!width || !height || !Number.isSafeInteger(width * height * 12)) throw new Error("Invalid VIPS dimensions");
    const grayscale = interpretation === 1 || interpretation === 26;
    if ((channels !== 1 && channels !== 2 && channels !== 3 && channels !== 4) || coding !== 0 || (bandFormat !== 0 && bandFormat !== 2)
        || (grayscale ? channels < 1 || channels > 2 : interpretation !== 22 || channels < 3 || channels > 4)
        || (interpretation === 1 && bandFormat !== 0) || (interpretation === 26 && bandFormat !== 2)) {
        throw new Error("Unsupported VIPS pixel layout");
    }
    const sampleBytes = bandFormat === 0 ? 1 : 2;
    if (!Number.isSafeInteger(size) || size - 64 < width * height * channels * sampleBytes) throw new Error("Truncated VIPS raster");
    const x = view.getFloat32(32, littleEndian) * 10, y = view.getFloat32(36, littleEndian) * 10;
    const metadata: ImageMetadata = { format: "vips", width, height, channels, space: grayscale ? "b-w" : "srgb",
        depth: sampleBytes === 1 ? "uchar" : "ushort", bitsPerSample: sampleBytes * 8, hasAlpha: channels === 2 || channels === 4,
        endian: littleEndian ? "lsb" : "msb", density: Number.isFinite(x) && x > 0 ? x * 2.54 : 72, size,
        ...(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 ? { resolution: { x, y, unit: "cm" as const } } : {}) };
    return { metadata, sampleBytes, littleEndian };
}

function vipsPixels(bytes: Uint8Array, header: ReturnType<typeof readVipsHeader>) {
    const { metadata: { channels, hasAlpha }, sampleBytes, littleEndian } = header;
    const count = bytes.length / (channels * sampleBytes), data = new Uint8Array(count * 4);
    const data16 = sampleBytes === 2 ? new Uint16Array(count * 4) : undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let pixel = 0; pixel < count; pixel++) for (let channel = 0; channel < 4; channel++) {
        const sample = channel === 3 ? channels - 1 : channels < 3 ? 0 : channel;
        const offset = (pixel * channels + sample) * sampleBytes, index = pixel * 4 + channel;
        const value = channel === 3 && !hasAlpha ? sampleBytes === 1 ? 255 : 65535
            : sampleBytes === 1 ? bytes[offset]! : view.getUint16(offset, littleEndian);
        data[index] = sampleBytes === 1 ? value : Math.round(value / 257);
        if (data16) data16[index] = value;
    }
    return { data, ...(data16 ? { data16 } : {}) };
}

export function decodeVipsImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const header = readVipsHeader(bytes), { metadata, sampleBytes } = header, { width, height, channels } = metadata;
    checkLimitInputPixels(width, height, options);
    const data = new Uint8Array(width * height * 4), data16 = sampleBytes === 2 ? new Uint16Array(data.length) : undefined;
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        const count = Math.min(1024, width * height - pixel), start = 64 + pixel * channels * sampleBytes;
        const chunk = vipsPixels(bytes.subarray(start, start + count * channels * sampleBytes), header);
        data.set(chunk.data, pixel * 4);
        if (data16) data16.set(chunk.data16!, pixel * 4);
    }
    return { ...metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function decodeVipsToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const bytes = await source.read(0, Math.min(64, source.size), { signal });
    signal.throwIfAborted();
    const header = readVipsHeader(bytes, source.size), { metadata, sampleBytes } = header, { width, height, channels } = metadata;
    checkLimitInputPixels(width, height, options);
    // Charge the byte preview and retained 16-bit samples before decoding any pixels.
    const length = width * height * 4, position = storage.allocate(length * (sampleBytes === 2 ? 3 : 1));
    const storedData16 = sampleBytes === 2 ? { position: position + length, length } : undefined;
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        await defaultRuntime.yieldTurn(signal);
        signal.throwIfAborted();
        const count = Math.min(1024, width * height - pixel), inputLength = count * channels * sampleBytes;
        const input = await source.read(64 + pixel * channels * sampleBytes, inputLength, { signal });
        signal.throwIfAborted();
        if (input.length !== inputLength) throw new Error("Truncated VIPS raster");
        const chunk = vipsPixels(input, header);
        await storage.write(position + pixel * 4, chunk.data, { signal });
        signal.throwIfAborted();
        if (storedData16) {
            await storage.write(storedData16.position + pixel * 8, new Uint8Array(chunk.data16!.buffer), { signal });
            signal.throwIfAborted();
        }
    }
    return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
