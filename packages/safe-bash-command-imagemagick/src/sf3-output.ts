import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import { crc32 } from "safe-bash-checksum-engine/crc32";

/** SF3 RGB: little-endian unsigned samples, with a CRC of the image header and pixels. */
function* sf3Chunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha" | "depth" | "bitsPerSample">, depth?: number): Generator<Uint8Array | { pixel: number; count: number }, void, Uint8Array | Uint16Array> {
    const { width, height } = image;
    depth ??= image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
    if (depth !== 8 && depth !== 16) throw new Error("SF3 output supports 8-bit and 16-bit RGB samples");
    if (image.hasAlpha) throw new Error("SF3 output supports RGB images; remove alpha before writing");
    const sampleBytes = depth / 8;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 0xffffffff || height > 0xffffffff || !Number.isSafeInteger(30 + width * height * 3 * sampleBytes)) throw new Error("SF3 dimensions exceed the supported image size");
    const header = new Uint8Array(30), view = new DataView(header.buffer);
    header.set([129, 83, 70, 51, 0, 224, 208, 13, 10, 10, 3]);
    view.setUint32(16, width, true);
    view.setUint32(20, height, true);
    view.setUint32(24, 1, true);
    header[28] = 3;
    header[29] = 0x10 | sampleBytes;
    let checksum = crc32(header.subarray(16));
    // Compute the checksum before emitting the header, including for non-seekable sinks.
    for (let pass = 0; pass < 2; pass++) {
        if (pass === 1) { view.setUint32(11, checksum, true); yield header; }
        for (let pixel = 0; pixel < width * height; pixel += 2048) {
            const count = Math.min(2048, width * height - pixel), samples = yield { pixel, count };
            const bytes = new Uint8Array(count * 3 * sampleBytes), output = new DataView(bytes.buffer);
            const scale = samples instanceof Uint16Array ? 65535 : 255;
            for (let i = 0; i < count; i++) for (let channel = 0; channel < 3; channel++) {
                const value = Math.round(samples[i * 4 + channel]! * (depth === 8 ? 255 : 65535) / scale);
                if (depth === 8) bytes[i * 3 + channel] = value;
                else output.setUint16((i * 3 + channel) * 2, value, true);
            }
            if (pass === 0) checksum = crc32(bytes, checksum);
            else yield bytes;
        }
    }
}

export function* encodeSf3ImageSteps(image: RgbaImage, depth?: number): Generator<void, Uint8Array> {
    const steps = sf3Chunks(image, depth), samples = image.data16 ?? image.data;
    let next = steps.next(), output: Uint8Array | undefined, offset = 0;
    while (!next.done) {
        yield;
        if (next.value instanceof Uint8Array) {
            output ??= new Uint8Array(30 + image.width * image.height * 3 * (next.value[29]! & 15));
            output.set(next.value, offset); offset += next.value.length;
            next = steps.next();
        } else {
            const { pixel, count } = next.value;
            next = steps.next(samples.subarray(pixel * 4, (pixel + count) * 4));
        }
    }
    return output!;
}

export async function* encodeSf3FromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, depth?: number): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Header, 2048 RGBA16 pixels, an alignment copy, and the encoded RGB16 chunk.
    const release = storage.memoryBudget?.reserve(30 + 2 * 16384 + 12288);
    try {
        const steps = sf3Chunks(image, depth);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { pixel, count } = next.value, wide = image.storedData16;
                const length = count * (wide ? 8 : 4);
                const bytes = await storage.read((wide?.position ?? image.position) + pixel * (wide ? 8 : 4), length, { signal });
                if (bytes.length !== length) throw new Error("Truncated SF3 pixel storage");
                next = steps.next(wide ? new Uint16Array(new Uint8Array(bytes).buffer) : bytes);
            }
        }
    } finally { release?.(); }
}
