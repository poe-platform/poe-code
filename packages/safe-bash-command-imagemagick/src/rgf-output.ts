import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Bilevel conversion precedes encoding. RGF packs black=1, LSB-first per row. */
function* rgfChunks(image: Pick<RgbaImage, "width" | "height">): Generator<Uint8Array | number, void, Uint8Array> {
    const { width, height } = image;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 255 || height > 255) throw new Error("RGF dimensions must be between 1 and 255");
    yield Uint8Array.of(width, height);
    for (let y = 0; y < height; y++) {
        const rgba = yield y * width * 4;
        const row = new Uint8Array(Math.ceil(width / 8));
        for (let x = 0; x < width; x++) {
            if (rgba[x * 4]! < 128) row[x >>> 3]! |= 1 << (x & 7);
        }
        yield row;
    }
}

export function* encodeRgfImageSteps(image: RgbaImage): Generator<void, Uint8Array> {
    const steps = rgfChunks(image);
    let next = steps.next();
    // Validate the dimensions before allocating the buffered result.
    const output = new Uint8Array(2 + Math.ceil(image.width / 8) * image.height);
    let offset = 0;
    while (!next.done) {
        yield;
        if (typeof next.value === "number") next = steps.next(image.data.subarray(next.value, next.value + image.width * 4));
        else { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
    }
    return output;
}

export async function* encodeRgfFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    const steps = rgfChunks(image);
    let next = steps.next();
    // The header, source row and packed row can coexist.
    const release = storage.memoryBudget?.reserve(2 + image.width * 4 + Math.ceil(image.width / 8));
    try {
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (typeof next.value === "number") {
                const length = image.width * 4;
                const data = await storage.read(image.position + next.value, length, { signal });
                if (data.length !== length) throw new Error("Truncated RGF pixel storage");
                next = steps.next(data);
            } else { yield next.value; next = steps.next(); }
        }
    } finally { release?.(); }
}
