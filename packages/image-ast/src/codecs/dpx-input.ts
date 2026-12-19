import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";

export function isDpxBytes(bytes: Uint8Array): boolean {
    return bytes[0] === 83 && bytes[1] === 68 && bytes[2] === 80 && bytes[3] === 88
        || bytes[0] === 88 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 83;
}

export function readDpxHeader(bytes: Uint8Array, size = bytes.length) {
    if (!isDpxBytes(bytes) || bytes.length < 1664) throw new Error("Invalid DPX header");
    const little = bytes[0] === 88, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(772, little), height = view.getUint32(776, little);
    const orientation = view.getUint16(768, little), descriptor = bytes[800]!, depth = bytes[803]!;
    const packing = view.getUint16(804, little), channels = descriptor === 6 ? 1 : descriptor === 50 ? 3 : 4;
    if (!width || !height || !Number.isSafeInteger(width * height * 12)) throw new Error("Invalid DPX dimensions");
    if (view.getUint16(770, little) !== 1 || view.getUint32(780, little) !== 0 || orientation > 7
        || ![6, 50, 51, 52].includes(descriptor) || ![8, 10, 12, 16].includes(depth)
        || view.getUint16(806, little) !== 0 || (depth === 10 || depth === 12 ? packing !== 1 && packing !== 2 : packing !== 0)) {
        throw new Error("Unsupported DPX pixel layout");
    }
    const elementOffset = view.getUint32(808, little);
    const offset = elementOffset === 0 || elementOffset === 0xffffffff ? view.getUint32(4, little) : elementOffset;
    const padding = view.getUint32(812, little), rowBytes = depth === 10 ? Math.ceil(width * channels / 3) * 4 : width * channels * (depth === 8 ? 1 : 2);
    const stride = rowBytes + (padding === 0xffffffff ? 0 : padding);
    if (offset < 1664 || !Number.isSafeInteger(size) || !Number.isSafeInteger(stride * height) || size - offset < stride * height) throw new Error("Truncated DPX raster");
    const metadata: ImageMetadata = { format: "dpx", width, height, channels, hasAlpha: channels === 4,
        depth: depth === 8 ? "uchar" : "ushort", bitsPerSample: depth, space: channels === 1 ? "b-w" : "srgb",
        endian: little ? "lsb" : "msb", density: 72, size, orientation: [1, 2, 4, 3, 5, 6, 8, 7][orientation]! };
    return { metadata, little, descriptor, depth, packing, offset, stride };
}

function dpxPixels(bytes: Uint8Array, count: number, header: ReturnType<typeof readDpxHeader>) {
    const { metadata: { channels }, little, descriptor, depth, packing } = header;
    const data = new Uint8Array(count * 4), data16 = depth === 8 ? undefined : new Uint16Array(count * 4);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), maximum = 2 ** depth - 1;
    for (let pixel = 0; pixel < count; pixel++) for (let channel = 0; channel < 4; channel++) {
        const sample = pixel * channels + (channels === 1 ? 0 : descriptor === 52 ? 3 - channel : channel);
        let value = maximum;
        if (channel !== 3 || channels === 4) {
            if (depth === 8) value = bytes[sample]!;
            else if (depth === 10) value = (view.getUint32(Math.floor(sample / 3) * 4, little) >>> ((packing === 1 ? 22 : 20) - sample % 3 * 10)) & 1023;
            else value = view.getUint16(sample * 2, little) >>> (depth === 12 && packing === 1 ? 4 : 0) & maximum;
        }
        const index = pixel * 4 + channel;
        data[index] = Math.round(value * 255 / maximum);
        if (data16) data16[index] = Math.round(value * 65535 / maximum);
    }
    return { data, data16 };
}

// 768 pixels keep 10-bit words aligned for all admitted channel counts and bound
// scratch storage even for extremely wide images. Padding is skipped per row.
function* dpxSpans(header: ReturnType<typeof readDpxHeader>) {
    const { metadata: { width, height, channels }, depth, offset, stride } = header;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 768) {
        const count = Math.min(768, width - x);
        yield { pixel: y * width + x, count,
            offset: offset + y * stride + (depth === 10 ? x * channels / 3 * 4 : x * channels * (depth === 8 ? 1 : 2)),
            length: depth === 10 ? Math.ceil(count * channels / 3) * 4 : count * channels * (depth === 8 ? 1 : 2) };
    }
}

export function decodeDpxImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const header = readDpxHeader(bytes), { metadata, depth } = header;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const data = new Uint8Array(metadata.width * metadata.height * 4), data16 = depth === 8 ? undefined : new Uint16Array(data.length);
    for (const span of dpxSpans(header)) {
        const chunk = dpxPixels(bytes.subarray(span.offset, span.offset + span.length), span.count, header);
        data.set(chunk.data, span.pixel * 4);
        if (data16) data16.set(chunk.data16!, span.pixel * 4);
    }
    return { ...metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function readDpxFromSource(source: ImageByteSource, signal: AbortSignal) {
    signal.throwIfAborted();
    const bytes = await source.read(0, Math.min(1664, source.size), { signal });
    signal.throwIfAborted();
    return readDpxHeader(bytes, source.size);
}

export async function decodeDpxToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
    const header = await readDpxFromSource(source, signal), { metadata, depth } = header;
    checkLimitInputPixels(metadata.width, metadata.height, options);
    const length = metadata.width * metadata.height * 4, position = storage.allocate(length * (depth === 8 ? 1 : 3));
    const storedData16 = depth === 8 ? undefined : { position: position + length, length };
    for (const span of dpxSpans(header)) {
        await defaultRuntime.yieldTurn(signal);
        signal.throwIfAborted();
        const input = await source.read(span.offset, span.length, { signal });
        signal.throwIfAborted();
        if (input.length !== span.length) throw new Error("Truncated DPX raster");
        const chunk = dpxPixels(input, span.count, header);
        await storage.write(position + span.pixel * 4, chunk.data, { signal });
        signal.throwIfAborted();
        if (storedData16) {
            await storage.write(storedData16.position + span.pixel * 8, new Uint8Array(chunk.data16!.buffer), { signal });
            signal.throwIfAborted();
        }
    }
    return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
