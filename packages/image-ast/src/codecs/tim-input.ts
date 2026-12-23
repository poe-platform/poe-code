import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function readTimHeader(bytes: Uint8Array, size: number, options?: SharpInputOptions) {
    options?.signal?.throwIfAborted();
    if (!Number.isSafeInteger(size) || size < 20 || bytes.length < 20) throw new Error("Truncated TIM header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x10) throw new Error("Invalid TIM signature");
    const mode = view.getUint32(4, true);
    if (mode !== 2 && mode !== 3) throw new Error("Unsupported TIM mode");
    const blockLength = view.getUint32(8, true), stride = view.getUint16(16, true) * 2;
    const width = Math.floor(stride / (mode === 2 ? 2 : 3)), height = view.getUint16(18, true);
    if (!width || !height || blockLength !== 12 + stride * height) throw new Error("Invalid TIM image block");
    if (blockLength > size - 8) throw new Error("Truncated TIM raster");
    if (options?.page !== undefined && options.page !== 0) throw new Error("TIM page out of range");
    checkLimitInputPixels(width, height, options);
    const metadata: ImageMetadata = { format: "tim", width, height, channels: 3, depth: "uchar", bitsPerSample: 8,
        space: "srgb", hasAlpha: false, density: 72, size };
    return { metadata, mode, stride };
}

function timRow(bytes: Uint8Array, output: Uint8Array, mode: number) {
    for (let x = 0; x < output.length / 4; x++) {
        if (mode === 2) {
            const pixel = bytes[x * 2]! | (bytes[x * 2 + 1]! << 8);
            for (let channel = 0; channel < 3; channel++) {
                const sample = (pixel >> (channel * 5)) & 31;
                output[x * 4 + channel] = (sample << 3) | (sample >> 2);
            }
        } else {
            output[x * 4] = bytes[x * 3]!;
            output[x * 4 + 1] = bytes[x * 3 + 1]!;
            output[x * 4 + 2] = bytes[x * 3 + 2]!;
        }
        output[x * 4 + 3] = 255;
    }
}

export function decodeTimImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const { metadata, mode, stride } = readTimHeader(bytes, bytes.length, options);
    const data = new Uint8Array(metadata.width * metadata.height * 4), rowBytes = metadata.width * 4;
    for (let y = 0; y < metadata.height; y++) {
        options?.signal?.throwIfAborted();
        timRow(bytes.subarray(20 + y * stride, 20 + (y + 1) * stride), data.subarray(y * rowBytes, (y + 1) * rowBytes), mode);
    }
    return { ...metadata, data };
}

export async function decodeTimToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(20, source.size), { signal });
    signal.throwIfAborted();
    const { metadata, mode, stride } = readTimHeader(header, source.size, options);
    const position = storage.allocate(metadata.width * metadata.height * 4), row = new Uint8Array(metadata.width * 4);
    for (let y = 0; y < metadata.height; y++) {
        await defaultRuntime.yieldTurn(signal);
        const bytes = await source.read(20 + y * stride, stride, { signal });
        signal.throwIfAborted();
        if (bytes.length !== stride) throw new Error("Truncated TIM raster");
        timRow(bytes, row, mode);
        await storage.write(position + y * row.length, row, { signal });
        signal.throwIfAborted();
    }
    return { ...metadata, position };
}
