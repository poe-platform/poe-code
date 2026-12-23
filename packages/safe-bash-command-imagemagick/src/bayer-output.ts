import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { OutputEncodeOptions } from "./raw-output.js";

/** BAYER and BAYERA both store one sample per pixel in repeating RG/GB order. */
function* bayerChunks(image: Pick<RgbaImage, "width" | "height" | "depth" | "bitsPerSample">, options: OutputEncodeOptions): Generator<Uint8Array | { pixel: number; count: number }, void, Uint8Array | Uint16Array> {
    const depth = options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
    if (options.tiffFloatDepth || depth !== 8 && depth !== 16) throw new Error("BAYER output supports unsigned 8-bit or 16-bit samples");
    for (let pixel = 0; pixel < image.width * image.height; pixel += 2048) {
        const count = Math.min(2048, image.width * image.height - pixel);
        const samples = yield { pixel, count };
        const data = new Uint8Array(count * depth / 8), view = new DataView(data.buffer);
        const range = samples instanceof Uint16Array ? 65535 : 255;
        for (let i = 0; i < count; i++) {
            const x = (pixel + i) % image.width, y = Math.floor((pixel + i) / image.width);
            const channel = (x % 2) + (y % 2);
            const sample = Math.round(samples[i * 4 + channel]! * (depth === 16 ? 65535 : 255) / range);
            if (depth === 16) view.setUint16(i * 2, sample, options.endian !== "msb");
            else data[i] = sample;
        }
        yield data;
    }
}

export function* encodeBayerImageSteps(image: RgbaImage, options: OutputEncodeOptions): Generator<void, Uint8Array> {
    const steps = bayerChunks(image, options);
    let next = steps.next();
    const depth = options.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8);
    const output = new Uint8Array(image.width * image.height * depth / 8);
    let offset = 0;
    while (!next.done) {
        yield;
        if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
        else {
            const { pixel, count } = next.value;
            next = steps.next((image.data16 ?? image.data).subarray(pixel * 4, (pixel + count) * 4));
        }
    }
    return output;
}

export async function* encodeBayerFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, options: OutputEncodeOptions): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    const steps = bayerChunks(image, options);
    let next = steps.next();
    // A retained RGBA16 span, its alignment copy and the output span can coexist.
    const release = storage.memoryBudget?.reserve(Math.min(2048, image.width * image.height) * 18);
    try {
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { pixel, count } = next.value, wide = image.storedData16;
                const length = count * (wide ? 8 : 4);
                const bytes = await storage.read((wide?.position ?? image.position) + pixel * (wide ? 8 : 4), length, { signal });
                if (bytes.length !== length) throw new Error("Truncated BAYER pixel storage");
                next = steps.next(wide ? new Uint16Array(new Uint8Array(bytes).buffer) : bytes);
            }
        }
    } finally { release?.(); }
}
