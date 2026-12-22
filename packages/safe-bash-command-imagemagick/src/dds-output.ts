import type { RgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { OutputEncodeOptions, RawImage, StoredRawImage } from "./raw-output.js";

/** Numeric mip counts exclude the base and only apply to power-of-two images. */
export function ddsMipSizes(image: Pick<RgbaImage, "width" | "height">, value: string): { width: number; height: number }[] {
    const count = Number(value);
    if (!value.trim() || !Number.isSafeInteger(count) || count < 0) throw new Error("dds:mipmaps must be a non-negative integer");
    let { width, height } = image;
    const sizes = [{ width, height }];
    if (!Number.isInteger(Math.log2(width)) || !Number.isInteger(Math.log2(height))) return sizes;
    for (let level = 0; level < count && (width > 1 || height > 1); level++) {
        width = Math.max(1, width / 2); height = Math.max(1, height / 2);
        sizes.push({ width, height });
    }
    return sizes;
}

// One BC1/BC3 block. DXT1 discards alpha, as ImageMagick does for explicit DXT1.
function encodeBlock(pixels: Uint8Array, output: Uint8Array, offset: number, alpha: boolean): void {
    if (alpha) {
        let low = 255, high = 0;
        for (let i = 3; i < 64; i += 4) { low = Math.min(low, pixels[i]!); high = Math.max(high, pixels[i]!); }
        output[offset] = high; output[offset + 1] = low;
        const palette = [high, low];
        for (let i = 1; i < 7; i++) palette.push(Math.floor(((7 - i) * high + i * low) / 7));
        // 48 bits remain exact in a Number; bitwise operators would truncate them.
        let indices = 0;
        for (let i = 0; i < 16; i++) {
            let best = 0;
            for (let j = 1; j < 8; j++) if (Math.abs(pixels[i * 4 + 3]! - palette[j]!) < Math.abs(pixels[i * 4 + 3]! - palette[best]!)) best = j;
            indices += best * 2 ** (i * 3);
        }
        for (let i = 0; i < 6; i++) output[offset + 2 + i] = Math.floor(indices / 2 ** (i * 8)) & 255;
        offset += 8;
    }
    // Choose the most separated source colors; at most 120 RGB comparisons.
    let first = 0, second = 0, distance = -1;
    for (let i = 0; i < 16; i++) for (let j = i + 1; j < 16; j++) {
        let squared = 0;
        for (let c = 0; c < 3; c++) squared += (pixels[i * 4 + c]! - pixels[j * 4 + c]!) ** 2;
        if (squared > distance) { distance = squared; first = i; second = j; }
    }
    const packed = [first, second].map(i => (Math.round(pixels[i * 4]! * 31 / 255) << 11) | (Math.round(pixels[i * 4 + 1]! * 63 / 255) << 5) | Math.round(pixels[i * 4 + 2]! * 31 / 255));
    let high = Math.max(...packed), low = Math.min(...packed);
    // Keep BC1 in four-color mode, including solid black and white blocks.
    if (high === low) { if (high < 65535) high++; else low--; }
    const colors = [high, low].map(value => {
        const r = value >>> 11, g = (value >>> 5) & 63, b = value & 31;
        return [(r << 3) | (r >>> 2), (g << 2) | (g >>> 4), (b << 3) | (b >>> 2)];
    });
    colors.push(colors[0]!.map((value, c) => Math.floor((2 * value + colors[1]![c]!) / 3)));
    colors.push(colors[0]!.map((value, c) => Math.floor((value + 2 * colors[1]![c]!) / 3)));
    let indices = 0;
    for (let i = 0; i < 16; i++) {
        let best = 0, error = Infinity;
        for (let j = 0; j < 4; j++) {
            let squared = 0;
            for (let c = 0; c < 3; c++) squared += (pixels[i * 4 + c]! - colors[j]![c]!) ** 2;
            if (squared < error) { error = squared; best = j; }
        }
        indices |= best << (i * 2);
    }
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    view.setUint16(offset, high, true); view.setUint16(offset + 2, low, true);
    view.setUint32(offset + 4, indices, true);
}

function* ddsChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha">, options: OutputEncodeOptions, levels: number | undefined): Generator<Uint8Array | { pixel: number; count: number }, void, Uint8Array> {
    const { width, height } = image, compression = options.rawDefines?.["dds:compression"]?.toLowerCase();
    const blockBytes = compression === "dxt1" ? 8 : compression === "dxt5" ? 16 : 0;
    const size = blockBytes ? Math.ceil(width / 4) * Math.ceil(height / 4) * blockBytes : width * height * 4;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 0xffffffff || height > 0xffffffff || !Number.isSafeInteger(size) || size > 0xffffffff - 128) throw new Error("DDS dimensions exceed the 32-bit file size limit");
    if (levels !== undefined) {
        const header = new Uint8Array(128), view = new DataView(header.buffer);
        header.set([0x44, 0x44, 0x53, 0x20]);
        view.setUint32(4, 124, true);
        view.setUint32(8, (blockBytes ? 0x81007 : 0x100f) | (levels > 1 ? 0x20000 : 0), true); // linear size or pitch
        view.setUint32(12, height, true); view.setUint32(16, width, true);
        view.setUint32(20, blockBytes ? size : width * 4, true);
        view.setUint32(28, levels, true);
        view.setUint32(76, 32, true);
        if (blockBytes) {
            view.setUint32(80, 4, true); // FOURCC
            header.set([0x44, 0x58, 0x54, blockBytes === 8 ? 0x31 : 0x35], 84);
        } else {
            view.setUint32(80, image.hasAlpha ? 0x41 : 0x40, true);
            view.setUint32(88, 32, true);
            view.setUint32(92, 0xff, true); view.setUint32(96, 0xff00, true);
            view.setUint32(100, 0xff0000, true); view.setUint32(104, image.hasAlpha ? 0xff000000 : 0, true);
        }
        view.setUint32(108, levels > 1 ? 0x401008 : 0x1000, true); // texture, optional complex mip chain
        yield header;
    }
    if (!blockBytes) {
        for (let pixel = 0; pixel < width * height; pixel += 1024) yield yield { pixel, count: Math.min(1024, width * height - pixel) };
        return;
    }
    const pixels = new Uint8Array(64);
    // Read at most 128 columns of four rows, independent of the image dimensions.
    for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 128) {
        const count = Math.min(128, width - x), rows = Math.min(4, height - y);
        const tile = new Uint8Array(count * rows * 4);
        for (let row = 0; row < rows; row++) tile.set(yield { pixel: (y + row) * width + x, count }, row * count * 4);
        const output = new Uint8Array(Math.ceil(count / 4) * blockBytes);
        for (let block = 0; block < count; block += 4) {
            for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
                const source = (Math.min(row, rows - 1) * count + Math.min(block + col, count - 1)) * 4;
                pixels.set(tile.subarray(source, source + 4), (row * 4 + col) * 4);
                if (!image.hasAlpha) pixels[(row * 4 + col) * 4 + 3] = 255;
            }
            encodeBlock(pixels, output, block / 4 * blockBytes, blockBytes === 16);
        }
        yield output;
    }
}

export function* encodeDdsImageSteps(image: RawImage, options: OutputEncodeOptions): Generator<void, Uint8Array, void> {
    const frames = image.rawFrames ?? [image], compression = options.rawDefines?.["dds:compression"]?.toLowerCase();
    const blockBytes = compression === "dxt1" ? 8 : compression === "dxt5" ? 16 : 0;
    const size = 128 + frames.reduce((sum, frame) => sum + (blockBytes ? Math.ceil(frame.width / 4) * Math.ceil(frame.height / 4) * blockBytes : frame.width * frame.height * 4), 0);
    if (!Number.isSafeInteger(size) || size > 0xffffffff) throw new Error("DDS dimensions exceed the 32-bit file size limit");
    const output = new Uint8Array(size);
    let offset = 0;
    for (const [level, frame] of frames.entries()) {
        const steps = ddsChunks(frame, options, level === 0 ? image.rawFrames?.length ?? 0 : undefined);
        let next = steps.next();
        while (!next.done) {
            yield;
            if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
            else {
                const { pixel, count } = next.value;
                next = steps.next(frame.data.subarray(pixel * 4, (pixel + count) * 4));
            }
        }
    }
    return output;
}

export async function* encodeDdsFromStorage(image: StoredRawImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, options: OutputEncodeOptions): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Header, tile, read, output and block scratch; also covers 4096-byte raw reads.
    const release = storage.memoryBudget?.reserve(8192);
    try {
        for (let level = 0; level < (image.rawFrames?.length ?? 1); level++) {
            const frame = image.rawFrames ? await image.rawFrames.at(level) : image;
            const steps = ddsChunks(frame, options, level === 0 ? image.rawFrames?.length ?? 0 : undefined);
            let next = steps.next();
            while (!next.done) {
                await yieldTurn(signal);
                if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
                else {
                    const { pixel, count } = next.value;
                    const bytes = await storage.read(frame.position + pixel * 4, count * 4, { signal });
                    if (bytes.length !== count * 4) throw new Error("Truncated DDS pixel storage");
                    next = steps.next(bytes);
                }
            }
        }
    } finally { release?.(); }
}
