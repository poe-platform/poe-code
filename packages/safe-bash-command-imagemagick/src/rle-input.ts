import type { ImageMetadata, SharpInputOptions } from "@poe-code/image-ast/portable";
import { magickInput } from "./stored-stack.js";

/** The qualified Utah profile is RGB8, without background, maps or alpha. */
export function rleMetadata(bytes: Uint8Array, size: number, options?: SharpInputOptions) {
    if (options?.raw || options?.create || options?.text || bytes[0] !== 0x52 || bytes[1] !== 0xcc) return;
    if (bytes.length < 16) throw new Error("truncated Utah RLE header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(6, true), height = view.getUint16(8, true);
    if (bytes[10] !== 2 || bytes[11] !== 3 || bytes[12] !== 8 || bytes[13] !== 0)
        throw new Error("unsupported Utah RLE profile");
    // ByteData must supply all three planes; bound allocation by encoded data.
    if (!width || !height || width * height * 3 > size - 16) throw new Error("invalid Utah RLE dimensions or truncated pixels");
    if (typeof options?.limitInputPixels === "number" && options.limitInputPixels > 0 && width * height > options.limitInputPixels)
        throw new Error("Utah RLE input exceeds pixel limit");
    return { format: "raw", width, height, channels: 3, depth: "uchar", space: "srgb", density: 72, hasAlpha: false,
        [magickInput]: { inputFormat: "RLE" } } satisfies ImageMetadata & { [magickInput]: { inputFormat: string } };
}

/** Read one bounded plane span at a time; the caller owns pixel storage. */
export function* rlePixelSteps(width: number, height: number, size: number): Generator<
    { position: number; length: number } | { position: number; channel: number; samples: Uint8Array }, void, Uint8Array> {
    let offset = 16, y = 0, channel = 0, x = 0;
    const filled = [0, 0, 0];
    function* read(length: number): Generator<{ position: number; length: number }, Uint8Array, Uint8Array> {
        if (offset + length > size) throw new Error("truncated Utah RLE data");
        const bytes = yield { position: offset, length };
        if (bytes.length !== length) throw new Error("truncated Utah RLE data");
        offset += length;
        return bytes;
    }
    while (offset < size) {
        const instruction = yield* read(2), opcode = instruction[0]!;
        let operand = instruction[1]!;
        if (opcode & 0x40) {
            const bytes = yield* read(2);
            operand = bytes[0]! | bytes[1]! << 8;
        }
        switch (opcode & ~0x40) {
            case 1:
                if (operand !== 1 || y + 1 >= height || filled.some(count => count !== width)) throw new Error("invalid Utah RLE row skip");
                y++; x = 0; filled.fill(0);
                break;
            case 2:
                if (operand > 2 || filled[operand] !== 0) throw new Error("invalid Utah RLE color plane");
                channel = operand; x = 0;
                break;
            case 5: {
                const count = operand + 1;
                if (x + count > width) throw new Error("Utah RLE pixels exceed row");
                for (let done = 0; done < count;) {
                    const length = Math.min(4096, count - done), samples = yield* read(length);
                    yield { position: ((height - 1 - y) * width + x) * 4, channel, samples };
                    x += length; done += length;
                }
                filled[channel] = x;
                if (count % 2) yield* read(1);
                break;
            }
            case 7:
                if (y !== height - 1 || filled.some(count => count !== width)) throw new Error("incomplete Utah RLE pixels");
                return;
            default: throw new Error("unsupported Utah RLE opcode");
        }
    }
    throw new Error("missing Utah RLE end marker");
}
