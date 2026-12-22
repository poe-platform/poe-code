import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import type { RawImage } from "./raw-output.js";
import { yieldTurn } from "safe-bash-contracts/yield";

function sgiPackets(samples: Uint8Array | Uint16Array): Uint8Array | Uint16Array {
    const output = samples instanceof Uint16Array ? new Uint16Array(samples.length * 2) : new Uint8Array(samples.length * 2);
    let offset = 0, x = 0;
    while (x < samples.length) {
        let end = x + 1;
        while (end < samples.length && end - x < 127 && samples[end] === samples[x]) end++;
        if (end - x >= 3) {
            output[offset++] = end - x;
            output[offset++] = samples[x]!;
            x = end;
        } else {
            const start = x++;
            while (x < samples.length && x - start < 127) {
                if (samples[x] === samples[x + 1] && samples[x] === samples[x + 2]) break;
                x++;
            }
            output[offset++] = 128 | (x - start);
            output.set(samples.subarray(start, x), offset);
            offset += x - start;
        }
    }
    return output.subarray(0, offset);
}

/** Bottom-up channel planes; RLE counts row sizes before streaming their packets. */
function* sgiChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha" | "depth" | "bitsPerSample">, depth: number | undefined, rle: boolean): Generator<Uint8Array | { offset: number; length: number }, void, Uint8Array | Uint16Array> {
    const { width, height } = image;
    const sampleBytes = (depth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8)) <= 8 ? 1 : 2;
    const maximum = sampleBytes === 1 ? 255 : 65535;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 65535 || height > 65535) throw new Error("SGI dimensions must be between 1 and 65535");
    let channels = image.hasAlpha ? 4 : 1;
    if (!image.hasAlpha) {
        scan: for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 4096) {
            const pixels = yield { offset: (y * width + x) * 4, length: Math.min(4096, width - x) * 4 };
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] !== pixels[i + 1] || pixels[i] !== pixels[i + 2]) { channels = 3; break scan; }
            }
        }
    }
    const header = new Uint8Array(512), view = new DataView(header.buffer);
    view.setUint16(0, 474);
    header[2] = rle ? 1 : 0;
    header[3] = sampleBytes;
    view.setUint16(4, channels === 1 ? 2 : 3);
    view.setUint16(6, width);
    view.setUint16(8, height);
    view.setUint16(10, channels);
    view.setUint32(16, maximum);
    yield header;
    const rows = height * channels, tables = new Uint8Array(rle ? rows * 8 : 0), table = new DataView(tables.buffer);
    let offset = 512 + tables.length;
    for (let pass = rle ? 0 : 1; pass < 2; pass++) {
        if (rle && pass === 1) for (let start = 0; start < tables.length; start += 16384) yield tables.subarray(start, start + 16384);
        for (let channel = 0; channel < channels; channel++) {
            for (let y = height - 1; y >= 0; y--) {
                let size = 0;
                for (let x = 0; x < width; x += 4096) {
                    const count = Math.min(4096, width - x);
                    const pixels = yield { offset: (y * width + x) * 4, length: count * 4 };
                    const samples = sampleBytes === 1 ? new Uint8Array(count) : new Uint16Array(count);
                    const scale = pixels instanceof Uint16Array ? 65535 : 255;
                    for (let i = 0; i < count; i++) samples[i] = Math.round(pixels[i * 4 + channel]! * maximum / scale);
                    const packets = rle ? sgiPackets(samples) : samples;
                    const bytes = packets instanceof Uint16Array ? new Uint8Array(packets.byteLength) : packets;
                    if (packets instanceof Uint16Array) {
                        const output = new DataView(bytes.buffer);
                        for (let i = 0; i < packets.length; i++) output.setUint16(i * 2, packets[i]!);
                    }
                    size += bytes.length;
                    if (pass === 1) yield bytes;
                }
                if (rle) {
                    size += sampleBytes;
                    if (pass === 0) {
                        if (offset + size > 0xffffffff) throw new Error("SGI RLE output exceeds 32-bit row offsets");
                        const row = channel * height + height - 1 - y;
                        table.setUint32(row * 4, offset);
                        table.setUint32((rows + row) * 4, size);
                        offset += size;
                    } else yield new Uint8Array(sampleBytes);
                }
            }
        }
    }
}

export function* encodeSgiImageSteps(image: RawImage, depth?: number, rle = false): Generator<void, Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (const frame of image.rawFrames ?? [image]) {
        const steps = sgiChunks(frame, depth, rle), samples = frame.data16 ?? frame.data;
        let next = steps.next();
        while (!next.done) {
            yield;
            if (next.value instanceof Uint8Array) { chunks.push(next.value); size += next.value.length; next = steps.next(); }
            else next = steps.next(samples.subarray(next.value.offset, next.value.offset + next.value.length));
        }
    }
    const output = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { yield; output.set(chunk, offset); offset += chunk.length; }
    return output;
}

export async function* encodeSgiFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, depth?: number, rle = false): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Header, row tables, RGBA16 read/alignment copy and encoded channel packets.
    const release = storage.memoryBudget?.reserve(512 + (rle ? image.height * (image.hasAlpha ? 4 : 3) * 8 : 0) + 2 * 32768 + 3 * 16384);
    try {
        const steps = sgiChunks(image, depth, rle);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { offset, length } = next.value, wide = image.storedData16;
                const sampleBytes = wide ? 2 : 1;
                const data = await storage.read((wide?.position ?? image.position) + offset * sampleBytes, length * sampleBytes, { signal });
                if (data.length !== length * sampleBytes) throw new Error("Truncated SGI pixel storage");
                next = steps.next(wide ? new Uint16Array(new Uint8Array(data).buffer) : data);
            }
        }
    } finally { release?.(); }
}
