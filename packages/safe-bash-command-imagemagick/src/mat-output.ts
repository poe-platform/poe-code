import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";

function matHeader(image: Pick<RgbaImage, "width" | "height">, gray: boolean): Uint8Array {
    const { width, height } = image, size = width * height * (gray ? 1 : 3);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 0x7fffffff || height > 0x7fffffff || !Number.isSafeInteger(size) || size + 64 > 0xffffffff) throw new Error("MAT dimensions exceed the 32-bit array size limit");
    const header = new Uint8Array(gray ? 184 : 192), view = new DataView(header.buffer);
    header.fill(32, 0, 116);
    header.set(new TextEncoder().encode("MATLAB 5.0 MAT-file, Platform: JavaScript"));
    view.setUint16(124, 0x100, true);
    header.set([73, 77], 126);
    // miMATRIX, array flags (mxDOUBLE, as in ImageMagick), dimensions.
    const words = [14, Math.ceil(size / 8) * 8 + (gray ? 48 : 56), 6, 8, 6, 0, 5, gray ? 8 : 12, height, width];
    if (!gray) words.push(3, 0);
    // Small miINT8 array name "M", then miUINT8 real samples.
    words.push(0x10001, 77, 2, size);
    words.forEach((word, i) => view.setUint32(128 + i * 4, word, true));
    return header;
}

// Transpose 64x64 tiles into planar column-major samples. Alpha is not stored.
// Reads and writes stay bounded; retained output uses caller-owned scratch storage.
function* matPixels(image: Pick<RgbaImage, "width" | "height">): Generator<{ offset: number; length: number } | { offset: number; data: Uint8Array }, boolean, Uint8Array> {
    const { width, height } = image, plane = width * height;
    const tile = new Uint8Array(64 * 64 * 4), column = new Uint8Array(64);
    let gray = true;
    for (let y = 0; y < height; y += 64) for (let x = 0; x < width; x += 64) {
        const rows = Math.min(64, height - y), cols = Math.min(64, width - x);
        for (let row = 0; row < rows; row++) {
            const rgba = yield { offset: ((y + row) * width + x) * 4, length: cols * 4 };
            tile.set(rgba, row * 256);
            for (let pixel = 0; pixel < rgba.length; pixel += 4) if (rgba[pixel] !== rgba[pixel + 1] || rgba[pixel] !== rgba[pixel + 2]) gray = false;
        }
        for (let channel = 0; channel < 3; channel++) for (let col = 0; col < cols; col++) {
            for (let row = 0; row < rows; row++) column[row] = tile[row * 256 + col * 4 + channel]!;
            yield { offset: channel * plane + (x + col) * height + y, data: column.subarray(0, rows) };
        }
    }
    return gray;
}

export function* encodeMatImageSteps(image: RgbaImage): Generator<void, Uint8Array> {
    const maxHeader = matHeader(image, false), plane = image.width * image.height;
    const output = new Uint8Array(maxHeader.length + Math.ceil(plane * 3 / 8) * 8);
    const steps = matPixels(image);
    let next = steps.next();
    while (!next.done) {
        yield;
        if ("data" in next.value) { output.set(next.value.data, 192 + next.value.offset); next = steps.next(); }
        else next = steps.next(image.data.subarray(next.value.offset, next.value.offset + next.value.length));
    }
    const header = next.value ? matHeader(image, true) : maxHeader;
    const start = 192 - header.length, end = 192 + Math.ceil(plane * (next.value ? 1 : 3) / 8) * 8;
    output.set(header, start);
    output.fill(0, 192 + plane * (next.value ? 1 : 3), end);
    return output.subarray(start, end);
}

export async function* encodeMatFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Tile, borrowed input row, output column, both headers and output read coexist.
    const release = storage.memoryBudget?.reserve(64 * 64 * 4 + 256 + 64 + 384 + 16384);
    try {
        const maxHeader = matHeader(image, false), plane = image.width * image.height;
        const position = storage.allocate(plane * 3), steps = matPixels(image);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if ("data" in next.value) {
                await storage.write(position + next.value.offset, next.value.data, { signal });
                next = steps.next();
            } else {
                const { offset, length } = next.value;
                const bytes = await storage.read(image.position + offset, length, { signal });
                if (bytes.length !== length) throw new Error("Truncated MAT pixel storage");
                next = steps.next(bytes);
            }
        }
        yield next.value ? matHeader(image, true) : maxHeader;
        const size = plane * (next.value ? 1 : 3);
        for (let offset = 0; offset < size; offset += 16384) {
            await yieldTurn(signal);
            const length = Math.min(16384, size - offset), bytes = await storage.read(position + offset, length, { signal });
            if (bytes.length !== length) throw new Error("Truncated MAT array storage");
            yield bytes;
        }
        if (size % 8) yield new Uint8Array(8 - size % 8);
    } finally { release?.(); }
}
