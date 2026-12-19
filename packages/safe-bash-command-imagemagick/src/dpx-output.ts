import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { OutputEncodeOptions } from "./raw-output.js";

// DPX V2.0, one unsigned RGB(A) element, top-to-bottom, uncompressed.
// Filled method A packs three 10-bit samples per word or one 12-bit sample per short.
function* dpxChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha" | "depth" | "bitsPerSample">, options: OutputEncodeOptions): Generator<Uint8Array | { pixel: number; count: number }, void, Uint8Array | Uint16Array> {
    const { width, height } = image, channels = image.hasAlpha ? 4 : 3;
    const depth = options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
    if (![8, 10, 12, 16].includes(depth)) throw new Error("DPX depth must be 8, 10, 12 or 16");
    const rowBytes = depth === 10 ? Math.ceil(width * channels / 3) * 4 : width * channels * (depth === 8 ? 1 : 2);
    const size = 8192 + rowBytes * height;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || !Number.isSafeInteger(size) || size > 0xffffffff) throw new Error("DPX dimensions exceed the 32-bit file size limit");
    const little = options.endian === "lsb", header = new Uint8Array(8192), view = new DataView(header.buffer);
    view.setUint32(0, 0x53445058, little);
    view.setUint32(4, 8192, little);
    header.set(new TextEncoder().encode("V2.0"), 8);
    view.setUint32(16, size, little);
    view.setUint32(20, 1, little);
    view.setUint32(24, 1664, little);
    view.setUint32(28, 384, little);
    view.setUint32(660, 0xffffffff, little);
    view.setUint16(770, 1, little);
    view.setUint32(772, width, little);
    view.setUint32(776, height, little);
    header[800] = image.hasAlpha ? 51 : 50;
    header[803] = depth;
    view.setUint16(804, depth === 10 || depth === 12 ? 1 : 0, little);
    view.setUint32(808, 8192, little);
    yield header;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 768) {
        // Multiples of three pixels preserve 10-bit word boundaries for RGB and RGBA.
        const count = Math.min(768, width - x), samples = yield { pixel: y * width + x, count };
        const data = new Uint8Array(depth === 10 ? Math.ceil(count * channels / 3) * 4 : count * channels * (depth === 8 ? 1 : 2));
        const output = new DataView(data.buffer), scale = samples instanceof Uint16Array ? 65535 : 255;
        for (let pixel = 0; pixel < count; pixel++) for (let channel = 0; channel < channels; channel++) {
            const sample = pixel * channels + channel, value = Math.round(samples[pixel * 4 + channel]! * (2 ** depth - 1) / scale);
            if (depth === 8) data[sample] = value;
            else if (depth === 10) {
                const offset = Math.floor(sample / 3) * 4;
                output.setUint32(offset, output.getUint32(offset, little) | (value << (22 - sample % 3 * 10)), little);
            } else output.setUint16(sample * 2, depth === 12 ? value << 4 : value, little);
        }
        yield data;
    }
}

export function* encodeDpxImageSteps(image: RgbaImage, options: OutputEncodeOptions): Generator<void, Uint8Array, void> {
    const steps = dpxChunks(image, options);
    let next = steps.next(), offset = 0;
    const header = next.value as Uint8Array;
    const output = new Uint8Array(new DataView(header.buffer).getUint32(16, options.endian === "lsb"));
    while (!next.done) {
        yield;
        if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
        else {
            const { pixel, count } = next.value, samples = image.data16 ?? image.data;
            next = steps.next(samples.subarray(pixel * 4, (pixel + count) * 4));
        }
    }
    return output;
}

export async function* encodeDpxFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, options: OutputEncodeOptions): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Header plus a 768-pixel RGBA16 read, alignment copy and encoded span.
    const release = storage.memoryBudget?.reserve(8192 + 3 * 6144);
    try {
        const steps = dpxChunks(image, options);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { pixel, count } = next.value, wide = image.storedData16;
                const length = count * (wide ? 8 : 4);
                const bytes = await storage.read((wide?.position ?? image.position) + pixel * (wide ? 8 : 4), length, { signal });
                if (bytes.length !== length) throw new Error("Truncated DPX pixel storage");
                next = steps.next(wide ? new Uint16Array(new Uint8Array(bytes).buffer) : bytes);
            }
        }
    } finally { release?.(); }
}
