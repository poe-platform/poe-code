import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import { yieldTurn } from "safe-bash-contracts/yield";

function* isobrlChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha">, cellHeight: number): Generator<{ offset: number; length: number } | Uint8Array, void, Uint8Array> {
    const columns = Math.ceil(image.width / 2);
    const channels = image.hasAlpha ? 2 : 1, cacheChannels = channels + 1;
    for (let y = 0; y < image.height; y += cellHeight) {
        for (let column = 0; column < columns; column += 1024) {
            const count = Math.min(1024, columns - column), output = new Uint8Array(count);
            for (let row = 0; row < Math.min(cellHeight, image.height - y); row++) {
                // Native advances through gray[/alpha]/index cache pixels using the
                // color-channel count, then reads at the index-channel offset.
                const first = (row * image.width + column * 2) * channels + channels;
                const last = (row * image.width + Math.min(image.width - 1, (column + count) * 2 - 1)) * channels + channels;
                const start = Math.floor(first / cacheChannels);
                const length = (Math.floor(last / cacheChannels) - start + 1) * 4;
                const data = yield { offset: (y * image.width + start) * 4, length };
                for (let i = 0; i < count; i++) {
                    for (let dot = 0; dot < Math.min(2, image.width - (column + i) * 2); dot++) {
                        const quantum = first + (i * 2 + dot) * channels;
                        // Bilevel conversion makes alpha opaque, so it never sets a dot.
                        if (image.hasAlpha && quantum % cacheChannels === 1) continue;
                        const pixel = Math.floor(quantum / cacheChannels) - start;
                        const bit = row === 3 ? 6 + dot : row + dot * 3;
                        if (data[pixel * 4]! < 128) output[i] = output[i]! | (1 << bit);
                    }
                }
            }
            yield output;
        }
    }
}

export function encodeIsobrlImage(image: RgbaImage, cellHeight: number): Uint8Array {
    const steps = isobrlChunks(image, cellHeight);
    const output = new Uint8Array(Math.ceil(image.width / 2) * Math.ceil(image.height / cellHeight));
    let next = steps.next(), offset = 0;
    while (!next.done) {
        if (next.value instanceof Uint8Array) {
            output.set(next.value, offset);
            offset += next.value.length;
            next = steps.next();
        } else next = steps.next(image.data.subarray(next.value.offset, next.value.offset + next.value.length));
    }
    return output;
}

export async function* encodeIsobrlFromStorage(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal, cellHeight: number): AsyncGenerator<Uint8Array> {
    const steps = isobrlChunks(image, cellHeight);
    let next = steps.next();
    while (!next.done) {
        await yieldTurn(signal);
        signal.throwIfAborted();
        if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
        else {
            const bytes = await storage.read(image.position + next.value.offset, next.value.length, { signal });
            if (bytes.length !== next.value.length) throw new Error("Truncated ISOBRL pixel storage");
            next = steps.next(bytes);
        }
    }
}
