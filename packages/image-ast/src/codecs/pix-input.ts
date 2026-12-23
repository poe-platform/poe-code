import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function readPixMetadata(bytes: Uint8Array, size = bytes.length, options?: SharpInputOptions): ImageMetadata {
    options?.signal?.throwIfAborted();
    if ((options?.page ?? 0) !== 0) throw new Error("PIX page out of range");
    if (bytes.length < 10) throw new Error("Truncated PIX header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(0), height = view.getUint16(2);
    if (!width || !height) throw new Error("Invalid PIX dimensions");
    if (view.getUint16(8) !== 24) throw new Error("Unsupported PIX depth");
    if (size < 10 + Math.ceil(width * height / 255) * 4) throw new Error("Truncated PIX packets");
    return { format: "pix", width, height, channels: 3, depth: "uchar", bitsPerSample: 8, space: "srgb", hasAlpha: false, density: 72, size };
}

// Packets span rows. Both runners share the same RLE parser and bounded chunks.
function* pixSteps(size: number, pixels: number): Generator<{ position: number; length: number } | { position: number; data: Uint8Array }, void, Uint8Array> {
    const output = new Uint8Array(Math.min(1024, pixels) * 4);
    let input: Uint8Array = new Uint8Array();
    let cursor = 0, position = 10, written = 0, used = 0;
    while (written < pixels) {
        if (cursor === input.length) {
            if (position + 4 > size) throw new Error("Truncated PIX packet");
            const length = Math.min(4096, size - position);
            input = yield { position, length };
            if (input.length !== length) throw new Error("Truncated PIX packets");
            cursor = 0; position += length;
        }
        if (cursor + 4 > input.length) throw new Error("Truncated PIX packet");
        const count = input[cursor]!, blue = input[cursor + 1]!, green = input[cursor + 2]!, red = input[cursor + 3]!;
        cursor += 4;
        if (!count || count > pixels - written) throw new Error("Invalid PIX run length");
        for (let i = 0; i < count; i++) {
            output[used++] = red; output[used++] = green; output[used++] = blue; output[used++] = 255;
            written++;
            if (used === output.length || written === pixels) {
                yield { position: written * 4 - used, data: output.subarray(0, used) };
                used = 0;
            }
        }
    }
}

export function decodePixImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = readPixMetadata(bytes, bytes.length, options), { width, height } = metadata;
    checkLimitInputPixels(width, height, options);
    const data = new Uint8Array(width * height * 4), steps = pixSteps(bytes.length, width * height);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        if ("data" in next.value) {
            data.set(next.value.data, next.value.position);
            next = steps.next(new Uint8Array());
        } else next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
    }
    return { ...metadata, data };
}

export async function decodePixToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    signal.throwIfAborted();
    const header = await source.read(0, Math.min(10, source.size), { signal });
    signal.throwIfAborted();
    const metadata = readPixMetadata(header, source.size, options), { width, height } = metadata;
    checkLimitInputPixels(width, height, options);
    const position = storage.allocate(width * height * 4), steps = pixSteps(source.size, width * height);
    let next = steps.next();
    while (!next.done) {
        await defaultRuntime.yieldTurn(signal);
        signal.throwIfAborted();
        if ("data" in next.value) {
            await storage.write(position + next.value.position, next.value.data, { signal });
            signal.throwIfAborted();
            next = steps.next(new Uint8Array());
        } else {
            const bytes = await source.read(next.value.position, next.value.length, { signal });
            signal.throwIfAborted();
            next = steps.next(new Uint8Array(bytes));
        }
    }
    return { ...metadata, position };
}
