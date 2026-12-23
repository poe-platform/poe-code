import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function readSctHeader(bytes: Uint8Array, size: number, options?: SharpInputOptions): ImageMetadata {
    options?.signal?.throwIfAborted();
    if (!Number.isSafeInteger(size) || size < 2048 || bytes.length < 1080) throw new Error("Truncated SCT header");
    if (bytes[80] !== 67 || bytes[81] !== 84) throw new Error("Unsupported SCT record type");
    const channels = bytes[1025]!, mask = bytes[1026]! * 256 + bytes[1027]!;
    if (!(channels === 3 && mask === 7 || channels === 1 && mask === 8)) throw new Error("Unsupported SCT color separations");
    const dimension = (offset: number) => {
        const text = new TextDecoder().decode(bytes.subarray(offset, offset + 12)).trim();
        if (!text || [...text].some(char => char < "0" || char > "9")) throw new Error("Invalid SCT dimension");
        return Number(text);
    };
    const height = dimension(1056), width = dimension(1068), stride = width + width % 2;
    if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid SCT dimensions");
    if (stride * height * channels > size - 2048) throw new Error("Truncated SCT raster");
    if (options?.page !== undefined && options.page !== 0) throw new Error("SCT page out of range");
    checkLimitInputPixels(width, height, options);
    return { format: "sct", width, height, channels, depth: "uchar", bitsPerSample: 8,
        space: channels === 1 ? "b-w" : "srgb", hasAlpha: false, density: 72, size };
}

// Each row contains its channel planes, each padded to an even byte count.
function* sctPixels(metadata: ImageMetadata): Generator<{ position: number; length: number } | Uint8Array, void, Uint8Array> {
    const stride = metadata.width + metadata.width % 2, chunk = new Uint8Array(Math.min(4096, metadata.width) * 4);
    for (let y = 0; y < metadata.height; y++) {
        for (let x = 0; x < metadata.width; x += 4096) {
            const length = Math.min(4096, metadata.width - x), output = chunk.subarray(0, length * 4);
            output.fill(255);
            for (let channel = 0; channel < metadata.channels; channel++) {
                const bytes = yield { position: 2048 + (y * metadata.channels + channel) * stride + x, length };
                if (bytes.length !== length) throw new Error("Truncated SCT plane");
                for (let i = 0; i < length; i++) {
                    if (metadata.channels === 1) output[i * 4] = output[i * 4 + 1] = output[i * 4 + 2] = bytes[i]!;
                    else output[i * 4 + channel] = bytes[i]!;
                }
            }
            yield output;
        }
    }
}

export function decodeSctImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = readSctHeader(bytes, bytes.length, options), data = new Uint8Array(metadata.width * metadata.height * 4);
    const steps = sctPixels(metadata);
    let next = steps.next(), offset = 0;
    while (!next.done) {
        options?.signal?.throwIfAborted();
        if (next.value instanceof Uint8Array) {
            data.set(next.value, offset); offset += next.value.length;
            next = steps.next(new Uint8Array());
        } else {
            const { position, length } = next.value;
            next = steps.next(bytes.subarray(position, position + length));
        }
    }
    return { ...metadata, data };
}

export async function decodeSctToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(1080, source.size), { signal });
    signal.throwIfAborted();
    const metadata = readSctHeader(header, source.size, options), position = storage.allocate(metadata.width * metadata.height * 4);
    const steps = sctPixels(metadata);
    let next = steps.next(), offset = 0;
    while (!next.done) {
        if (next.value instanceof Uint8Array) {
            await storage.write(position + offset, next.value, { signal });
            offset += next.value.length;
            await defaultRuntime.yieldTurn(signal);
            signal.throwIfAborted();
            next = steps.next(new Uint8Array());
        } else {
            const bytes = await source.read(next.value.position, next.value.length, { signal });
            signal.throwIfAborted();
            next = steps.next(bytes);
        }
    }
    return { ...metadata, position };
}
