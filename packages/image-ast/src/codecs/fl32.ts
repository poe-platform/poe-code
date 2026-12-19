import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function isFl32Bytes(bytes: Uint8Array): boolean {
    return bytes[0] === 70 && bytes[1] === 76 && bytes[2] === 51 && bytes[3] === 50;
}

export function readFl32Metadata(bytes: Uint8Array, size = bytes.length): ImageMetadata {
    if (!isFl32Bytes(bytes) || bytes.length < 16) throw new Error("Invalid FL32 header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const height = view.getUint32(4, true), width = view.getUint32(8, true), channels = view.getUint32(12, true);
    if (!width || !height || !Number.isSafeInteger(width * height * 28)) throw new Error("Invalid FL32 dimensions");
    if (channels !== 1 && channels !== 2 && channels !== 3 && channels !== 4) throw new Error("Unsupported FL32 channel count");
    if (size - 16 < width * height * channels * 4) throw new Error("Truncated FL32 raster");
    return { format: "fl32", width, height, channels, depth: "float", space: channels <= 2 ? "b-w" : "srgb", hasAlpha: channels === 2 || channels === 4, endian: "lsb", bitsPerSample: 32, density: 72, size };
}

function fl32Pixels(bytes: Uint8Array, channels: number) {
    const count = bytes.length / (channels * 4), data = new Uint8Array(count * 4), data16 = new Uint16Array(count * 4), dataFloat = new Float32Array(count * 4);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let pixel = 0; pixel < count; pixel++) for (let channel = 0; channel < 4; channel++) {
        const sample = channel === 3 ? channels - 1 : channels <= 2 ? 0 : channel;
        const value = channel === 3 && channels % 2 === 1 ? 1 : view.getFloat32((pixel * channels + sample) * 4, true);
        const bounded = Math.max(0, Math.min(1, value)), index = pixel * 4 + channel;
        dataFloat[index] = value;
        data[index] = Math.round(bounded * 255);
        data16[index] = Math.round(bounded * 65535);
    }
    return { data, data16, dataFloat };
}

export function decodeFl32Image(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = readFl32Metadata(bytes), { width, height, channels } = metadata;
    checkLimitInputPixels(width, height, options);
    const length = width * height * 4, data = new Uint8Array(length), data16 = new Uint16Array(length), dataFloat = new Float32Array(length);
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        const count = Math.min(1024, width * height - pixel), start = 16 + pixel * channels * 4;
        const chunk = fl32Pixels(bytes.subarray(start, start + count * channels * 4), channels);
        data.set(chunk.data, pixel * 4); data16.set(chunk.data16, pixel * 4); dataFloat.set(chunk.dataFloat, pixel * 4);
    }
    return { ...metadata, data, data16, dataFloat };
}

export async function decodeFl32ToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(16, source.size), { signal });
    signal.throwIfAborted();
    const metadata = readFl32Metadata(header, source.size), { width, height, channels } = metadata;
    checkLimitInputPixels(width, height, options);
    // Reserve all three sample planes before reading or allocating decoded chunks.
    const length = width * height * 4, position = storage.allocate(length * 7);
    const storedData16 = { position: position + length, length }, storedDataFloat = { position: position + length * 3, length };
    for (let pixel = 0; pixel < width * height; pixel += 1024) {
        await defaultRuntime.yieldTurn(signal);
        const count = Math.min(1024, width * height - pixel), input = await source.read(16 + pixel * channels * 4, count * channels * 4, { signal });
        signal.throwIfAborted();
        if (input.length !== count * channels * 4) throw new Error("Truncated FL32 raster");
        const chunk = fl32Pixels(input, channels), target = pixel * 4;
        await storage.write(position + target, chunk.data, { signal });
        signal.throwIfAborted();
        await storage.write(storedData16.position + target * 2, new Uint8Array(chunk.data16.buffer), { signal });
        signal.throwIfAborted();
        await storage.write(storedDataFloat.position + target * 4, new Uint8Array(chunk.dataFloat.buffer), { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position, storedData16, storedDataFloat };
}
