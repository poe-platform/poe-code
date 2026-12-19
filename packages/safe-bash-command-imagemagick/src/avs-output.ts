import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";

/** AVS has big-endian dimensions followed by top-down, unassociated ARGB8. */
function* avsChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha">): Generator<Uint8Array | { offset: number; length: number }, void, Uint8Array> {
    const { width, height } = image;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 0xffffffff || height > 0xffffffff) throw new Error("AVS dimensions must fit unsigned 32-bit integers");
    const header = new Uint8Array(8), view = new DataView(header.buffer);
    view.setUint32(0, width); view.setUint32(4, height);
    yield header;
    for (let pixel = 0; pixel < width * height; pixel += 4096) {
        const count = Math.min(4096, width * height - pixel);
        const rgba = yield { offset: pixel * 4, length: count * 4 };
        const argb = new Uint8Array(count * 4);
        for (let i = 0; i < argb.length; i += 4) {
            argb[i] = image.hasAlpha ? rgba[i + 3]! : 255;
            argb[i + 1] = rgba[i]!;
            argb[i + 2] = rgba[i + 1]!;
            argb[i + 3] = rgba[i + 2]!;
        }
        yield argb;
    }
}

export function* encodeAvsImageSteps(image: RgbaImage): Generator<void, Uint8Array> {
    const steps = avsChunks(image);
    let next = steps.next();
    const output = new Uint8Array(8 + image.width * image.height * 4);
    let offset = 0;
    while (!next.done) {
        yield;
        if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
        else next = steps.next(image.data.subarray(next.value.offset, next.value.offset + next.value.length));
    }
    return output;
}

export async function* encodeAvsFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // The input span, reordered output span and header can coexist.
    const release = storage.memoryBudget?.reserve(2 * 16384 + 8);
    try {
        const steps = avsChunks(image);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { offset, length } = next.value;
                const data = await storage.read(image.position + offset, length, { signal });
                if (data.length !== length) throw new Error("Truncated AVS pixel storage");
                next = steps.next(data);
            }
        }
    } finally { release?.(); }
}
