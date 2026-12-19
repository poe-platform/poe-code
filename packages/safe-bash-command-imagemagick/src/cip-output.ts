import { getImageProperty, type RgbaImage, type StoredRgbaImage, type ImageByteStorage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { OutputEncodeOptions } from "./raw-output.js";

function* cipChunks(image: Pick<RgbaImage, "width" | "height" | "properties" | "virtualCanvas">, options: OutputEncodeOptions): Generator<Uint8Array | { pixel: number; count: number }, void, Uint8Array | Uint16Array> {
    const { width, height } = image;
    const filename = options.outputFilename ?? "-", basename = filename.slice(filename.lastIndexOf("/") + 1);
    const title = (getImageProperty(image.properties, "label") ?? (basename.includes(".") ? basename.slice(0, basename.lastIndexOf(".")) : basename))
        .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    const encoder = new TextEncoder();
    yield encoder.encode(`<CiscoIPPhoneImage>\n<Title>${title}</Title>\n<LocationX>${image.virtualCanvas?.x ?? 0}</LocationX>\n<LocationY>${image.virtualCanvas?.y ?? 0}</LocationY>\n<Width>${width + width % 2}</Width>\n<Height>${height}</Height>\n<Depth>2</Depth>\n<Data>`);
    // ImageMagick 7.1.2-37: four luma samples per byte, first sample in the low bits.
    // Row padding is zero; alpha does not change the encoded color.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 1024) {
        const count = Math.min(1024, width - x), samples = yield { pixel: y * width + x, count };
        const range = samples instanceof Uint16Array ? 65535 : 255;
        const data = new Uint8Array(Math.ceil(count / 4) * 2);
        for (let start = 0; start < count; start += 4) {
            let byte = 0;
            for (let i = 0; i < 4 && start + i < count; i++) {
                const offset = (start + i) * 4;
                const luma = Math.round(0.212656 * samples[offset]! + 0.715158 * samples[offset + 1]! + 0.072186 * samples[offset + 2]!);
                byte |= Math.min(3, Math.floor(3 * luma / range)) << (2 * i);
            }
            data[start / 2] = "0123456789abcdef".charCodeAt(byte >>> 4);
            data[start / 2 + 1] = "0123456789abcdef".charCodeAt(byte & 15);
        }
        yield data;
    }
    yield encoder.encode("</Data>\n</CiscoIPPhoneImage>\n");
}

export function* encodeCipImageSteps(image: RgbaImage, options: OutputEncodeOptions): Generator<void, Uint8Array> {
    const steps = cipChunks(image, options);
    let next = steps.next(), offset = 0;
    const output = new Uint8Array((next.value as Uint8Array).length + Math.ceil(image.width / 4) * 2 * image.height + "</Data>\n</CiscoIPPhoneImage>\n".length);
    while (!next.done) {
        yield;
        if (next.value instanceof Uint8Array) { output.set(next.value, offset); offset += next.value.length; next = steps.next(); }
        else {
            const { pixel, count } = next.value, samples = image.data16 ?? image.data;
            next = steps.next(samples.subarray(pixel * 4, (pixel + count) * 4));
        }
    }
    return output;
}

export async function* encodeCipFromStorage(image: StoredRgbaImage, storage: ImageByteStorage & { readonly memoryBudget?: CommandContext["memoryBudget"] }, signal: AbortSignal, options: OutputEncodeOptions): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    // Escaped header string and UTF-8 bytes, RGBA16 span, alignment copy and hex bytes.
    const title = getImageProperty(image.properties, "label") ?? options.outputFilename ?? "-";
    const release = storage.memoryBudget?.reserve(1024 + title.length * 18 + Math.min(1024, image.width) * 17);
    try {
        const steps = cipChunks(image, options);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) { yield next.value; next = steps.next(); }
            else {
                const { pixel, count } = next.value, wide = image.storedData16;
                const length = count * (wide ? 8 : 4);
                const bytes = await storage.read((wide?.position ?? image.position) + pixel * (wide ? 8 : 4), length, { signal });
                if (bytes.length !== length) throw new Error("Truncated CIP pixel storage");
                next = steps.next(wide ? new Uint16Array(new Uint8Array(bytes).buffer) : bytes);
            }
        }
    } finally { release?.(); }
}
