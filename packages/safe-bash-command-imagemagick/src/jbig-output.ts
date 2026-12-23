import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import { createJbigArithmeticEncoder } from "./jbig-arithmetic.js";

/** One plane, no resolution reduction or prediction; two-line T.82 template.
 * Row stripes bound delayed arithmetic output while preserving probability and
 * previous-row contexts across SDNORM. Bilevel conversion precedes this writer. */
function* jbigChunks(image: Pick<RgbaImage, "width" | "height">): Generator<number | Uint8Array, void, Uint8Array> {
    const { width, height } = image;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 0xffffffff || height > 0xffffffff) throw new Error("Invalid JBIG dimensions");
    const header = new Uint8Array(20), view = new DataView(header.buffer);
    header[2] = 1;
    view.setUint32(4, width); view.setUint32(8, height); view.setUint32(12, 1);
    header[19] = 0x40;
    yield header;
    const stride = Math.ceil(width / 8), stats = new Uint8Array(1024);
    let previous = new Uint8Array(stride), row = new Uint8Array(stride);
    // A decision renormalizes at most 15 bits, with at most one stuffing byte
    // per encoded byte. Include termination and the SDNORM marker.
    const output = new Uint8Array(width * 4 + 16);
    let size = 0;
    const encoder = createJbigArithmeticEncoder(byte => { output[size++] = byte; });
    for (let y = 0; y < height; y++) {
        let left = 0;
        row.fill(0);
        for (let start = 0; start < width; start += 1024) {
            const rgba = yield (y * width + start) * 4;
            const count = Math.min(1024, width - start);
            for (let i = 0; i < count; i++) {
                const x = start + i;
                let context = left;
                // Previous row x+2..x-3 occupies template bits 4..9.
                for (let offset = -3; offset <= 2; offset++) {
                    const column = x + offset;
                    if (column >= 0 && column < width) context |= ((previous[column >>> 3]! >>> (7 - (column & 7))) & 1) << (6 - offset);
                }
                const black = rgba[i * 4]! < 128 ? 1 : 0;
                encoder.bit(stats, context, black);
                row[x >>> 3]! |= black << (7 - (x & 7));
                left = ((left << 1) | black) & 15;
            }
        }
        encoder.finish();
        output[size++] = 255; output[size++] = 2;
        for (let start = 0; start < size; start += 4096) yield output.slice(start, Math.min(start + 4096, size));
        size = 0;
        encoder.reset();
        [previous, row] = [row, previous];
    }
}

export function* encodeJbigImageSteps(image: RgbaImage): Generator<void, Uint8Array> {
    const steps = jbigChunks(image), chunks: Uint8Array[] = [];
    let next = steps.next(), size = 0;
    while (!next.done) {
        yield;
        if (typeof next.value === "number") next = steps.next(image.data.subarray(next.value, next.value + Math.min(1024, image.width - next.value / 4 % image.width) * 4));
        else { chunks.push(next.value); size += next.value.length; next = steps.next(); }
    }
    const output = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { yield; output.set(chunk, offset); offset += chunk.length; }
    return output;
}

export async function* encodeJbigFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    const steps = jbigChunks(image);
    let next = steps.next();
    // Arithmetic output, two packed rows, context states, input/output chunks.
    const release = storage.memoryBudget?.reserve(image.width * 4 + 16 + 2 * Math.ceil(image.width / 8) + 1024 + 8192 + 20);
    try {
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (typeof next.value === "number") {
                const length = Math.min(1024, image.width - next.value / 4 % image.width) * 4;
                const data = await storage.read(image.position + next.value, length, { signal });
                if (data.length !== length) throw new Error("Truncated JBIG pixel storage");
                next = steps.next(data);
            } else { yield next.value; next = steps.next(); }
        }
    } finally { release?.(); }
}
