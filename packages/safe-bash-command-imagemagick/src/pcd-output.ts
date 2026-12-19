import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import { resizePixelSteps } from "./resize-kernel.js";
import { convertHuePixels } from "./colorspace-hue.js";
import { magickInput } from "./stored-stack.js";
import type { MagickResourceLimits } from "./resource-limits.js";
import type { MagickFormatContext } from "./stored-stack.js";

// Photo CD always writes Base/16, Base/4 and Base, plus four header sectors
// and one padding sector per level, independent of the input dimensions.
const outputSize = 788480;
const workspaceSize = 3 * 768 * 512 * 4 + 384 * 256 * 4 + 128 * 1024;
type Read = { position: number; length: number };
type Steps<T> = Generator<Read | Uint8Array | undefined, T, Uint8Array | undefined>;

function* resize(image: Pick<RgbaImage, "width" | "height" | "hasAlpha"> & { data?: Uint8Array }, width: number, height: number, kernel: "linear" | "lanczos3", memoryBudget?: CommandContext["memoryBudget"]): Steps<Uint8Array> {
    const data = new Uint8Array(width * height * 4);
    const steps = resizePixelSteps(image, width, height, false, false, kernel, false, undefined, false, false, undefined, undefined, memoryBudget);
    try {
        let next = steps.next();
        while (!next.done) {
            const request = next.value;
            if (request?.kind === "read") {
                next = steps.next(image.data ? image.data.subarray(request.position, request.position + request.length) : yield { position: request.position, length: request.length });
            } else {
                if (request?.kind === "write" && !request.evaluate && !request.hue) data.set(request.data, request.position);
                else yield;
                next = steps.next();
            }
        }
        return data;
    } finally { steps.return(); }
}

function* pcdChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha">, memoryBudget?: CommandContext["memoryBudget"]): Steps<void> {
    const portrait = image.width < image.height;
    const width = portrait ? image.height : image.width, height = portrait ? image.width : image.height;
    const scale = Math.min(1, 768 / width, 512 / height);
    const even = (value: number) => Math.max(1, Math.round(value) - Math.round(value) % 2);
    const fittedWidth = even(width * scale), fittedHeight = even(height * scale);
    const fitted = yield* resize(image, portrait ? fittedHeight : fittedWidth, portrait ? fittedWidth : fittedHeight, "linear", memoryBudget);
    const canvas = new Uint8Array(768 * 512 * 4);
    const border = (image as { [magickInput]?: MagickFormatContext })[magickInput]?.borderColor ?? { r: 223, g: 223, b: 223, a: 255 };
    const left = Math.ceil((768 - fittedWidth) / 2), top = Math.ceil((512 - fittedHeight) / 2);
    for (let y = 0; y < 512; y++) {
        yield;
        for (let x = 0; x < 768; x++) {
            const target = (y * 768 + x) * 4, sx = x - left, sy = y - top;
            if (sx >= 0 && sy >= 0 && sx < fittedWidth && sy < fittedHeight) {
                const source = portrait ? ((fittedWidth - 1 - sx) * fittedHeight + sy) * 4 : (sy * fittedWidth + sx) * 4;
                const alpha = image.hasAlpha ? fitted[source + 3]! / 255 : 1;
                canvas[target] = Math.round(fitted[source]! * alpha + border.r * (1 - alpha));
                canvas[target + 1] = Math.round(fitted[source + 1]! * alpha + border.g * (1 - alpha));
                canvas[target + 2] = Math.round(fitted[source + 2]! * alpha + border.b * (1 - alpha));
            } else { canvas[target] = border.r; canvas[target + 1] = border.g; canvas[target + 2] = border.b; }
            canvas[target + 3] = 255;
        }
    }
    const header = new Uint8Array(8192);
    header.fill(255, 0, 32); header.fill(14, 32, 36); header.fill(1, 44, 48);
    header.fill(5, 48, 52); header.fill(10, 60, 64); header.fill(1, 100, 104);
    header.set(new TextEncoder().encode("PCD_IPI"), 2048); header[2055] = 6;
    header[0xe02] = portrait ? 1 : 0;
    yield header;
    for (const [tileWidth, tileHeight] of [[192, 128], [384, 256], [768, 512]] as const) {
        const tile = yield* resize({ width: 768, height: 512, hasAlpha: false, data: canvas }, tileWidth, tileHeight, "lanczos3", memoryBudget);
        for (let y = 0; y < tileHeight; y++) {
            const start = y * tileWidth * 4;
            const conversion = convertHuePixels({ width: tileWidth, height: 1, hasAlpha: false, data: tile.subarray(start, start + tileWidth * 4), format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72 }, "YCC");
            let next = conversion.next();
            while (!next.done) { yield; next = conversion.next(); }
            tile.set(next.value.data, start);
        }
        const chroma = yield* resize({ width: tileWidth, height: tileHeight, hasAlpha: false, data: tile }, tileWidth / 2, tileHeight / 2, "linear", memoryBudget);
        for (let y = 0; y < tileHeight; y += 2) {
            const block = new Uint8Array(tileWidth * 3);
            for (let x = 0; x < tileWidth * 2; x++) block[x] = tile[(y * tileWidth + x) * 4]!;
            for (let x = 0; x < tileWidth / 2; x++) {
                const source = (y / 2 * tileWidth / 2 + x) * 4;
                block[tileWidth * 2 + x] = chroma[source + 1]!;
                block[tileWidth * 5 / 2 + x] = chroma[source + 2]!;
            }
            yield block;
        }
        yield new Uint8Array(2048);
    }
}

export function* encodePcdImageSteps(image: RgbaImage): Generator<void, Uint8Array, void> {
    const output = new Uint8Array(outputSize), steps = pcdChunks(image);
    let offset = 0;
    try {
        let next = steps.next();
        while (!next.done) {
            yield;
            if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
            else if (next.value) next = steps.next(image.data.subarray(next.value.position, next.value.position + next.value.length));
            else next = steps.next();
        }
        return output;
    } finally { steps.return(); }
}

export async function* encodePcdFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { memoryBudget?: CommandContext["memoryBudget"]; resources?: MagickResourceLimits }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    storage.resources?.check([{ width: 768, height: 512 }], true);
    // Admit every fixed-size plane before expanding even a one-pixel source.
    // Resize filter caches and contributions reserve their own workspace.
    const release = storage.memoryBudget?.reserve(workspaceSize);
    const steps = pcdChunks(image, storage.memoryBudget);
    try {
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else if (next.value) {
                const { position, length } = next.value;
                const bytes = await storage.read(image.position + position, length, { signal });
                if (bytes.length !== length) throw new Error("Truncated Photo CD source pixels");
                next = steps.next(bytes);
            } else next = steps.next();
        }
    } finally { try { steps.return(); } finally { release?.(); } }
}
