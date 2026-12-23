import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import { defaultRuntime } from "@poe-code/compression";
import { decodeJpegImage } from "./jpeg.js";
import { decodeJpegToStorage } from "./jpeg-input-storage.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

type Step = { position: number; length: number; bytes?: Uint8Array };
type Layout = { start: number; length: number; metadata: ImageMetadata };

export function isSfwBytes(bytes: Uint8Array): boolean {
    return new TextDecoder().decode(bytes.subarray(0, 5)) === "SFW94";
}

// The same parser drives buffered and retained input. Only segment markers are
// translated: table payloads and escaped entropy bytes retain their exact values.
function* sfwLayout(size: number, options?: SharpInputOptions): Generator<Step, Layout, Uint8Array> {
    function* read(position: number, length: number): Generator<Step, Uint8Array, Uint8Array> {
        if (position + length > size) throw new Error("Truncated SFW input");
        const bytes = yield { position, length };
        if (bytes.length !== length) throw new Error("Truncated SFW input");
        return bytes;
    }
    function* find(start: number, marker: readonly number[]): Generator<Step, number, Uint8Array> {
        for (let position = start; position + marker.length <= size; position += 4097 - marker.length) {
            const bytes = yield* read(position, Math.min(4096, size - position));
            for (let i = 0; i + marker.length <= bytes.length; i++) {
                if (marker.every((value, index) => bytes[i + index] === value)) return position + i;
            }
        }
        throw new Error("Missing SFW JPEG marker");
    }
    const header = yield* read(0, 6);
    if (!isSfwBytes(header) || header[5] !== 65) throw new Error("Unsupported SFW header");
    if (options?.page !== undefined && options.page !== 0) throw new Error("SFW page out of range");
    const start = yield* find(6, [255, 200, 255, 208]);
    yield { position: start + 1, length: 1, bytes: Uint8Array.of(216) };
    let width = 0, height = 0, channels: 1 | 3 = 1;
    for (let position = start + 2; ; ) {
        const segment = yield* read(position, 4), marker = segment[1]!;
        const length = segment[2]! * 256 + segment[3]!;
        if (segment[0] !== 255 || length < 2 || position + 2 + length > size) throw new Error("Invalid SFW JPEG segment");
        const translated = ({ 0xd0: 0xe0, 0xcb: 0xdb, 0xa0: 0xc0, 0xa4: 0xc4, 0xca: 0xda } as Record<number, number>)[marker];
        if (translated === undefined) throw new Error("Unsupported SFW JPEG marker");
        yield { position: position + 1, length: 1, bytes: Uint8Array.of(translated) };
        if (position === start + 2) {
            if (marker !== 0xd0 || length < 16) throw new Error("Invalid SFW JFIF header");
            yield { position: position + 4, length: 7, bytes: Uint8Array.of(74, 70, 73, 70, 0, 1, 0) };
        }
        if (marker === 0xa0) {
            if (width || length < 8) throw new Error("Invalid SFW frame");
            const frame = yield* read(position + 4, 6);
            width = frame[3]! * 256 + frame[4]!; height = frame[1]! * 256 + frame[2]!;
            if (frame[0] !== 8 || !width || !height || (frame[5] !== 1 && frame[5] !== 3) || length !== 8 + frame[5] * 3) throw new Error("Unsupported SFW frame");
            channels = frame[5];
            checkLimitInputPixels(width, height, options);
        }
        position += length + 2;
        if (marker === 0xca) {
            if (!width) throw new Error("Missing SFW frame");
            const end = yield* find(position, [255, 201]);
            yield { position: end + 1, length: 1, bytes: Uint8Array.of(217) };
            return { start, length: end + 2 - start, metadata: { format: "sfw", width, height, channels, space: channels === 1 ? "b-w" : "srgb", depth: "uchar", density: 72, hasAlpha: false, isProgressive: false, size } };
        }
    }
}

export function readSfwHeader(bytes: Uint8Array, options?: SharpInputOptions, jpeg?: Uint8Array, start = 0): Layout {
    const steps = sfwLayout(bytes.length, options);
    let next = steps.next();
    while (!next.done) {
        options?.signal?.throwIfAborted();
        const step = next.value;
        if (step.bytes) jpeg?.set(step.bytes, step.position - start);
        next = steps.next(step.bytes ?? bytes.subarray(step.position, step.position + step.length));
    }
    return next.value;
}

export async function readSfwFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions, output?: { storage: ImageByteStorage; position: number; start: number }): Promise<Layout> {
    const reader = new SourceBytes(source, signal, "SFW"), steps = sfwLayout(source.size, options);
    let next = steps.next(), work = 0;
    while (!next.done) {
        signal.throwIfAborted();
        if (++work % 64 === 0) await defaultRuntime.yieldTurn(signal);
        const step = next.value;
        if (step.bytes && output) await output.storage.write(output.position + step.position - output.start, step.bytes, { signal });
        next = steps.next(step.bytes ?? await reader.read(step.position, step.length));
    }
    signal.throwIfAborted();
    return next.value;
}

export function decodeSfwImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const layout = readSfwHeader(bytes, options), jpeg = new Uint8Array(bytes.subarray(layout.start, layout.start + layout.length));
    readSfwHeader(bytes, options, jpeg, layout.start);
    const { jpegSource: ignoredSource, ...image } = decodeJpegImage(jpeg, options), stride = image.width * 4;
    for (let y = 0; y < Math.floor(image.height / 2); y++) {
        options?.signal?.throwIfAborted();
        for (let x = 0; x < stride; x++) {
            const top = y * stride + x, bottom = (image.height - 1 - y) * stride + x, value = image.data[top]!;
            image.data[top] = image.data[bottom]!; image.data[bottom] = value;
        }
    }
    return { ...image, format: "sfw" };
}

export async function decodeSfwToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const layout = await readSfwFromSource(source, signal, options), position = storage.allocate(layout.length);
    if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(position + layout.length)) throw new Error("Invalid SFW backing allocation");
    const reader = new SourceBytes(source, signal, "SFW");
    for (let offset = 0; offset < layout.length; offset += 4096) {
        if (offset % 65536 === 0) await defaultRuntime.yieldTurn(signal);
        await storage.write(position + offset, await reader.read(layout.start + offset, Math.min(4096, layout.length - offset)), { signal });
    }
    await readSfwFromSource(source, signal, options, { storage, position, start: layout.start });
    const { storedJpegSource: ignoredSource, ...image } = await decodeJpegToStorage({ size: layout.length, read: (offset, length, readOptions) => storage.read(position + offset, length, readOptions) }, storage, signal, options);
    const stride = image.width * 4;
    for (let y = 0; y < Math.floor(image.height / 2); y++) for (let x = 0; x < stride; x += 4096) {
        signal.throwIfAborted();
        if (x === 0) await defaultRuntime.yieldTurn(signal);
        const length = Math.min(4096, stride - x), top = image.position + y * stride + x, bottom = image.position + (image.height - 1 - y) * stride + x;
        const first = new Uint8Array(await storage.read(top, length, { signal })), last = await storage.read(bottom, length, { signal });
        signal.throwIfAborted();
        if (first.length !== length || last.length !== length) throw new Error("Truncated SFW pixel backing");
        await storage.write(top, last, { signal }); await storage.write(bottom, first, { signal });
    }
    signal.throwIfAborted();
    return { ...image, format: "sfw" };
}
